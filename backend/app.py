import os
import re
import json
import shutil
import hashlib
import secrets
from datetime import datetime, timedelta, timezone
from typing import Literal
from zoneinfo import ZoneInfo
from fastapi import FastAPI, Depends, HTTPException, Header, UploadFile, File, Form, Request, Response, BackgroundTasks
from fastapi.responses import FileResponse
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import select, delete
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from langgraph.types import Command
from .store import engine, Record, User, PatientAccount, LoginSession, rows, serialize, audit, uid
from .workflow import graph
from . import providers, booking_agent, notify, report_agent, care_agent, copilot_agent, followup_agent
from .settings import get_setting

app = FastAPI(title="Nivara Care API", version="0.1.0", description="Development foundation; fictional data only until pilot controls are completed.")
origins = os.getenv("CORS_ORIGINS", "http://127.0.0.1:5173,http://localhost:5173,http://127.0.0.1:5174,http://localhost:5174").split(",")
app.add_middleware(CORSMiddleware, allow_origins=origins, allow_credentials=True, allow_methods=["GET", "POST", "PATCH"], allow_headers=["Authorization", "Content-Type", "Idempotency-Key"])
Lang = Literal["English", "Hindi", "Telugu", "Tamil", "Malayalam"]
LANG_CODES = {"English": "en-IN", "Hindi": "hi-IN", "Telugu": "te-IN", "Tamil": "ta-IN", "Malayalam": "ml-IN"}

def db_session():
    with Session(engine) as db:
        yield db

def password_hash(password, salt=None):
    salt = salt or secrets.token_hex(16)
    digest = hashlib.scrypt(password.encode(), salt=bytes.fromhex(salt), n=16384, r=8, p=1).hex()
    return salt + ":" + digest

def verify_password(password, stored):
    return secrets.compare_digest(password_hash(password, stored.split(":")[0]), stored)

def current_user(request: Request, authorization: str = Header(default=""), db: Session = Depends(db_session)):
    if not authorization:
        authorization = "Bearer " + request.cookies.get("carerelay_session", "")
    if not authorization.startswith("Bearer ") or not authorization[7:]:
        raise HTTPException(401, "Sign in required")
    token_hash = hashlib.sha256(authorization[7:].encode()).hexdigest()
    login = db.get(LoginSession, token_hash)
    if not login or login.expires <= datetime.now(timezone.utc).isoformat():
        raise HTTPException(401, "Session expired or invalid")
    user = db.get(User, login.user_id)
    if not user:
        raise HTTPException(401, "Invalid session")
    return user

def allowed(user, roles):
    if user.role not in roles:
        raise HTTPException(403, "This action requires a different staff role")

def find(db, user, kind, record_id):
    record = db.scalar(select(Record).where(Record.id == record_id, Record.kind == kind, Record.clinic == user.clinic))
    if not record:
        raise HTTPException(404, "Record not found")
    return record


# ---- Doctor scoping: a doctor login sees only its own doctor's appointments and those patients' records.
def linked_doctor(db, user):
    prof = db.scalar(select(Record).where(Record.clinic == user.clinic, Record.kind == "staff_profile", Record.operation_key == user.id))
    return (prof.payload.get("doctor") if prof else None) or None


def doctor_scope(db, user):
    """None = whole clinic (owner / receptionist). Otherwise the doctor's name; unlinked doctor logins see nothing."""
    if user.role != "doctor":
        return None
    name = linked_doctor(db, user)
    if not name:
        raise HTTPException(403, "This doctor login is not linked to a doctor yet. Ask the clinic administrator to link it in Team.")
    return name


def scoped_patient_ids(db, clinic, doctor):
    return {a.payload.get("patient_id") for a in rows(db, clinic, "appointment") if a.payload.get("doctor") == doctor}


def check_appointment_scope(db, user, appointment):
    doctor = doctor_scope(db, user)
    if doctor and appointment.payload.get("doctor") != doctor:
        raise HTTPException(404, "Record not found")


def check_patient_scope(db, user, patient_id):
    doctor = doctor_scope(db, user)
    if doctor and patient_id not in scoped_patient_ids(db, user.clinic, doctor):
        raise HTTPException(404, "Record not found")

@app.get("/health")
def health():
    return {"status": "ok", "mode": "development", "ai_configured": bool(get_setting("GEMINI_API_KEY")), "speech_configured": bool(get_setting("SARVAM_API_KEY")), "telephony": "trial_gateway_configured" if get_setting("PHONE_TRIAL_ENABLED", "false") == "true" else "trial_gateway_not_connected", "retrieval": "approved-source lexical baseline", "database": "postgresql" if engine.dialect.name == "postgresql" else "sqlite-development"}

class Credentials(BaseModel):
    email: str = Field(max_length=254)
    password: str = Field(min_length=1, max_length=200)
    portal: Literal["doctor", "patient"] | None = None

@app.post("/auth/login")
def login(body: Credentials, response: Response, db: Session = Depends(db_session)):
    user = db.scalar(select(User).where(User.email == body.email.strip().lower()))
    # Equal-cost hash for unknown users reduces email enumeration through timing.
    dummy = "00" * 16 + ":" + "00" * 64
    valid = verify_password(body.password, user.password_hash if user else dummy)
    if not user or not valid:
        raise HTTPException(401, "Invalid credentials")
    if body.portal == "patient" and user.role != "patient" or body.portal == "doctor" and user.role not in {"owner", "doctor"}:
        raise HTTPException(403, "Use the correct portal for this account")
    token = secrets.token_urlsafe(48)
    db.add(LoginSession(token_hash=hashlib.sha256(token.encode()).hexdigest(), user_id=user.id, expires=(datetime.now(timezone.utc) + timedelta(hours=8)).isoformat()))
    audit(db, user.clinic, user.id, "session_created")
    db.commit()
    response.set_cookie("carerelay_session", token, httponly=True, samesite="strict", secure=os.getenv("COOKIE_SECURE", "false").lower() == "true", max_age=28800, path="/")
    return {"access_token": token, "token_type": "bearer", "role": user.role, "clinic": user.clinic}

@app.post("/auth/logout")
def logout(request: Request, response: Response, user=Depends(current_user), authorization: str = Header(default=""), db: Session = Depends(db_session)):
    token = authorization[7:] if authorization.startswith("Bearer ") else request.cookies.get("carerelay_session", "")
    record = db.get(LoginSession, hashlib.sha256(token.encode()).hexdigest())
    if record:
        db.delete(record)
    db.commit()
    response.delete_cookie("carerelay_session", path="/")
    return {"signed_out": True}

@app.get("/workspace")
def workspace(user=Depends(current_user), db: Session = Depends(db_session)):
    allowed(user, {"owner", "doctor", "receptionist"})
    kinds = ["patient", "appointment", "document", "audit", "callback"]
    if user.role in {"doctor", "owner"}:
        kinds += ["review"]
    data = {kind: [serialize(r) for r in rows(db, user.clinic, kind)] for kind in kinds}
    if user.role in {"doctor", "owner"}:
        data["report"] = [report_view(r, staff=True) for r in rows(db, user.clinic, "report")]
    doctor = doctor_scope(db, user)
    if doctor:
        pids = scoped_patient_ids(db, user.clinic, doctor)
        data["appointment"] = [a for a in data["appointment"] if a.get("doctor") == doctor]
        data["patient"] = [p for p in data["patient"] if p["id"] in pids]
        for kind in ("review", "callback", "report"):
            data[kind] = [r for r in data.get(kind, []) if r.get("patient_id") in pids]
        data["audit"] = []
    data["me"] = {"role": user.role, "doctor": doctor}
    return data

DOCTOR_CATALOG = [
    {"name": "Dr. Ananya Rao", "specialty": "General medicine", "purposes": ["General consultation", "Preventive check-up", "Report review", "Medication discussion"]},
    {"name": "Dr. Arjun Menon", "specialty": "Family medicine", "purposes": ["General consultation", "Follow-up", "Preventive check-up"]},
    {"name": "Dr. Kavya Shah", "specialty": "Paediatrics", "purposes": ["Child health", "Follow-up", "Report review"]},
    {"name": "Dr. Rohan Patel", "specialty": "Dermatology", "purposes": ["Skin consultation", "Follow-up", "Report review"]},
    {"name": "Dr. Meera Nair", "specialty": "Gynaecology", "purposes": ["Women's health", "Follow-up", "Report review"]},
    {"name": "Dr. Vikram Reddy", "specialty": "Orthopaedics", "purposes": ["Bone and joint consultation", "Follow-up", "Report review"]},
    {"name": "Dr. Sana Ali", "specialty": "ENT", "purposes": ["Ear, nose and throat", "Follow-up", "Report review"]},
    {"name": "Dr. Dev Thomas", "specialty": "Cardiology", "purposes": ["Heart consultation", "Follow-up", "Report review"]},
]
DOCTOR_NAMES = {d["name"] for d in DOCTOR_CATALOG}
Gender = Literal["Female", "Male", "Non-binary", "Other", "Prefer not to say"]
PURPOSES = {p for d in DOCTOR_CATALOG for p in d["purposes"]} | {"Other"}

class VisitDetails(BaseModel):
    purpose: str = Field(default="General consultation", max_length=80)
    symptoms: str = Field(default="", max_length=2000)
    duration: str = Field(default="", max_length=200)
    previous_visit: bool = False
    preferred_language: Lang = "English"
    notes: str = Field(default="", max_length=1000)
    booking_method: Literal["form", "voice-assisted", "chat-assistant"] = "form"
    chat_summary: str = Field(default="", max_length=1500)

    @field_validator("purpose")
    @classmethod
    def valid_purpose(cls, value):
        if value not in PURPOSES:
            raise ValueError("Choose a valid visit purpose")
        return value

class PatientInput(BaseModel):
    name: str = Field(min_length=2, max_length=80)
    phone: str = Field(pattern=r"^[6-9]\d{9}$")
    language: Lang = "English"
    age: int | None = Field(default=None, ge=0, le=120)
    gender: Gender = "Prefer not to say"
    reason: str = Field(default="Not provided", max_length=1000)

@app.post("/patients", status_code=201)
def register(body: PatientInput, user=Depends(current_user), db: Session = Depends(db_session)):
    allowed(user, {"owner", "doctor", "receptionist"})
    record = Record(clinic=user.clinic, kind="patient", operation_key=body.phone, payload={**body.model_dump(), "intake": "Pending", "allergies": "Unknown", "medications": "Unknown"})
    db.add(record)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        existing = db.scalar(select(Record).where(Record.clinic == user.clinic, Record.kind == "patient", Record.operation_key == body.phone))
        return {"existing": True, **serialize(existing)}
    audit(db, user.clinic, user.id, "patient_registered", record.id)
    db.commit()
    return {"existing": False, **serialize(record)}

class Intake(BaseModel):
    reason: str = Field(min_length=1, max_length=3000)
    allergies: str = Field(min_length=1, max_length=1000)
    medications: str = Field(min_length=1, max_length=1000)

@app.patch("/patients/{patient_id}/intake")
def intake(patient_id: str, body: Intake, user=Depends(current_user), db: Session = Depends(db_session)):
    allowed(user, {"owner", "doctor", "receptionist"})
    check_patient_scope(db, user, patient_id)
    p = find(db, user, "patient", patient_id)
    p.payload = {**p.payload, **body.model_dump(), "intake": "Complete"}
    audit(db, user.clinic, user.id, "intake_updated", p.id)
    db.commit()
    return serialize(p)

class Booking(VisitDetails):
    attendee_name: str | None = Field(default=None, max_length=80)
    booking_for: Literal["self", "someone_else"] = "self"
    attendee_details: dict | None = None
    booked_by_patient_id: str | None = None
    patient_id: str
    doctor: str
    starts_at: datetime
    reason: str = Field(min_length=1, max_length=500)
    confirmed: Literal[True]

    @field_validator("doctor")
    @classmethod
    def valid_doctor(cls, value):
        if value not in DOCTOR_NAMES:
            raise ValueError("Choose a doctor from the clinic directory")
        return value

    @field_validator("starts_at")
    @classmethod
    def validate_slot(cls, value):
        if value.tzinfo is None:
            raise ValueError("A timezone-aware timestamp is required")
        local = value.astimezone(ZoneInfo("Asia/Kolkata"))
        if local <= datetime.now(ZoneInfo("Asia/Kolkata")):
            raise ValueError("Appointment must be in the future")
        if local.weekday() == 6 or local.hour < 9 or local.hour >= 17 or local.minute not in (0, 30) or local.second or local.microsecond:
            raise ValueError("Choose a 30-minute slot, Mondayâ€“Saturday, 09:00â€“17:00 IST")
        return value.astimezone(timezone.utc)

@app.post("/appointments", status_code=201)
def book(body: Booking, idempotency_key: str = Header(min_length=8, max_length=100), user=Depends(current_user), db: Session = Depends(db_session)):
    allowed(user, {"owner", "doctor", "receptionist", "patient"})
    if doctor_scope(db, user) and body.doctor != doctor_scope(db, user):
        raise HTTPException(403, "You can only book appointments with yourself")
    if user.role == "patient":
        account = db.get(PatientAccount, user.id)
        target = db.get(Record, body.patient_id)
        if not account or (account.patient_id != body.patient_id and (not target or target.clinic != user.clinic or target.payload.get("booking_owner_patient_id") != account.patient_id)):
            raise HTTPException(403, "You can book only for yourself")
    find(db, user, "patient", body.patient_id)
    if user.role == "patient":
        account = db.get(PatientAccount, user.id)
        body.booked_by_patient_id = account.patient_id
    payload = body.model_dump(mode="json")
    previous = db.scalar(select(Record).where(Record.clinic == user.clinic, Record.kind == "appointment", Record.operation_key == idempotency_key))
    if previous:
        if previous.payload.get("request") != payload:
            raise HTTPException(409, "Idempotency key was already used for a different request")
        return serialize(previous)
    record = Record(clinic=user.clinic, kind="appointment", active_slot=f"{body.doctor}:{body.starts_at.isoformat()}", operation_key=idempotency_key, payload={**payload, "request": payload, "status": "Confirmed"})
    db.add(record)
    try:
        db.flush()
        audit(db, user.clinic, user.id, "appointment_booked", record.id)
        db.commit()
    except IntegrityError:
        db.rollback()
        previous = db.scalar(select(Record).where(Record.clinic == user.clinic, Record.kind == "appointment", Record.operation_key == idempotency_key))
        if previous and previous.payload.get("request") == payload:
            return serialize(previous)
        raise HTTPException(409, "Slot was booked by another request; refresh availability")
    result = serialize(record)
    try:
        phone, name = notify.contact_for(db, record.payload)
        result["notification"] = notify.queue(db, user.clinic, {**record.payload, "id": record.id}, "booked", phone, name)
        db.commit()
    except Exception:
        db.rollback()
        result["notification"] = {"status": "failed", "detail": "Notification could not be recorded"}
    return result

class AppointmentChange(BaseModel):
    status: Literal["Cancelled", "Checked in"]

@app.patch("/appointments/{record_id}")
def change_appointment(record_id: str, body: AppointmentChange, user=Depends(current_user), db: Session = Depends(db_session)):
    allowed(user, {"owner", "doctor", "receptionist"})
    a = find(db, user, "appointment", record_id)
    check_appointment_scope(db, user, find(db, user, "appointment", record_id))
    if a.payload["status"] == "Cancelled":
        raise HTTPException(409, "Cancelled appointment cannot be checked in")
    a.payload = {**a.payload, "status": body.status}
    if body.status == "Cancelled":
        a.active_slot = None
    audit(db, user.clinic, user.id, f"appointment_{body.status}", a.id)
    db.commit()
    return serialize(a)

class DocumentInput(BaseModel):
    title: str = Field(min_length=2, max_length=150)
    content: str = Field(min_length=10, max_length=20000)
    approved: Literal[True]

@app.post("/documents", status_code=201)
def document(body: DocumentInput, user=Depends(current_user), db: Session = Depends(db_session)):
    allowed(user, {"owner", "doctor"})
    r = Record(clinic=user.clinic, kind="document", payload=body.model_dump())
    db.add(r)
    db.flush()
    audit(db, user.clinic, user.id, "document_approved", r.id)
    db.commit()
    return serialize(r)

class WorkflowInput(BaseModel):
    agent: Literal["receptionist", "visit_prep", "scribe", "follow_up"]
    patient_id: str | None = None
    input: str = Field(min_length=2, max_length=12000)
    language: Lang = "English"

@app.post("/workflows")
def workflow(body: WorkflowInput, user=Depends(current_user), db: Session = Depends(db_session)):
    allowed(user, {"owner", "doctor", "receptionist"} if body.agent in {"receptionist", "visit_prep"} else {"owner", "doctor"})
    if body.agent != "receptionist" and not body.patient_id:
        raise HTTPException(422, "A patient is required for this workflow")
    if body.patient_id:
        find(db, user, "patient", body.patient_id)
        check_patient_scope(db, user, body.patient_id)
    thread = f"{user.clinic}:{uid()}"
    docs = [r.payload for r in rows(db, user.clinic, "document") if r.payload.get("approved")]
    result = graph.invoke({"agent": body.agent, "language": body.language, "input": body.input, "documents": docs}, {"configurable": {"thread_id": thread}})
    r = Record(clinic=user.clinic, kind="review", payload={"patient_id": body.patient_id, "agent": body.agent, "content": result.get("output", ""), "sources": result.get("sources", []), "provider": result.get("provider"), "status": "Pending" if body.agent != "receptionist" else "Staff handoff" if result.get("status") == "handoff" else "Answered", "thread": thread})
    db.add(r)
    db.flush()
    audit(db, user.clinic, user.id, "workflow_created", r.id)
    db.commit()
    return serialize(r)

class ReviewedMedicine(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    strength: str = Field(default="", max_length=160)
    form: str = Field(default="", max_length=160)
    dose: str = Field(default="", max_length=160)
    frequency: str = Field(default="", max_length=160)
    timing: str = Field(default="", max_length=160)
    duration: str = Field(default="", max_length=160)
    instructions: str = Field(default="", max_length=1000)
    times: list[str] = Field(default_factory=list, max_length=6)
    days: int | None = Field(default=None, ge=1, le=365)

    @field_validator("times")
    @classmethod
    def valid_times(cls, value):
        import re
        if any(not re.fullmatch(r"([01]\d|2[0-3]):[0-5]\d", t) for t in value):
            raise ValueError("Times must look like 08:00")
        return sorted(set(value))


class Approval(BaseModel):
    medicines: list[ReviewedMedicine] | None = Field(default=None, max_length=30)
    content: str = Field(min_length=1, max_length=20000)
    approved: bool

@app.post("/reviews/{record_id}/decision")
def decide(record_id: str, body: Approval, user=Depends(current_user), db: Session = Depends(db_session)):
    allowed(user, {"owner", "doctor"})
    r = find(db, user, "review", record_id)
    check_patient_scope(db, user, r.payload.get("patient_id"))
    if r.payload["status"] != "Pending":
        raise HTTPException(409, "Review is not pending")
    if body.approved and r.payload.get("report_id"):
        report = find(db, user, "report", r.payload["report_id"])
        if (report.payload.get("result") or {}).get("medicines") and body.medicines is None:
            raise HTTPException(422, "Check and submit the medicine details and schedules before approval")
        if body.medicines and len({m.name for m in body.medicines}) != len(body.medicines):
            raise HTTPException(422, "Medicine names must be unique")
    workflow_graph = report_agent.report_graph if r.payload.get("agent") == "report_explainer" else graph
    workflow_graph.invoke(Command(resume={"approved": body.approved, "reviewer": user.id, "content": body.content}), {"configurable": {"thread_id": r.payload["thread"]}})
    r.payload = {**r.payload, "content": body.content, "status": "Approved" if body.approved else "Rejected", "reviewer": user.id}
    if r.payload.get("report_id"):
        report = find(db, user, "report", r.payload["report_id"])
        report.payload = {**report.payload, "status": "Reviewed" if body.approved else "Discuss at visit", "explanation": body.content if body.approved else "",
                          "reviewed_at": datetime.now(timezone.utc).isoformat(), "reviewer": user.id}
        if body.approved and body.medicines is not None:
            result = dict(report.payload.get("result") or {})
            result["medicines"] = [{**m.model_dump(), "confidence": "high"} for m in body.medicines]
            report.payload = {**report.payload, "result": result, "medicine_reviewed_at": datetime.now(timezone.utc).isoformat(), "reminders": [], "medicine_email_enabled": False}
    audit(db, user.clinic, user.id, "review_decision", r.id)
    db.commit()
    return serialize(r)

class SpeechInput(BaseModel):
    text: str = Field(min_length=1, max_length=2500)
    language: Lang
    consent: Literal[True]

@app.post("/voice/speak")
def speech(body: SpeechInput, user=Depends(current_user)):
    allowed(user, {"owner", "doctor", "receptionist", "patient"})
    try:
        return providers.synthesize(body.text, LANG_CODES[body.language])
    except providers.ProviderUnavailable:
        raise HTTPException(503, "Speech provider is not configured")
    except Exception:
        raise HTTPException(502, "Speech provider unavailable; use chat")

# The temporary voice-tuning clips (Oct 2026) are no longer collected; remove any left on this computer.
shutil.rmtree(report_agent.RUNTIME / "voice-debug", ignore_errors=True)

# Words the speech model should expect in a clinic conversation (names and English words mixed into Indic speech).
SPEECH_TERMS = [n for d in DOCTOR_CATALOG for n in (d["name"], d["name"].replace("Dr. ", ""))] + sorted({d["specialty"] for d in DOCTOR_CATALOG}) + [
    "Nivara Care", "appointment", "doctor", "follow-up", "report", "prescription", "tablet", "medicine", "blood test", "fever", "cough",
    "headache", "BP", "sugar", "reschedule", "cancel", "tomorrow", "morning", "afternoon", "evening"]


# Everyday clinic words in each language's own script, so the speech model leans towards "fever" not "tension".
NATIVE_TERMS = {
    "Hindi": ["बुखार", "खांसी", "सिर दर्द", "पेट दर्द", "उल्टी", "दस्त", "जुकाम", "गले में खराश", "चक्कर", "कमज़ोरी", "सांस फूलना", "सीने में दर्द",
              "बदन दर्द", "खुजली", "शुगर", "बीपी", "डॉक्टर", "अपॉइंटमेंट", "कल", "परसों", "सुबह", "शाम", "दिन से", "हफ्ते से", "दवाई", "रिपोर्ट",
              "बुक कर दो", "कैंसल", "दिखाना है"],
    "Telugu": ["జ్వరం", "దగ్గు", "తలనొప్పి", "కడుపు నొప్పి", "వాంతులు", "విరేచనాలు", "జలుబు", "గొంతు నొప్పి", "తల తిరగడం", "నీరసం", "ఆయాసం",
               "ఛాతీ నొప్పి", "ఒళ్ళు నొప్పులు", "దురద", "షుగర్", "బీపీ", "డాక్టర్", "అపాయింట్మెంట్", "రేపు", "ఎల్లుండి", "ఉదయం", "సాయంత్రం",
               "రోజులుగా", "వారం నుండి", "మందులు", "రిపోర్ట్", "బుక్ చేయండి", "క్యాన్సిల్", "చూపించుకోవాలి"],
    "Tamil": ["காய்ச்சல்", "இருமல்", "தலைவலி", "வயிற்று வலி", "வாந்தி", "வயிற்றுப்போக்கு", "சளி", "தொண்டை வலி", "தலைசுற்றல்", "சோர்வு",
              "மூச்சுத் திணறல்", "நெஞ்சு வலி", "உடம்பு வலி", "அரிப்பு", "சுகர்", "பிபி", "டாக்டர்", "அப்பாயிண்ட்மெண்ட்", "நாளைக்கு", "நாளை மறுநாள்",
              "காலையில்", "சாயங்காலம்", "நாளா", "வாரமா", "மாத்திரை", "ரிப்போர்ட்", "புக் பண்ணுங்க", "கேன்சல்", "பார்க்கணும்"],
    "Malayalam": ["പനി", "ചുമ", "തലവേദന", "വയറുവേദന", "ഛർദ്ദി", "വയറിളക്കം", "ജലദോഷം", "തൊണ്ടവേദന", "തലകറക്കം", "ക്ഷീണം", "ശ്വാസംമുട്ടൽ",
                  "നെഞ്ചുവേദന", "ശരീരവേദന", "ചൊറിച്ചിൽ", "ഷുഗർ", "ബിപി", "ഡോക്ടർ", "അപ്പോയിന്റ്മെന്റ്", "നാളെ", "മറ്റന്നാൾ", "രാവിലെ", "വൈകുന്നേരം",
                  "ദിവസമായി", "ആഴ്ചയായി", "മരുന്ന്", "റിപ്പോർട്ട്", "ബുക്ക് ചെയ്യൂ", "ക്യാൻസൽ", "കാണണം"],
}


def speech_terms(language: str) -> list[str]:
    """At most 50 words for the speech model: native-script clinic words first, then doctor names."""
    if language not in NATIVE_TERMS:
        return SPEECH_TERMS[:50]
    return (NATIVE_TERMS[language] + [d["name"] for d in DOCTOR_CATALOG] + ["Nivara Care", "appointment", "report", "BP", "sugar"])[:50]


# Speech-to-text settings a user can compare on /voice-check: (model, mode, send clinic words)
SPEECH_VARIANTS = {"v4": ("saaras:v4", None, True), "v4-plain": ("saaras:v4", None, False),
                   "v3": ("saaras:v3", "transcribe", False), "v3-codemix": ("saaras:v3", "codemix", False)}


@app.post("/voice/transcribe")
async def transcription(file: UploadFile = File(), language: Lang = Form(), consent: bool = Form(), variant: str = Form("v4"), user=Depends(current_user)):
    allowed(user, {"owner", "doctor", "receptionist", "patient"})
    if not consent:
        raise HTTPException(422, "Speech processing consent is required")
    content = await file.read(5_000_001)
    if len(content) > 5_000_000:
        raise HTTPException(413, "Audio exceeds 5 MB; use short clips")
    mime = (file.content_type or "").split(";")[0].lower()
    extensions = {"audio/webm": "webm", "audio/wav": "wav", "audio/x-wav": "wav", "audio/ogg": "ogg", "audio/mp4": "m4a", "audio/mpeg": "mp3"}
    if not content or mime not in extensions:
        raise HTTPException(415, "Send a nonempty WebM, WAV, Ogg, MP4 or MP3 audio clip")
    try:
        model, mode, terms = SPEECH_VARIANTS.get(variant, SPEECH_VARIANTS["v4"])
        result = providers.transcribe(content, LANG_CODES[language], "audio." + extensions[mime], mime, keyterms=speech_terms(language) if terms else None, model=model, mode=mode)
        return {**result, "variant": variant if variant in SPEECH_VARIANTS else "v4"}
    except providers.ProviderUnavailable:
        raise HTTPException(503, "Speech provider is not configured")
    except Exception:
        raise HTTPException(502, "Speech provider unavailable; use chat")


@app.middleware("http")
async def protect_cookie_writes(request: Request, call_next):
    if os.getenv("CARERELAY_REMINDERS", "on") != "off":
        notify.start_reminder_loop()
    # Cookie sessions require an allowed browser origin; bearer API clients are unaffected.
    if request.method in {"POST", "PATCH", "DELETE"} and request.cookies.get("carerelay_session") and not request.headers.get("authorization"):
        origin = request.headers.get("origin")
        if origin and origin not in origins:
            from fastapi.responses import JSONResponse
            return JSONResponse({"detail": "Untrusted request origin"}, status_code=403)
    response = await call_next(request)
    if request.url.path.startswith(("/auth", "/patient", "/workspace", "/me")):
        response.headers["Cache-Control"] = "no-store"
    return response


@app.get("/me")
def me(user=Depends(current_user), db: Session = Depends(db_session)):
    return {"id": user.id, "email": user.email, "role": user.role, "clinic": user.clinic, "doctor": linked_doctor(db, user) if user.role == "doctor" else None}


@app.get("/clinic")
def public_clinic():
    return {"name": os.getenv("CLINIC_NAME", "Nivara Care Clinic"), "languages": list(LANG_CODES), "doctors": DOCTOR_CATALOG, "hours": "Monday–Saturday, 9 AM–5 PM IST"}


class PatientSignup(PatientInput):
    email: str = Field(min_length=5, max_length=254, pattern=r"^[^\s@]+@[^\s@]+\.[^\s@]+$")
    password: str = Field(min_length=8, max_length=200)
    consent: Literal[True]
    challenge_id: str = Field(min_length=1, max_length=36)
    code: str = Field(pattern=r"^[0-9]{6}$")


@app.post("/auth/register-patient", status_code=201)
def signup(body: PatientSignup, db: Session = Depends(db_session)):
    clinic = os.getenv("PUBLIC_CLINIC_ID", "demo-clinic")
    email = body.email.strip().lower()
    if db.scalar(select(User).where(User.email == email)):
        raise HTTPException(409, "This email is already registered. Sign in instead.")
    if db.scalar(select(Record).where(Record.clinic == clinic, Record.kind == "patient", Record.operation_key == body.phone)):
        raise HTTPException(409, "A clinic record already uses this phone. Ask clinic staff to link your account after identity verification.")
    from .email_auth import verify
    verify(db, body.challenge_id, email, "register", body.code)
    user = User(id=uid(), clinic=clinic, email=email, password_hash=password_hash(body.password), role="patient")
    record = Record(id=uid(), clinic=clinic, kind="patient", operation_key=body.phone, payload={**body.model_dump(exclude={"email", "password", "consent", "challenge_id", "code"}), "email_verified_at": datetime.now(timezone.utc).isoformat(), "intake": "Pending", "allergies": "Unknown", "medications": "Unknown"})
    db.add_all([user, record, PatientAccount(user_id=user.id, patient_id=record.id)])
    audit(db, clinic, user.id, "patient_account_created", record.id)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Account or phone already registered")
    return {"registered": True, "patient_id": record.id}


class EmailCodeRequest(BaseModel):
    email: str = Field(min_length=5, max_length=254, pattern=r"^[^\s@]+@[^\s@]+\.[^\s@]+$")
    purpose: Literal["register", "reset"]


@app.post("/auth/email-code")
def email_code(body: EmailCodeRequest, request: Request, background: BackgroundTasks, db: Session = Depends(db_session)):
    from .email_auth import request_code
    return request_code(db, body.email.strip().lower(), body.purpose, request.client.host if request.client else "local", background)


class PasswordReset(BaseModel):
    email: str = Field(min_length=5, max_length=254)
    challenge_id: str = Field(min_length=1, max_length=36)
    code: str = Field(pattern=r"^[0-9]{6}$")
    password: str = Field(min_length=8, max_length=200)


@app.post("/auth/reset-password")
def reset_password(body: PasswordReset, response: Response, db: Session = Depends(db_session)):
    from .email_auth import verify
    email = body.email.strip().lower()
    verify(db, body.challenge_id, email, "reset", body.code)
    user = db.scalar(select(User).where(User.email == email).with_for_update())
    if not user:
        raise HTTPException(400, "Code is invalid or expired")
    user.password_hash = password_hash(body.password)
    db.execute(delete(LoginSession).where(LoginSession.user_id == user.id))
    audit(db, user.clinic, user.id, "password_reset")
    db.commit()
    response.delete_cookie("carerelay_session", path="/")
    return {"reset": True, "message": "Password changed. Sign in with your new password."}


def own_patient(db, user):
    allowed(user, {"patient"})
    account = db.get(PatientAccount, user.id)
    if not account:
        raise HTTPException(404, "Patient account is not linked")
    return find(db, user, "patient", account.patient_id)


@app.get("/patient/workspace")
def patient_workspace(user=Depends(current_user), db: Session = Depends(db_session)):
    patient = own_patient(db, user)
    return {"profile": serialize(patient), "appointment": [serialize(r) for r in rows(db, user.clinic, "appointment") if r.payload.get("patient_id") == patient.id or r.payload.get("booked_by_patient_id") == patient.id], "review": [{"id": r.id, "agent": r.payload.get("agent"), "content": r.payload.get("content"), "created": r.created, "status": "Approved"} for r in rows(db, user.clinic, "review") if r.payload.get("patient_id") == patient.id and r.payload.get("status") == "Approved"], "request": [serialize(r) for r in rows(db, user.clinic, "callback") if r.payload.get("patient_id") == patient.id]}


@app.patch("/patient/intake")
def patient_intake(body: Intake, user=Depends(current_user), db: Session = Depends(db_session)):
    patient = own_patient(db, user)
    patient.payload = {**patient.payload, **body.model_dump(), "intake": "Complete"}
    audit(db, user.clinic, user.id, "patient_intake_updated", patient.id)
    db.commit()
    return serialize(patient)


class Attendee(BaseModel):
    name: str = Field(min_length=2, max_length=80)
    age: int = Field(ge=0, le=120)
    gender: Gender = "Prefer not to say"
    phone: str = Field(pattern=r"^[6-9]\d{9}$")
    relationship: str = Field(default="", max_length=80)
    permission: Literal[True]


class PatientBooking(VisitDetails):
    attendee: Attendee | None = None
    doctor: str
    starts_at: datetime
    reason: str = Field(min_length=1, max_length=500)
    confirmed: Literal[True]


@app.post("/patient/appointments", status_code=201)
def patient_book(body: PatientBooking, idempotency_key: str = Header(min_length=8, max_length=100), user=Depends(current_user), db: Session = Depends(db_session)):
    p = own_patient(db, user)
    payload = body.model_dump(exclude={"attendee"})
    if body.attendee:
        # A manually entered booking contact is separate from existing patient accounts.
        # Never link an existing medical record by phone number.
        key = "guest:" + p.id + ":" + hashlib.sha256(idempotency_key.encode()).hexdigest()[:32]
        guest = db.scalar(select(Record).where(Record.clinic == user.clinic, Record.kind == "patient", Record.operation_key == key))
        guest_details = body.attendee.model_dump(exclude={"permission"})
        if guest and guest.payload.get("booking_contact") != guest_details:
            raise HTTPException(409, "Booking key was used with different attendee details")
        if not guest:
            guest = Record(id=uid(), clinic=user.clinic, kind="patient", operation_key=key, payload={**guest_details, "booking_contact": guest_details, "booking_owner_patient_id": p.id, "language": body.preferred_language, "reason": body.reason, "intake": "Pending", "allergies": "Unknown", "medications": "Unknown", "booking_permission_confirmed": True})
            db.add(guest)
            try:
                db.flush()
            except IntegrityError:
                db.rollback()
                guest = db.scalar(select(Record).where(Record.clinic == user.clinic, Record.kind == "patient", Record.operation_key == key))
                if not guest or guest.payload.get("booking_contact") != guest_details:
                    raise HTTPException(409, "Booking details changed during another request; retry")
        payload["attendee_name"] = body.attendee.name
        payload["booking_for"] = "someone_else"
        payload["attendee_details"] = guest_details
        patient_id = guest.id
    else:
        payload["attendee_name"] = p.payload["name"]
        payload["booking_for"] = "self"
        patient_id = p.id
    payload["booked_by_patient_id"] = p.id
    try:
        booking = Booking(patient_id=patient_id, **payload)
    except ValueError as exc:
        raise HTTPException(422, str(exc))
    return book(booking, idempotency_key, user, db)


def free_slots(db, clinic, doctor, date):
    day = datetime.strptime(date, "%Y-%m-%d").replace(tzinfo=ZoneInfo("Asia/Kolkata"))
    occupied = {r.active_slot for r in rows(db, clinic, "appointment") if r.active_slot}
    slots = []
    if day.weekday() != 6:
        for hour in range(9, 17):
            for minute in (0, 30):
                slot = day.replace(hour=hour, minute=minute)
                key = f"{doctor}:{slot.astimezone(timezone.utc).isoformat()}"
                if slot > datetime.now(ZoneInfo("Asia/Kolkata")) and key not in occupied:
                    slots.append(slot.isoformat())
    return slots


@app.get("/availability")
def availability(doctor: str, date: str, user=Depends(current_user), db: Session = Depends(db_session)):
    if doctor not in DOCTOR_NAMES:
        raise HTTPException(422, "Choose a doctor from the clinic directory")
    try:
        return {"slots": free_slots(db, user.clinic, doctor, date), "timezone": "Asia/Kolkata"}
    except ValueError:
        raise HTTPException(422, "Use a valid YYYY-MM-DD date")


class ChatMessage(BaseModel):
    role: Literal["user", "assistant"]
    text: str = Field(min_length=1, max_length=2000)
    spoken: bool = False      # came through speech-to-text, so words may be misheard


class AssistantChat(BaseModel):
    messages: list[ChatMessage] = Field(min_length=1, max_length=40)
    language: Lang = "English"


def check_slot(value: datetime) -> datetime:
    if value.tzinfo is None:
        raise ValueError("A timezone-aware timestamp is required")
    local = value.astimezone(ZoneInfo("Asia/Kolkata"))
    if local <= datetime.now(ZoneInfo("Asia/Kolkata")):
        raise ValueError("Appointment must be in the future")
    if local.weekday() == 6 or local.hour < 9 or local.hour >= 17 or local.minute not in (0, 30) or local.second or local.microsecond:
        raise ValueError("Choose a 30-minute slot, Monday-Saturday, 09:00-17:00 IST")
    return value.astimezone(timezone.utc)


def my_appointments(db, user, patient, upcoming_only=True):
    """Appointments this patient made or attends, newest first."""
    now = datetime.now(timezone.utc)
    found = []
    for r in rows(db, user.clinic, "appointment"):
        p = r.payload
        if p.get("patient_id") != patient.id and p.get("booked_by_patient_id") != patient.id:
            continue
        try:
            start = datetime.fromisoformat(str(p["starts_at"]).replace("Z", "+00:00"))
        except (KeyError, ValueError):
            continue
        if upcoming_only and (start <= now or p.get("status") != "Confirmed"):
            continue
        found.append((start, r))
    return [r for _, r in sorted(found, key=lambda pair: pair[0])]


def appointment_brief(r):
    p = r.payload
    start = datetime.fromisoformat(str(p["starts_at"]).replace("Z", "+00:00")).astimezone(ZoneInfo("Asia/Kolkata"))
    return {"id": r.id, "ref": r.id[:8].upper(), "doctor": p.get("doctor"), "starts_at": start.isoformat(), "patient": p.get("attendee_name") or "",
            "status": p.get("status"), "reason": p.get("reason", "")}


def known_people(db, user, patient):
    """People this patient has booked for before (guest records they own), most recent first, no duplicates."""
    people, seen = [], set()
    for r in rows(db, user.clinic, "patient"):
        p = r.payload
        if p.get("booking_owner_patient_id") != patient.id:
            continue
        key = (str(p.get("name", "")).lower(), p.get("phone"))
        if key in seen:
            continue
        seen.add(key)
        people.append({"name": p.get("name"), "age": p.get("age"), "gender": p.get("gender"), "phone": p.get("phone"), "relationship": p.get("relationship", "")})
    return people[:6]


def owned_appointment(db, user, patient, record_id, allow_late_today=False):
    a = find(db, user, "appointment", record_id)
    if a.payload.get("patient_id") != patient.id and a.payload.get("booked_by_patient_id") != patient.id:
        raise HTTPException(404, "Record not found")
    if a.payload.get("status") != "Confirmed":
        raise HTTPException(409, "Only confirmed appointments can be changed")
    starts = datetime.fromisoformat(str(a.payload["starts_at"]).replace("Z", "+00:00"))
    if starts <= datetime.now(timezone.utc):
        late_today = (allow_late_today and starts.astimezone(ZoneInfo("Asia/Kolkata")).date() == datetime.now(ZoneInfo("Asia/Kolkata")).date()
                      and (a.payload.get("queue") or {}).get("state", "booked") == "booked")
        if not late_today:
            raise HTTPException(409, "Past appointments cannot be changed")
    return a


@app.get("/patient/people")
def patient_people(user=Depends(current_user), db: Session = Depends(db_session)):
    return {"people": known_people(db, user, own_patient(db, user))}


class CancelInput(BaseModel):
    confirmed: Literal[True]
    reason: str = Field(default="", max_length=300)


@app.post("/patient/appointments/{record_id}/cancel")
def patient_cancel(record_id: str, body: CancelInput, user=Depends(current_user), db: Session = Depends(db_session)):
    patient = own_patient(db, user)
    a = owned_appointment(db, user, patient, record_id)
    a.payload = {**a.payload, "status": "Cancelled", "cancelled_by": "patient", "cancel_reason": body.reason, "cancelled_at": datetime.now(timezone.utc).isoformat()}
    a.active_slot = None
    audit(db, user.clinic, user.id, "appointment_cancelled_by_patient", a.id)
    db.commit()
    result = serialize(a)
    phone, name = notify.contact_for(db, a.payload)
    result["notification"] = notify.queue(db, user.clinic, {**a.payload, "id": a.id}, "cancelled", phone, name)
    db.commit()
    return result


class RescheduleInput(BaseModel):
    starts_at: datetime
    confirmed: Literal[True]

    @field_validator("starts_at")
    @classmethod
    def valid_slot(cls, value):
        return check_slot(value)


@app.post("/patient/appointments/{record_id}/reschedule")
def patient_reschedule(record_id: str, body: RescheduleInput, user=Depends(current_user), db: Session = Depends(db_session)):
    patient = own_patient(db, user)
    a = owned_appointment(db, user, patient, record_id, allow_late_today=True)
    previous = a.payload["starts_at"]
    a.active_slot = f"{a.payload['doctor']}:{body.starts_at.isoformat()}"
    a.payload = {**a.payload, "starts_at": body.starts_at.isoformat().replace("+00:00", "Z"), "rescheduled_from": previous,
                 "rescheduled_at": datetime.now(timezone.utc).isoformat(), "reminder_sent": None, "queue": {}}
    try:
        db.flush()
        audit(db, user.clinic, user.id, "appointment_rescheduled_by_patient", a.id)
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "That time was just taken; choose another slot")
    result = serialize(a)
    phone, name = notify.contact_for(db, a.payload)
    result["notification"] = notify.queue(db, user.clinic, {**a.payload, "id": a.id}, "rescheduled", phone, name)
    db.commit()
    return result


class PreVisit(BaseModel):
    allergies: str = Field(default="", max_length=1000)
    medications: str = Field(default="", max_length=1000)
    history: str = Field(default="", max_length=2000)
    notes: str = Field(default="", max_length=2000)


@app.post("/patient/appointments/{record_id}/previsit")
def patient_previsit(record_id: str, body: PreVisit, user=Depends(current_user), db: Session = Depends(db_session)):
    patient = own_patient(db, user)
    a = owned_appointment(db, user, patient, record_id)
    answers = body.model_dump()
    if not any(v.strip() for v in answers.values()):
        raise HTTPException(422, "Add at least one answer")
    a.payload = {**a.payload, "previsit": {**answers, "submitted_at": datetime.now(timezone.utc).isoformat()}}
    p = a.payload
    facts = (f"Patient-reported pre-visit answers for an appointment with {p.get('doctor')}.\n"
             f"Main concern: {p.get('reason', '')}\nSymptoms: {p.get('symptoms', '')}\nDuration: {p.get('duration', '')}\n"
             f"Allergies: {answers['allergies'] or 'not stated'}\nCurrent medicines: {answers['medications'] or 'not stated'}\n"
             f"Relevant history: {answers['history'] or 'not stated'}\nOther notes: {answers['notes'] or 'none'}")
    thread = f"{user.clinic}:{uid()}"
    docs = [r.payload for r in rows(db, user.clinic, "document") if r.payload.get("approved")]
    try:
        result = graph.invoke({"agent": "visit_prep", "language": "English", "input": facts, "documents": docs}, {"configurable": {"thread_id": thread}})
        content, provider = result.get("output", ""), result.get("provider")
    except Exception:
        content, provider = "PROVIDER UNAVAILABLE - STAFF REVIEW REQUIRED\n\n" + facts, "unavailable"
    review = Record(clinic=user.clinic, kind="review", payload={"patient_id": p.get("patient_id"), "agent": "visit_prep", "content": content, "sources": [],
                                                              "provider": provider, "status": "Pending", "thread": thread, "appointment_id": a.id})
    db.add(review)
    audit(db, user.clinic, user.id, "previsit_submitted", a.id)
    db.commit()
    return {"saved": True, "review_status": "Pending doctor review"}


class ChatDraft(BaseModel):
    messages: list[dict] = Field(default_factory=list, max_length=80)
    proposal: dict | None = None
    action: dict | None = None
    mode: Literal["chat", "form"] = "chat"
    input: str = Field(default="", max_length=2000)


DRAFT_HOURS = 24


def chat_draft_record(db, user):
    return db.scalar(select(Record).where(Record.clinic == user.clinic, Record.kind == "chat_draft", Record.operation_key == user.id))


@app.get("/patient/assistant/draft")
def get_chat_draft(user=Depends(current_user), db: Session = Depends(db_session)):
    """The patient's unfinished chat, so it survives page changes, reloads and other windows (24 h)."""
    own_patient(db, user)
    r = chat_draft_record(db, user)
    if not r or r.payload.get("updated", "") < (datetime.now(timezone.utc) - timedelta(hours=DRAFT_HOURS)).isoformat():
        return {"messages": [], "proposal": None, "action": None, "mode": "chat", "updated": None}
    return r.payload


@app.post("/patient/assistant/draft")
def save_chat_draft(body: ChatDraft, user=Depends(current_user), db: Session = Depends(db_session)):
    own_patient(db, user)
    data = body.model_dump()
    for m in data["messages"]:
        if m.get("role") not in ("user", "assistant") or not isinstance(m.get("text"), str):
            raise HTTPException(422, "Invalid chat message")
    if len(json.dumps(data, ensure_ascii=False)) > 200_000:
        raise HTTPException(413, "Chat is too long to save; start over")
    data["updated"] = datetime.now(timezone.utc).isoformat()
    r = chat_draft_record(db, user)
    if r:
        r.payload = data
    else:
        db.add(Record(clinic=user.clinic, kind="chat_draft", operation_key=user.id, payload=data))
    try:
        db.commit()
    except IntegrityError:  # two windows saving at once: keep the latest
        db.rollback()
        r = chat_draft_record(db, user)
        r.payload = data
        db.commit()
    return {"saved": True, "updated": data["updated"]}


@app.post("/patient/assistant/draft/clear")
def clear_chat_draft(user=Depends(current_user), db: Session = Depends(db_session)):
    own_patient(db, user)
    r = chat_draft_record(db, user)
    if r:
        db.delete(r)
        db.commit()
    return {"cleared": True}


class AppointmentUpdate(BaseModel):
    symptoms: str | None = Field(default=None, max_length=2000)
    new_note: str = Field(default="", max_length=1000)
    allergies: str | None = Field(default=None, max_length=1000)
    medications: str | None = Field(default=None, max_length=1000)
    history: str | None = Field(default=None, max_length=2000)


@app.post("/patient/appointments/{record_id}/update")
def patient_update_appointment(record_id: str, body: AppointmentUpdate, user=Depends(current_user), db: Session = Depends(db_session)):
    """Patient adds or corrects details before the visit (e.g. 'pain got worse'). Every change is kept for the doctor."""
    patient = own_patient(db, user)
    a = owned_appointment(db, user, patient, record_id)
    p = dict(a.payload)
    now = datetime.now(timezone.utc).isoformat()
    changes = []
    if body.symptoms is not None and body.symptoms.strip() != str(p.get("symptoms", "")).strip():
        changes.append(f"Symptoms changed from '{p.get('symptoms', '')}' to '{body.symptoms.strip()}'")
        p["symptoms"] = body.symptoms.strip()
    previsit = dict(p.get("previsit") or {})
    for field, label in (("allergies", "Allergies"), ("medications", "Current medicines"), ("history", "History")):
        value = getattr(body, field)
        if value is not None and value.strip() != str(previsit.get(field, "")).strip():
            previsit[field] = value.strip()
            changes.append(f"{label}: {value.strip() or 'cleared'}")
    if previsit != (p.get("previsit") or {}):
        previsit["submitted_at"] = now
        p["previsit"] = previsit
    if body.new_note.strip():
        changes.append(f"Patient note: {body.new_note.strip()}")
    if not changes:
        raise HTTPException(422, "Nothing changed")
    p["patient_updates"] = [*(p.get("patient_updates") or []), {"at": now, "text": "; ".join(changes)}][-20:]
    a.payload = p
    audit(db, user.clinic, user.id, "appointment_details_updated_by_patient", a.id)
    db.commit()
    return serialize(a)


@app.post("/patient/assistant")
def patient_assistant(body: AssistantChat, user=Depends(current_user), db: Session = Depends(db_session)):
    patient = own_patient(db, user)
    if body.messages[-1].role != "user":
        raise HTTPException(422, "The last message must come from the patient")

    def slots_for(doctor, date):
        try:
            return free_slots(db, user.clinic, doctor, date)
        except ValueError:
            return []
    profile = patient.payload
    context = {"profile": {"name": profile.get("name"), "age": profile.get("age"), "gender": profile.get("gender"), "phone": profile.get("phone")},
               "people": known_people(db, user, patient),
               "appointments": [appointment_brief(r) for r in my_appointments(db, user, patient)]}
    try:
        result = booking_agent.run_chat([m.model_dump() for m in body.messages], body.language, profile.get("name", "patient"), DOCTOR_CATALOG, PURPOSES, slots_for, context)
    except providers.ProviderUnavailable:
        raise HTTPException(503, "The chat assistant is unavailable right now. Please use the booking form.")
    audit(db, user.clinic, user.id, "assistant_chat_turn", patient.id)
    db.commit()
    return result


class CallbackInput(BaseModel):
    message: str = Field(min_length=2, max_length=2000)


@app.post("/patient/callback", status_code=201)
def patient_callback(body: CallbackInput, user=Depends(current_user), db: Session = Depends(db_session)):
    patient = own_patient(db, user)
    record = Record(clinic=user.clinic, kind="callback", payload={"patient_id": patient.id, "message": body.message, "status": "Requested"})
    db.add(record)
    audit(db, user.clinic, user.id, "callback_requested", patient.id)
    db.commit()
    return serialize(record)


@app.patch("/callbacks/{record_id}")
def complete_callback(record_id: str, user=Depends(current_user), db: Session = Depends(db_session)):
    allowed(user, {"owner", "doctor", "receptionist"})
    record = find(db, user, "callback", record_id)
    check_patient_scope(db, user, record.payload.get("patient_id"))
    record.payload = {**record.payload, "status": "Completed"}
    audit(db, user.clinic, user.id, "callback_completed", record.id)
    db.commit()
    return serialize(record)


class StaffInput(BaseModel):
    email: str = Field(min_length=5, max_length=254, pattern=r"^[^\s@]+@[^\s@]+\.[^\s@]+$")
    password: str = Field(min_length=8, max_length=200)
    role: Literal["doctor", "receptionist"]
    doctor: str | None = None


@app.post("/staff", status_code=201)
def add_staff(body: StaffInput, user=Depends(current_user), db: Session = Depends(db_session)):
    allowed(user, {"owner"})
    if body.role == "doctor" and body.doctor not in DOCTOR_NAMES:
        raise HTTPException(422, "Choose which doctor this login belongs to")
    staff = User(id=uid(), clinic=user.clinic, email=body.email.strip().lower(), role=body.role, password_hash=password_hash(body.password))
    db.add(staff)
    if body.role == "doctor":
        db.add(Record(clinic=user.clinic, kind="staff_profile", operation_key=staff.id, payload={"user_id": staff.id, "doctor": body.doctor}))
    audit(db, user.clinic, user.id, "staff_account_created")
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Email already registered")
    return {"id": staff.id, "email": staff.email, "role": staff.role, "doctor": body.doctor if body.role == "doctor" else None}


@app.get("/staff")
def list_staff(user=Depends(current_user), db: Session = Depends(db_session)):
    allowed(user, {"owner"})
    people = db.scalars(select(User).where(User.clinic == user.clinic, User.role.in_(("doctor", "receptionist", "owner")))).all()
    return {"staff": [{"id": u.id, "email": u.email, "role": u.role, "doctor": linked_doctor(db, u) if u.role == "doctor" else None} for u in people],
            "doctors": sorted(DOCTOR_NAMES)}


class StaffRemoval(BaseModel):
    confirmed: Literal[True]


@app.post("/staff/{staff_id}/remove")
def remove_staff(staff_id: str, body: StaffRemoval, user=Depends(current_user), db: Session = Depends(db_session)):
    """Owner removes a doctor/receptionist login. Clinical records stay; only the login and its sessions go."""
    allowed(user, {"owner"})
    staff = db.get(User, staff_id)
    if not staff or staff.clinic != user.clinic or staff.role not in ("doctor", "receptionist"):
        raise HTTPException(404, "Staff account not found")
    for session in db.scalars(select(LoginSession).where(LoginSession.user_id == staff.id)).all():
        db.delete(session)
    prof = db.scalar(select(Record).where(Record.clinic == user.clinic, Record.kind == "staff_profile", Record.operation_key == staff.id))
    if prof:
        db.delete(prof)
    email = staff.email
    db.delete(staff)
    audit(db, user.clinic, user.id, "staff_account_removed", staff_id)
    db.commit()
    return {"removed": True, "email": email}


class StaffPassword(BaseModel):
    password: str = Field(min_length=8, max_length=200)


@app.post("/staff/{staff_id}/password")
def reset_staff_password(staff_id: str, body: StaffPassword, user=Depends(current_user), db: Session = Depends(db_session)):
    """Owner sets a new password for a doctor/receptionist login and signs that login out everywhere."""
    allowed(user, {"owner"})
    staff = db.get(User, staff_id)
    if not staff or staff.clinic != user.clinic or staff.role not in ("doctor", "receptionist"):
        raise HTTPException(404, "Staff account not found")
    staff.password_hash = password_hash(body.password)
    for session in db.scalars(select(LoginSession).where(LoginSession.user_id == staff.id)).all():
        db.delete(session)
    audit(db, user.clinic, user.id, "staff_password_reset", staff.id)
    db.commit()
    return {"id": staff.id, "email": staff.email, "reset": True}


class StaffLink(BaseModel):
    doctor: str


@app.post("/staff/{staff_id}/doctor")
def link_staff_doctor(staff_id: str, body: StaffLink, user=Depends(current_user), db: Session = Depends(db_session)):
    allowed(user, {"owner"})
    staff = db.get(User, staff_id)
    if not staff or staff.clinic != user.clinic or staff.role != "doctor":
        raise HTTPException(404, "Doctor account not found")
    if body.doctor not in DOCTOR_NAMES:
        raise HTTPException(422, "Choose a doctor from the clinic list")
    prof = db.scalar(select(Record).where(Record.clinic == user.clinic, Record.kind == "staff_profile", Record.operation_key == staff.id))
    if prof:
        prof.payload = {**prof.payload, "doctor": body.doctor}
    else:
        db.add(Record(clinic=user.clinic, kind="staff_profile", operation_key=staff.id, payload={"user_id": staff.id, "doctor": body.doctor}))
    audit(db, user.clinic, user.id, "staff_doctor_linked", staff.id)
    db.commit()
    return {"id": staff.id, "email": staff.email, "doctor": body.doctor}


@app.get("/doctors")
def doctor_directory(purpose: str | None = None):
    if purpose and purpose not in PURPOSES:
        raise HTTPException(422, "Choose a valid visit purpose")
    return {"doctors": [{**d, "matches_purpose": bool(purpose and purpose in d["purposes"])} for d in DOCTOR_CATALOG], "matching": "visit-category-only", "purposes": sorted(PURPOSES)}





CLINIC_HOURS = {"days": "Monday – Saturday", "from": "9:00 AM", "to": "5:00 PM", "slot_minutes": 30, "closed": "Sunday"}


@app.get("/doctors/overview")
def doctors_overview(user=Depends(current_user), db: Session = Depends(db_session)):
    """Staff directory of doctors: specialty, visit types, hours, login, and today's numbers.
    A doctor login gets the numbers for their own column only."""
    allowed(user, {"owner", "doctor", "receptionist"})
    scope = doctor_scope(db, user)
    today = datetime.now(IST).date()
    week_end = (today + timedelta(days=7)).isoformat()
    logins: dict[str, list[str]] = {}
    from .store import User as _User
    for prof in rows(db, user.clinic, "staff_profile"):
        u = db.get(_User, prof.operation_key) if prof.operation_key else None
        if u and prof.payload.get("doctor"):
            logins.setdefault(prof.payload["doctor"], []).append(u.email)
    appts = rows(db, user.clinic, "appointment")
    out = []
    for d in DOCTOR_CATALOG:
        name = d["name"]
        mine = [a for a in appts if a.payload.get("doctor") == name]
        stats = None
        if not scope or scope == name:
            local = lambda a: datetime.fromisoformat(a.payload["starts_at"].replace("Z", "+00:00")).astimezone(IST)
            live = [a for a in mine if a.payload.get("status") != "Cancelled"]
            todays = [a for a in live if local(a).date() == today]
            states = [((a.payload.get("queue") or {}).get("state") or ("done" if a.payload.get("status") == "Completed" else "booked")) for a in todays]
            upcoming = sorted((a for a in live if local(a) >= datetime.now(IST) and a.payload.get("status") == "Confirmed"), key=lambda a: a.payload["starts_at"])
            stats = {"today": len(todays), "seen_today": sum(1 for a, x in zip(todays, states) if x == "done" or a.payload.get("status") == "Completed"),
                     "waiting": sum(1 for x in states if x in ("waiting", "called")), "with_doctor": sum(1 for x in states if x == "in_consult"),
                     "next_7_days": sum(1 for a in live if today.isoformat() <= local(a).date().isoformat() < week_end),
                     "patients": len({a.payload.get("patient_id") for a in live if a.payload.get("patient_id")}),
                     "next": upcoming[0].payload["starts_at"] if upcoming else None}
        out.append({**d, "hours": CLINIC_HOURS, "has_login": name in logins, "logins": logins.get(name, []) if user.role == "owner" else None,
                    "is_me": scope == name, "stats": stats})
    return {"doctors": out, "hours": CLINIC_HOURS}

# ---------------------------------------------------------------- Agent 2: report & prescription explainer
REPORT_DIR = report_agent.RUNTIME / "uploads"
IST = ZoneInfo("Asia/Kolkata")
PATIENT_HIDDEN_UNTIL_REVIEW = ("flag", "printed_flag")


def report_view(r, staff=False):
    """Staff see everything; patients see flags and the explanation only after the doctor has approved them."""
    p = {k: v for k, v in r.payload.items() if k not in ("file", "thread", "user_id")}
    result = dict(p.get("result") or {})
    if not staff and p.get("status") != "Reviewed":
        result["tests"] = [{k: v for k, v in t.items() if k not in PATIENT_HIDDEN_UNTIL_REVIEW} for t in result.get("tests", [])]
        result.pop("explanation", None)
        result.pop("out_of_range", None)
        p.pop("explanation", None)
    if not staff:
        from .medicine_reminders import reviewed
        if not reviewed(p):
            p["reminders"] = []
        p.pop("draft", None)
    return {"id": r.id, **p, "result": result, "created": r.created}


def run_report_workflow(report_id: str):
    """Background: read -> check -> wait for doctor. Updates the report and opens a doctor review."""
    with Session(engine) as db:
        r = db.get(Record, report_id)
        if not r or r.kind != "report":
            return
        p = r.payload
        thread = f"{r.clinic}:report:{r.id}"
        try:
            report_agent.report_graph.invoke({"file": str(REPORT_DIR / p["file"]), "mime": p["mime"], "language": p.get("language", "English")},
                                             {"configurable": {"thread_id": thread}})
            values = report_agent.report_graph.get_state({"configurable": {"thread_id": thread}}).values
        except Exception:
            values = {"status": "handoff", "model": "unavailable", "result": {}, "output": ""}
        handoff = values.get("status") == "handoff"
        result = values.get("result") or {}
        review = Record(clinic=r.clinic, kind="review", payload={"patient_id": p.get("patient_id"), "agent": "report_explainer", "report_id": r.id,
                        "content": values.get("output") or "", "sources": [], "provider": values.get("model") or "unavailable",
                        "status": "Pending", "thread": thread, "handoff": handoff})
        db.add(review)
        db.flush()
        r.payload = {**p, "status": "Not readable" if handoff and not (result.get("tests") or result.get("medicines")) else "Waiting for doctor",
                     "result": result, "draft": values.get("output") or "", "model": values.get("model"), "review_id": review.id, "thread": thread,
                     "read_at": datetime.now(timezone.utc).isoformat()}
        audit(db, r.clinic, "report-agent", "report_read" if not handoff else "report_handoff", r.id)
        db.commit()


@app.post("/patient/reports", status_code=201)
async def upload_report(background: BackgroundTasks, file: UploadFile = File(), language: Lang = Form("English"), consent: bool = Form(False),
                        note: str = Form("", max_length=500), user=Depends(current_user), db: Session = Depends(db_session)):
    patient = own_patient(db, user)
    if not consent:
        raise HTTPException(422, "Consent is required to have the document read")
    content = await file.read(report_agent.MAX_BYTES + 1)
    if len(content) > report_agent.MAX_BYTES:
        raise HTTPException(413, "File is larger than 8 MB; take a closer photo or upload a smaller PDF")
    mime = (file.content_type or "").split(";")[0].lower()
    if mime == "image/jpg":
        mime = "image/jpeg"
    if not content or mime not in report_agent.MIME_TYPES:
        raise HTTPException(415, "Upload a photo (JPG, PNG, WEBP, HEIC) or a PDF")
    if len([r for r in rows(db, user.clinic, "report") if r.payload.get("patient_id") == patient.id and r.payload.get("uploaded_at", "") > (datetime.now(timezone.utc) - timedelta(days=1)).isoformat()]) >= 20:
        raise HTTPException(429, "Daily upload limit reached; please try again tomorrow")
    record_id = uid()
    folder = REPORT_DIR / user.clinic
    folder.mkdir(parents=True, exist_ok=True)
    name = f"{record_id}.{report_agent.MIME_TYPES[mime]}"
    (folder / name).write_bytes(content)
    r = Record(id=record_id, clinic=user.clinic, kind="report", payload={
        "patient_id": patient.id, "user_id": user.id, "file": f"{user.clinic}/{name}", "mime": mime, "filename": (file.filename or name)[:120],
        "size": len(content), "language": language, "note": note.strip(), "status": "Reading", "result": {}, "reminders": [], "taken": {},
        "uploaded_at": datetime.now(timezone.utc).isoformat()})
    db.add(r)
    audit(db, user.clinic, user.id, "report_uploaded", r.id)
    db.commit()
    background.add_task(run_report_workflow, r.id)
    return report_view(r)


def own_report(db, user, record_id):
    patient = own_patient(db, user)
    r = find(db, user, "report", record_id)
    if r.payload.get("patient_id") != patient.id:
        raise HTTPException(404, "Record not found")
    return r


@app.get("/patient/reports")
def my_reports(user=Depends(current_user), db: Session = Depends(db_session)):
    patient = own_patient(db, user)
    return {"reports": [report_view(r) for r in rows(db, user.clinic, "report") if r.payload.get("patient_id") == patient.id]}


@app.get("/patient/reports/{record_id}/file")
def my_report_file(record_id: str, user=Depends(current_user), db: Session = Depends(db_session)):
    r = own_report(db, user, record_id)
    if not r.payload.get("file"):
        raise HTTPException(404, "This prescription was written in the clinic; there is no uploaded file")
    return FileResponse(REPORT_DIR / r.payload["file"], media_type=r.payload["mime"], filename=r.payload.get("filename"), content_disposition_type="inline")


@app.get("/reports/{record_id}/file")
def staff_report_file(record_id: str, user=Depends(current_user), db: Session = Depends(db_session)):
    allowed(user, {"owner", "doctor"})
    r = find(db, user, "report", record_id)
    check_patient_scope(db, user, r.payload.get("patient_id"))
    if not r.payload.get("file"):
        raise HTTPException(404, "This prescription was written in the clinic; there is no uploaded file")
    audit(db, user.clinic, user.id, "report_file_viewed", r.id)
    db.commit()
    return FileResponse(REPORT_DIR / r.payload["file"], media_type=r.payload["mime"], filename=r.payload.get("filename"), content_disposition_type="inline")


class MedicineReminder(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    times: list[str] = Field(default_factory=list, max_length=6)
    days: int | None = Field(default=None, ge=1, le=365)

    @field_validator("times")
    @classmethod
    def valid_times(cls, value):
        import re as _re
        if any(not _re.fullmatch(r"([01]\d|2[0-3]):[0-5]\d", t) for t in value):
            raise ValueError("Times must look like 08:00")
        return sorted(set(value))


class ReminderInput(BaseModel):
    checked: Literal[True]
    reminders: list[MedicineReminder] = Field(max_length=30)


@app.post("/patient/reports/{record_id}/reminders")
def set_reminders(record_id: str, body: ReminderInput, user=Depends(current_user), db: Session = Depends(db_session)):
    r = own_report(db, user, record_id)
    from .medicine_reminders import validate_schedule
    reminders = validate_schedule(r, [m.model_dump() for m in body.reminders])
    names = {m.get("name") for m in (r.payload.get("result") or {}).get("medicines", [])}
    if any(m.name not in names for m in body.reminders):
        raise HTTPException(422, "Reminders can only be set for medicines on this prescription")
    start = datetime.now(IST).date().isoformat()
    r.payload = {**r.payload, "reminders": [{**m, "start": start} for m in reminders if m["times"]], "patient_checked": True}
    audit(db, user.clinic, user.id, "medicine_reminders_set", r.id)
    db.commit()
    return report_view(r)


class MedicineEmailChoice(BaseModel):
    enabled: bool


@app.post("/patient/reports/{record_id}/email-reminders")
def medicine_email_choice(record_id: str, body: MedicineEmailChoice, user=Depends(current_user), db: Session = Depends(db_session)):
    from . import medicine_reminders as medicine, email_notifications as mail
    r = own_report(db, user, record_id)
    if body.enabled:
        medicine.require_review(r)
        if not r.payload.get("reminders") or not mail.enabled() or not mail.recipient(db, user.clinic, r.payload):
            raise HTTPException(409, "Save a reviewed reminder schedule and connect email first")
    r.payload = {**r.payload, "medicine_email_enabled": body.enabled,
                 "medicine_email_enabled_at": datetime.now(timezone.utc).isoformat() if body.enabled else None}
    audit(db, user.clinic, user.id, "medicine_email_enabled" if body.enabled else "medicine_email_disabled", r.id)
    db.commit()
    return report_view(r)


@app.post("/patient/reports/{record_id}/request-medicine-review")
def request_medicine_review(record_id: str, user=Depends(current_user), db: Session = Depends(db_session)):
    r = own_report(db, user, record_id)
    review = find(db, user, "review", r.payload.get("review_id", ""))
    if review.payload.get("status") != "Pending":
        # The old LangGraph interrupt is complete. A new review checkpoint lets
        # the doctor correct structured medicine data without another model call.
        thread = f"{user.clinic}:report-recheck:{uid()}"
        report_agent.report_graph.update_state({"configurable": {"thread_id": thread}}, {"result": r.payload.get("result", {}), "output": review.payload.get("content", ""), "status": "draft"}, as_node="check")
        report_agent.report_graph.invoke(None, {"configurable": {"thread_id": thread}})
        review.payload = {**review.payload, "status": "Pending", "thread": thread}
    r.payload = {**r.payload, "status": "Waiting for doctor", "medicine_reviewed_at": None, "medicine_email_enabled": False, "reminders": []}
    audit(db, user.clinic, user.id, "medicine_review_requested", r.id)
    db.commit()
    return report_view(r)


class DoseInput(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    time: str = Field(pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    taken: bool = True


@app.post("/patient/reports/{record_id}/taken")
def mark_dose(record_id: str, body: DoseInput, user=Depends(current_user), db: Session = Depends(db_session)):
    r = own_report(db, user, record_id)
    from .medicine_reminders import require_review
    require_review(r)
    today, day = set_taken(r, body.name, body.time, body.taken)
    db.commit()
    return {"date": today, "taken": day}


def set_taken(r, name, time_, taken=True):
    from .medicine_reminders import require_review
    require_review(r)
    if not any(m.get("name") == name and time_ in m.get("times", []) for m in r.payload.get("reminders") or []):
        raise HTTPException(422, "Choose a saved medicine reminder time")
    today = datetime.now(IST).date().isoformat()
    key = f"{name}|{time_}"
    kept = {d: v for d, v in (r.payload.get("taken") or {}).items() if d >= (datetime.now(IST).date() - timedelta(days=30)).isoformat()}
    day = set(kept.get(today, []))
    day.add(key) if taken else day.discard(key)
    kept[today] = sorted(day)
    stamps = {**(r.payload.get("taken_at") or {}), f"{today}|{key}": datetime.now(timezone.utc).isoformat()} if taken else r.payload.get("taken_at") or {}
    r.payload = {**r.payload, "taken": kept, "taken_at": {k: v for k, v in stamps.items() if k[:10] in kept}}
    return today, kept[today]



# ---------------------------------------------------------------- Agent 2 (interactive): reports & medicines assistant
def patient_report_records(db, user, patient):
    return [r for r in rows(db, user.clinic, "report") if r.payload.get("patient_id") == patient.id]


def question_view(q):
    return {"id": q.id, **{k: q.payload.get(k) for k in ("category", "text", "report_id", "status", "answer", "answered_at", "medicine")}, "created": q.created}


def care_context(db, user, patient):
    records = patient_report_records(db, user, patient)
    reports = [report_view(r) for r in records]
    from .medicine_reminders import reviewed
    raw = [{"id": r.id, "reminders": (r.payload.get("reminders") or []) if reviewed(r.payload) else [], "taken": r.payload.get("taken") or {}} for r in records]
    questions = [question_view(q) for q in rows(db, user.clinic, "patient_question") if q.payload.get("patient_id") == patient.id]
    return {"name": patient.payload.get("name"), "reports": reports, "today": care_agent.doses_today(raw), "week": care_agent.adherence(raw, 7), "questions": questions}


class CareChat(BaseModel):
    messages: list[ChatMessage] = Field(min_length=1, max_length=40)
    language: Lang = "English"


@app.post("/patient/care-assistant")
def care_assistant(body: CareChat, user=Depends(current_user), db: Session = Depends(db_session)):
    patient = own_patient(db, user)
    if body.messages[-1].role != "user":
        raise HTTPException(422, "The last message must be from the patient")
    ctx = care_context(db, user, patient)

    def mark(report_id, name, time_, taken):
        r = own_report(db, user, report_id)
        set_taken(r, name, time_, taken)
        db.commit()

    result = care_agent.run([m.model_dump() for m in body.messages], body.language, ctx, {"mark": mark})
    audit(db, user.clinic, user.id, "care_assistant_turn")
    db.commit()
    if result.get("changed"):
        fresh = care_context(db, user, patient)
        result["today"] = fresh["today"]
    return result


class CareDraft(BaseModel):
    messages: list[dict] = Field(default_factory=list, max_length=80)


@app.get("/patient/care-assistant/draft")
def get_care_draft(user=Depends(current_user), db: Session = Depends(db_session)):
    own_patient(db, user)
    r = db.scalar(select(Record).where(Record.clinic == user.clinic, Record.kind == "care_chat", Record.operation_key == user.id))
    return {"messages": (r.payload.get("messages") if r else []) or []}


@app.post("/patient/care-assistant/draft")
def save_care_draft(body: CareDraft, user=Depends(current_user), db: Session = Depends(db_session)):
    own_patient(db, user)
    if len(json.dumps(body.messages)) > 120_000:
        raise HTTPException(413, "Conversation too long")
    r = db.scalar(select(Record).where(Record.clinic == user.clinic, Record.kind == "care_chat", Record.operation_key == user.id))
    if r:
        r.payload = {"messages": body.messages[-80:]}
    else:
        db.add(Record(clinic=user.clinic, kind="care_chat", operation_key=user.id, payload={"messages": body.messages[-80:]}))
    db.commit()
    return {"saved": True}


class ReminderChange(BaseModel):
    report_id: str
    medicine: str = Field(min_length=1, max_length=160)
    times: list[str] = Field(max_length=6)
    days: int | None = Field(default=None, ge=1, le=365)
    confirmed: Literal[True]

    @field_validator("times")
    @classmethod
    def valid_times(cls, value):
        import re as _re
        if any(not _re.fullmatch(r"([01]\d|2[0-3]):[0-5]\d", t) for t in value):
            raise ValueError("Times must look like 08:00")
        return sorted(set(value))


@app.post("/patient/medicines/reminder")
def change_reminder(body: ReminderChange, user=Depends(current_user), db: Session = Depends(db_session)):
    r = own_report(db, user, body.report_id)
    from .medicine_reminders import validate_schedule
    validated = validate_schedule(r, [{"name": body.medicine, "times": body.times, "days": body.days}])[0]
    if body.medicine not in {m.get("name") for m in (r.payload.get("result") or {}).get("medicines", [])}:
        raise HTTPException(422, "That medicine is not on this prescription")
    current = [x for x in r.payload.get("reminders") or [] if x["name"] != body.medicine]
    old = next((x for x in r.payload.get("reminders") or [] if x["name"] == body.medicine), None)
    if body.times:
        current.append({"name": body.medicine, "times": body.times, "days": validated["days"], "start": (old or {}).get("start") or datetime.now(IST).date().isoformat()})
    r.payload = {**r.payload, "reminders": current, "patient_checked": True}
    audit(db, user.clinic, user.id, "medicine_reminder_changed", r.id)
    db.commit()
    return report_view(r)


class QuestionInput(BaseModel):
    category: Literal["question", "side_effect", "missed_doses", "other"] = "question"
    text: str = Field(min_length=3, max_length=1000)
    report_id: str | None = None
    confirmed: Literal[True]


@app.post("/patient/care/questions", status_code=201)
def ask_doctor(body: QuestionInput, user=Depends(current_user), db: Session = Depends(db_session)):
    patient = own_patient(db, user)
    if body.report_id:
        own_report(db, user, body.report_id)
    recent = [q for q in rows(db, user.clinic, "patient_question") if q.payload.get("patient_id") == patient.id and q.created > (datetime.now(timezone.utc) - timedelta(days=1)).isoformat()]
    if len(recent) >= 10:
        raise HTTPException(429, "You have sent many questions today; the clinic will reply soon")
    q = Record(clinic=user.clinic, kind="patient_question", payload={"patient_id": patient.id, "user_id": user.id, "category": body.category, "text": body.text.strip(),
                                                                       "report_id": body.report_id, "status": "Open", "via": "care-assistant"})
    db.add(q)
    audit(db, user.clinic, user.id, "doctor_question_sent", q.id)
    db.commit()
    return question_view(q)


@app.get("/patient/care/questions")
def my_questions(user=Depends(current_user), db: Session = Depends(db_session)):
    patient = own_patient(db, user)
    return {"questions": [question_view(q) for q in rows(db, user.clinic, "patient_question") if q.payload.get("patient_id") == patient.id]}


class AnswerInput(BaseModel):
    answer: str = Field(min_length=1, max_length=2000)


@app.post("/questions/{record_id}/answer")
def answer_question(record_id: str, body: AnswerInput, user=Depends(current_user), db: Session = Depends(db_session)):
    allowed(user, {"owner", "doctor"})
    q = find(db, user, "patient_question", record_id)
    check_patient_scope(db, user, q.payload.get("patient_id"))
    q.payload = {**q.payload, "status": "Answered", "answer": body.answer.strip(), "answered_by": user.id, "answered_at": datetime.now(timezone.utc).isoformat()}
    audit(db, user.clinic, user.id, "doctor_question_answered", q.id)
    db.commit()
    return question_view(q)


@app.get("/adherence")
def clinic_adherence(days: int = 7, user=Depends(current_user), db: Session = Depends(db_session)):
    """Doctor view: are patients following their medicines? Built from the doses patients mark as taken."""
    allowed(user, {"owner", "doctor"})
    days = max(3, min(days, 14))
    by_patient: dict[str, dict] = {}
    from .medicine_reminders import reviewed
    for r in rows(db, user.clinic, "report"):
        if reviewed(r.payload) and r.payload.get("reminders"):
            by_patient.setdefault(r.payload["patient_id"], {"reports": [], "questions": []})["reports"].append({"id": r.id, "reminders": r.payload["reminders"], "taken": r.payload.get("taken") or {}})
    for q in rows(db, user.clinic, "patient_question"):
        by_patient.setdefault(q.payload["patient_id"], {"reports": [], "questions": []})["questions"].append(question_view(q))
    out = []
    doctor = doctor_scope(db, user)
    allowed_ids = scoped_patient_ids(db, user.clinic, doctor) if doctor else None
    for pid, data in by_patient.items():
        if allowed_ids is not None and pid not in allowed_ids:
            continue
        patient = db.get(Record, pid)
        if not patient or patient.clinic != user.clinic:
            continue
        stats = care_agent.adherence(data["reports"], days)
        open_q = [q for q in data["questions"] if q["status"] == "Open"]
        out.append({"patient_id": pid, "name": patient.payload.get("name"), "age": patient.payload.get("age"), "language": patient.payload.get("language"),
                    **stats, "questions": data["questions"][:20], "open_questions": len(open_q),
                    "needs_attention": bool(open_q) or (stats["percent"] is not None and stats["percent"] < 80) or any(m["missed_recent"] for m in stats["medicines"] if m["active"])})
    out.sort(key=lambda x: (not x["needs_attention"], x["percent"] if x["percent"] is not None else 101))
    audit(db, user.clinic, user.id, "adherence_viewed")
    db.commit()
    return {"days": days, "patients": out}



# ---------------------------------------------------------------- Agent 3: Doctor Copilot + medical scribe
def staff_appointment(db, user, appointment_id):
    allowed(user, {"owner", "doctor"})
    a = find(db, user, "appointment", appointment_id)
    check_appointment_scope(db, user, a)
    return a


@app.get("/copilot/queue")
def copilot_queue(date: str | None = None, doctor: str | None = None, period: Literal["day", "past"] = "day", user=Depends(current_user), db: Session = Depends(db_session)):
    allowed(user, {"owner", "doctor"})
    day = date or copilot_agent.now_ist().date().isoformat()
    try:
        datetime.fromisoformat(day)
    except ValueError:
        raise HTTPException(422, "date must be YYYY-MM-DD")
    scope = doctor_scope(db, user)
    return {"date": day, "appointments": copilot_agent.queue(db, user.clinic, day, scope or (doctor if doctor in DOCTOR_NAMES else None), past=period == "past"), "doctor": scope}


@app.post("/copilot/visits/{appointment_id}/complete")
def complete_consultation(appointment_id: str, user=Depends(current_user), db: Session = Depends(db_session)):
    a = staff_appointment(db, user, appointment_id)
    if a.payload.get("status") in {"Cancelled", "No-show"}:
        raise HTTPException(409, "This visit cannot be completed")
    if a.payload.get("status") == "Completed":
        return serialize(a)
    now = copilot_agent.now_ist()
    if datetime.fromisoformat(a.payload["starts_at"].replace("Z", "+00:00")) > now:
        raise HTTPException(409, "A future visit cannot be completed")
    a.payload = {**a.payload, "status": "Completed", "completed_at": now.isoformat(),
                 "queue": {**(a.payload.get("queue") or {}), "state": "done", "done_at": now.isoformat()}}
    audit(db, user.clinic, user.id, "consultation_completed", a.id)
    db.commit()
    return serialize(a)


@app.get("/copilot/brief/{appointment_id}")
def copilot_brief(appointment_id: str, user=Depends(current_user), db: Session = Depends(db_session)):
    a = staff_appointment(db, user, appointment_id)
    n = copilot_agent.note_record(db, user.clinic, a.id)
    return {"brief": copilot_agent.brief(db, user.clinic, a), "note": n.payload if n else None}


class Dictation(BaseModel):
    text: str = Field(min_length=1, max_length=20000)


@app.post("/copilot/notes/{appointment_id}/dictation")
def copilot_dictation(appointment_id: str, body: Dictation, user=Depends(current_user), db: Session = Depends(db_session)):
    a = staff_appointment(db, user, appointment_id)
    n = copilot_agent.note_payload(db, user.clinic, a, create=True)
    if n.payload.get("status") == "Approved":
        raise HTTPException(409, "This visit note is already approved")
    n.payload = {**n.payload, "transcript": (n.payload.get("transcript", "") + " " + body.text.strip()).strip()[-40000:], "updated": copilot_agent.now_ist().isoformat()}
    db.commit()
    return n.payload


class DraftRequest(BaseModel):
    transcript: str | None = Field(default=None, max_length=40000)


@app.post("/copilot/notes/{appointment_id}/draft")
def copilot_draft(appointment_id: str, body: DraftRequest, user=Depends(current_user), db: Session = Depends(db_session)):
    a = staff_appointment(db, user, appointment_id)
    n = copilot_agent.note_payload(db, user.clinic, a, create=True)
    if n.payload.get("status") == "Approved":
        raise HTTPException(409, "This visit note is already approved")
    transcript = (body.transcript if body.transcript is not None else n.payload.get("transcript", "")).strip()
    if not transcript and not any((n.payload.get("note") or {}).get(k) for k in copilot_agent.NOTE_FIELDS):
        raise HTTPException(422, "Dictate or type something first")
    b = copilot_agent.brief(db, user.clinic, a)
    thread = f"{user.clinic}:scribe:{a.id}:{uid()}"
    copilot_agent.scribe_graph.invoke({"transcript": transcript, "context": copilot_agent.visit_context(b), "current": n.payload.get("note"), "language": b["language"]},
                                      {"configurable": {"thread_id": thread}})
    v = copilot_agent.scribe_graph.get_state({"configurable": {"thread_id": thread}}).values
    n.payload = {**n.payload, "transcript": transcript, "note": v.get("note"), "patient_summary": v.get("summary") or n.payload.get("patient_summary", ""),
                 "warnings": v.get("warnings", []), "unclear": v.get("unclear", []), "provider": v.get("model"), "thread": thread, "status": "Draft",
                 "language": b["language"], "summary_stale": False, "updated": copilot_agent.now_ist().isoformat()}
    audit(db, user.clinic, user.id, "visit_note_drafted", a.id)
    db.commit()
    return n.payload


class NoteEdit(BaseModel):
    note: dict
    patient_summary: str = Field(default="", max_length=6000)


@app.patch("/copilot/notes/{appointment_id}")
def copilot_edit(appointment_id: str, body: NoteEdit, user=Depends(current_user), db: Session = Depends(db_session)):
    a = staff_appointment(db, user, appointment_id)
    n = copilot_agent.note_payload(db, user.clinic, a, create=True)
    if n.payload.get("status") == "Approved":
        raise HTTPException(409, "This visit note is already approved")
    note = copilot_agent.clean_note(body.note)
    warnings = copilot_agent.checks(note, copilot_agent.brief(db, user.clinic, a)["allergies"])["warnings"]
    n.payload = {**n.payload, "note": note, "patient_summary": body.patient_summary, "warnings": warnings, "updated": copilot_agent.now_ist().isoformat()}
    db.commit()
    return n.payload


class NoteApproval(NoteEdit):
    confirmed: Literal[True]


@app.post("/copilot/notes/{appointment_id}/approve")
def copilot_approve(appointment_id: str, body: NoteApproval, user=Depends(current_user), db: Session = Depends(db_session)):
    """The only path by which scribe output reaches a patient."""
    a = staff_appointment(db, user, appointment_id)
    n = copilot_agent.note_payload(db, user.clinic, a, create=True)
    if n.payload.get("status") == "Approved":
        raise HTTPException(409, "Already approved")
    note = copilot_agent.clean_note(body.note)
    if not (note.get("assessment") or note.get("plan") or note.get("medicines")):
        raise HTTPException(422, "Add at least an assessment, a plan or a medicine before approving")
    copilot_agent.checks(note, "")
    if n.payload.get("thread"):
        try:
            copilot_agent.scribe_graph.invoke(Command(resume={"approved": True, "reviewer": user.id}), {"configurable": {"thread_id": n.payload["thread"]}})
        except Exception:
            pass  # the record below is the source of truth
    now = copilot_agent.now_ist()
    pid = a.payload.get("patient_id")
    doctor = a.payload.get("doctor") or "Your doctor"
    published = {}
    if note["medicines"]:
        rx = Record(clinic=user.clinic, kind="report", payload={
            "patient_id": pid, "source": "clinic", "file": None, "mime": None, "filename": f"Prescription – {doctor}", "size": 0,
            "language": n.payload.get("language", "English"), "note": "", "status": "Reviewed", "explanation": body.patient_summary.strip(),
            "result": {"document_type": "prescription", "readability": "good", "title": f"Prescription – {doctor}", "document_date": now.strftime("%d/%m/%Y"),
                       "issued_by": doctor, "patient_name": "", "tests": [], "medicines": [{**m, "confidence": "high"} for m in note["medicines"]], "unclear": [],
                       "explanation": {}, "out_of_range": 0},
            "reminders": [{"name": m["name"], "times": m["times"], "days": m.get("days"), "start": now.date().isoformat()} for m in note["medicines"] if m.get("times")],
            "taken": {}, "uploaded_at": now.isoformat(), "appointment_id": a.id, "reviewed_at": now.isoformat(), "reviewer": user.id,
            "medicine_reviewed_at": now.isoformat(), "medicine_reviewer": user.id})
        db.add(rx)
        db.flush()
        published["prescription_id"] = rx.id
    if body.patient_summary.strip():
        rv = Record(clinic=user.clinic, kind="review", payload={"patient_id": pid, "agent": "scribe", "appointment_id": a.id, "content": body.patient_summary.strip(),
                                                              "sources": [], "provider": n.payload.get("provider"), "status": "Approved", "reviewer": user.id})
        db.add(rv)
        db.flush()
        published["summary_id"] = rv.id
    follow = None
    if note.get("follow_up_days"):
        follow = {"due": (now.date() + timedelta(days=int(note["follow_up_days"]))).isoformat(), "reason": note.get("follow_up_reason") or "Follow-up visit",
                  "doctor": doctor, "status": "Due"}
    a.payload = {**a.payload, "status": "Completed", "completed_at": now.isoformat(), **({"follow_up": follow} if follow else {}), **({"tests_ordered": note["tests"]} if note["tests"] else {})}
    n.payload = {**n.payload, "note": note, "patient_summary": body.patient_summary.strip(), "status": "Approved", "approved_by": user.id, "approved_at": now.isoformat(), "published": published}
    followup_agent.plan_after_visit(db, user.clinic, a, note)
    audit(db, user.clinic, user.id, "visit_note_approved", a.id)
    db.commit()
    return n.payload


class CopilotChat(BaseModel):
    messages: list[ChatMessage] = Field(min_length=1, max_length=40)
    appointment_id: str | None = None
    language: Lang = "English"


@app.post("/copilot/chat")
def copilot_chat(body: CopilotChat, user=Depends(current_user), db: Session = Depends(db_session)):
    allowed(user, {"owner", "doctor"})
    if body.appointment_id:
        check_appointment_scope(db, user, find(db, user, "appointment", body.appointment_id))
    ctx = copilot_agent.Ctx(db, user, body.language, body.appointment_id)
    ctx.doctor = doctor_scope(db, user)
    out = copilot_agent.chat(ctx, [m.model_dump() for m in body.messages])
    audit(db, user.clinic, user.id, "copilot_chat", body.appointment_id)
    db.commit()
    return out



# ---------------------------------------------------------------- Agent 4: Follow-up + Smart queue
def checkin_view(c):
    return {"id": c.id, "created": c.created, **{k: v for k, v in c.payload.items() if k not in ("slot_key",)}}


def patient_queue_status(db, user, patient):
    out = []
    for a in followup_agent.today_appointments(db, user.clinic):
        if a.payload.get("patient_id") != patient.id and a.payload.get("booked_by_patient_id") != patient.id:
            continue
        live = followup_agent.live_queue(db, user.clinic, a.payload.get("doctor"))
        mine = next((i for i, r in enumerate(live["queue"]) if r["appointment_id"] == a.id), None)
        row = live["queue"][mine] if mine is not None else None
        state = row["state"] if row else ((a.payload.get("queue") or {}).get("state") or "done")
        out.append({"appointment_id": a.id, "doctor": a.payload.get("doctor"), "booked": a.payload.get("starts_at"), "state": state,
                    "who": a.payload.get("attendee_name") or patient.payload.get("name"), "for_self": a.payload.get("patient_id") == patient.id,
                    "arrived_at": (a.payload.get("queue") or {}).get("arrived_at"),
                    "position": (mine + 1) if mine is not None else None, "ahead": mine if mine is not None else None,
                    "eta": row["eta"] if row else None, "delay_min": row["delay_min"] if row else 0, "consult_minutes": live["consult_minutes"],
                    "expected_arrival": row.get("expected_arrival") if row else None,
                    "can_arrive": state == "booked" and -90 <= (datetime.fromisoformat(a.payload["starts_at"].replace("Z", "+00:00")) - datetime.now(timezone.utc)).total_seconds() / 60 <= 120})
    return out


@app.get("/patient/followups")
def patient_followups(user=Depends(current_user), db: Session = Depends(db_session)):
    patient = own_patient(db, user)
    followup_agent.sweep(db, user.clinic)
    db.commit()
    mine = [c for c in rows(db, user.clinic, "checkin") if c.payload.get("patient_id") == patient.id and c.payload.get("status") in ("Open", "Answered", "Closed")]
    return {"checkins": [checkin_view(c) for c in mine[:12]], "queue": patient_queue_status(db, user, patient)}


class CheckinReply(BaseModel):
    text: str = Field(min_length=1, max_length=2000)
    language: Lang = "English"


YES_WORDS = re.compile(r"\b(yes|ok|okay|sure|haan|han|ji|avunu|sare|aamaa|aama|seri|athe|sheri)\b|हाँ|हां|అవును|సరే|ஆமாம்|சரி|അതെ|ശരി", re.I)
NO_WORDS = re.compile(r"\b(no|nahi|nahin|vaddu|venda|vendaam|illai|keep)\b|नहीं|వద్దు|வேண்டாம்|വേണ്ട", re.I)


@app.post("/patient/followups/{record_id}/reply")
def patient_followup_reply(record_id: str, body: CheckinReply, user=Depends(current_user), db: Session = Depends(db_session)):
    patient = own_patient(db, user)
    c = find(db, user, "checkin", record_id)
    if c.payload.get("patient_id") != patient.id:
        raise HTTPException(404, "Record not found")
    if c.payload.get("status") not in ("Open", "Answered"):
        raise HTTPException(409, "This check-in is closed")
    lang, text = body.language, body.text.strip()
    msgs = c.payload.get("messages", []) + [{"role": "user", "text": text}]
    p = dict(c.payload)
    action = None
    if p["type"] == "earlier_slot":
        a = db.get(Record, p["appointment_id"])
        if YES_WORDS.search(text) and not NO_WORDS.search(text) and a and a.clinic == user.clinic:
            previous = a.payload["starts_at"]
            a.active_slot = p["slot_key"]
            a.payload = {**a.payload, "starts_at": p["slot_starts_at"], "rescheduled_from": previous, "rescheduled_at": datetime.now(timezone.utc).isoformat(), "moved_earlier": True}
            try:
                db.flush()
                reply, p["status"] = followup_agent.tr(lang, "moved", time=followup_agent.when_text(p["slot_starts_at"])), "Closed"
                for other in rows(db, user.clinic, "checkin"):
                    if other.id != c.id and other.payload.get("freed_from") == p["freed_from"] and other.payload.get("status") == "Open":
                        other.payload = {**other.payload, "status": "Closed", "messages": other.payload["messages"] + [{"role": "assistant", "text": followup_agent.tr(other.payload.get("language", "English"), "taken")}]}
                audit(db, user.clinic, user.id, "moved_to_earlier_slot", a.id)
            except IntegrityError:
                db.rollback()
                c = find(db, user, "checkin", record_id)
                p, msgs = dict(c.payload), c.payload.get("messages", []) + [{"role": "user", "text": text}]
                reply, p["status"] = followup_agent.tr(lang, "taken"), "Closed"
        else:
            reply, p["status"] = followup_agent.tr(lang, "declined"), "Closed"
        msgs.append({"role": "assistant", "text": reply, "options": []})
    elif p["type"] == "doctor_message":
        u = followup_agent.understand(text, {"check_in": "message to the doctor", "doctor": p.get("doctor")})
        urgent = "emergency" in u["red_flags"]
        msgs[-1]["at"] = datetime.now(timezone.utc).isoformat()
        msgs.append({"role": "assistant", "text": followup_agent.tr(lang, "emergency" if urgent else "sent_to_doctor"), "options": []})
        p.update({"status": "Answered", "answered_at": datetime.now(timezone.utc).isoformat(), "unread_reply": True, "doctor_summary": text[:300],
                  "red_flags": u["red_flags"], "alert": p.get("alert") or bool(u["red_flags"]) or u["rating"] == "worse", "acknowledged_at": None})
    elif text.lower() == "book" or (p["type"] == "followup_due" and re.search(r"\bbook\b", text, re.I)):
        action = {"type": "booking", "text": f"I want to book a follow-up visit with {p.get('doctor', 'my doctor')}" + (f" around {p['follow_up_due']}" if p.get("follow_up_due") else "")}
        msgs.append({"role": "assistant", "text": "👍", "options": []})
        p["status"] = "Closed" if p["type"] == "followup_due" else p.get("status", "Answered")
    else:
        appt = db.get(Record, p["appointment_id"]) if p.get("appointment_id") else None
        context = {"check_in": p["type"], "visit_reason": (appt.payload.get("reason") if appt else None), "doctor": p.get("doctor"), "medicines": p.get("medicines")}
        u = followup_agent.understand(text, context)
        if "emergency" in u["red_flags"]:
            reply = followup_agent.tr(lang, "emergency")
        elif u["needs_more_detail"] and sum(1 for m in msgs if m["role"] == "user") < 2:
            reply = followup_agent.tr(lang, "ask_more")
        else:
            reply = followup_agent.tr(lang, "worse" if (u["rating"] == "worse" or u["red_flags"]) else "better" if u["rating"] == "better" else "same")
        alert = u["rating"] == "worse" or bool(u["red_flags"])
        options = followup_agent.opts(lang, "opt_book") if alert or u["rating"] == "same" else []
        msgs.append({"role": "assistant", "text": reply, "options": options})
        p.update({"rating": u["rating"], "red_flags": u["red_flags"], "doctor_summary": u["doctor_summary"], "alert": p.get("alert") or alert,
                  "status": "Open" if reply == followup_agent.tr(lang, "ask_more") else "Answered", "answered_at": datetime.now(timezone.utc).isoformat(), "provider": u["provider"]})
        if alert:
            audit(db, user.clinic, user.id, "followup_alert", c.id)
    p["messages"] = msgs[-20:]
    c.payload = p
    db.commit()
    return {"checkin": checkin_view(c), "action": action}


class ArrivalPlan(BaseModel):
    expected_arrival: datetime | None = None


@app.post("/patient/appointments/{record_id}/arrival-plan")
def patient_arrival_plan(record_id: str, body: ArrivalPlan, user=Depends(current_user), db: Session = Depends(db_session)):
    patient = own_patient(db, user)
    a = find(db, user, "appointment", record_id)
    db.refresh(a, with_for_update=True)
    if a.payload.get("patient_id") != patient.id and a.payload.get("booked_by_patient_id") != patient.id:
        raise HTTPException(404, "Record not found")
    q = dict(a.payload.get("queue") or {})
    if a.payload.get("status") != "Confirmed" or q.get("state", "booked") != "booked":
        raise HTTPException(409, "Arrival plans can only change before check-in")
    zone = ZoneInfo("Asia/Kolkata")
    now = followup_agent.now_utc()
    booked = datetime.fromisoformat(a.payload["starts_at"].replace("Z", "+00:00"))
    if booked.astimezone(zone).date() != now.astimezone(zone).date():
        raise HTTPException(409, "Arrival updates are available only for today's appointments")
    expected = body.expected_arrival
    if expected is not None:
        if expected.tzinfo is None or expected.utcoffset() is None:
            raise HTTPException(422, "Include the arrival time zone")
        local = expected.astimezone(zone)
        if expected < max(now, booked) or local.date() != now.astimezone(zone).date() or local.hour >= 17 or local.hour < 9:
            raise HTTPException(422, "Choose a future arrival today, at or after your booking and before 5 PM IST")
    q.update(expected_arrival=expected.astimezone(timezone.utc).isoformat() if expected else None,
             arrival_updated_at=now.isoformat())
    a.payload = {**a.payload, "queue": q}
    audit(db, user.clinic, user.id, "patient_arrival_plan_updated", a.id)
    db.commit()
    return {"queue": patient_queue_status(db, user, patient)}


@app.post("/patient/appointments/{record_id}/arrive")
def patient_arrive(record_id: str, user=Depends(current_user), db: Session = Depends(db_session)):
    patient = own_patient(db, user)
    a = find(db, user, "appointment", record_id)   # arriving late is allowed, so not owned_appointment()
    if a.payload.get("patient_id") != patient.id and a.payload.get("booked_by_patient_id") != patient.id:
        raise HTTPException(404, "Record not found")
    if a.payload.get("status") != "Confirmed":
        raise HTTPException(409, "Only confirmed appointments can be checked in")
    status = next((x for x in patient_queue_status(db, user, patient) if x["appointment_id"] == a.id), None)
    if not status or not status["can_arrive"]:
        raise HTTPException(409, "Check-in opens on the day, up to 90 minutes before your time")
    a.payload = {**a.payload, "queue": {**(a.payload.get("queue") or {}), "state": "waiting", "expected_arrival": None, "arrived_at": datetime.now(timezone.utc).isoformat()}}
    audit(db, user.clinic, user.id, "patient_arrived", a.id)
    db.commit()
    return {"queue": patient_queue_status(db, user, patient)}


@app.get("/followups")
def staff_followups(user=Depends(current_user), db: Session = Depends(db_session)):
    allowed(user, {"owner", "doctor"})
    followup_agent.sweep(db, user.clinic)
    db.commit()
    names = {p.id: p.payload.get("name") for p in rows(db, user.clinic, "patient")}
    delivery: dict[str, dict] = {}
    for kind in ("checkin_email", "checkin_sms"):
        for o in rows(db, user.clinic, kind):
            delivery.setdefault(o.payload.get("checkin_id"), {})[kind.split("_")[1]] = {"status": o.payload.get("status"), "detail": o.payload.get("detail")}
    doctor = doctor_scope(db, user)
    pids = scoped_patient_ids(db, user.clinic, doctor) if doctor else None
    items = [{**checkin_view(c), "patient": names.get(c.payload.get("patient_id"), "Patient"), "delivery": delivery.get(c.id, {})} for c in rows(db, user.clinic, "checkin")
             if pids is None or c.payload.get("patient_id") in pids]
    appts = [a for a in rows(db, user.clinic, "appointment") if not doctor or a.payload.get("doctor") == doctor]
    due = []
    for a in appts:
        fu = a.payload.get("follow_up")
        if fu and fu.get("status") == "Due":
            booked = any(x.payload.get("patient_id") == a.payload.get("patient_id") and x.payload.get("starts_at", "") > (a.payload.get("completed_at") or a.payload["starts_at"])
                         and x.payload.get("status") == "Confirmed" for x in appts if x.id != a.id)
            due.append({"appointment_id": a.id, "patient_id": a.payload.get("patient_id"), "patient": names.get(a.payload.get("patient_id"), "Patient"), "doctor": fu.get("doctor"), "due": fu["due"],
                        "reason": fu.get("reason"), "booked": booked, "overdue": not booked and fu["due"] < datetime.now(IST).date().isoformat()})
    return {"alerts": [i for i in items if i.get("alert") and not i.get("acknowledged_at")],
            "answers": [i for i in items if i.get("status") in ("Answered", "Closed") and i.get("type") in ("post_visit", "missed_doses", "tests_due", "doctor_message")][:30],
            "scheduled": sorted([i for i in items if i.get("status") == "Scheduled"], key=lambda i: i["due"])[:30],
            "open": [i for i in items if i.get("status") == "Open"][:30],
            "follow_ups_due": sorted(due, key=lambda d: d["due"])}


class DirectMessage(BaseModel):
    text: str = Field(min_length=1, max_length=2000)
    thread_id: str | None = None


@app.post("/patients/{patient_id}/message")
def message_patient(patient_id: str, body: DirectMessage, user=Depends(current_user), db: Session = Depends(db_session)):
    """A doctor writes to a patient. It appears in the patient's portal; the patient gets an email nudge without clinical details."""
    allowed(user, {"owner", "doctor"})
    patient = find(db, user, "patient", patient_id)
    check_patient_scope(db, user, patient.id)
    text, now = body.text.strip(), datetime.now(timezone.utc).isoformat()
    if not text:
        raise HTTPException(422, "Write a message first")
    doctor = linked_doctor(db, user) if user.role == "doctor" else None
    if not doctor:
        visits = sorted((a for a in rows(db, user.clinic, "appointment") if a.payload.get("patient_id") == patient.id), key=lambda a: a.payload.get("starts_at", ""))
        doctor = visits[-1].payload.get("doctor") if visits else None
    thread = None
    if body.thread_id:
        thread = find(db, user, "checkin", body.thread_id)
        if thread.payload.get("patient_id") != patient.id:
            raise HTTPException(404, "Record not found")
    else:
        thread = next((c for c in rows(db, user.clinic, "checkin") if c.payload.get("patient_id") == patient.id and c.payload.get("type") == "doctor_message"
                       and c.payload.get("status") != "Closed"), None)
    msg = {"role": "doctor", "text": text, "at": now, "by": user.email}
    if thread is None:
        thread = Record(clinic=user.clinic, kind="checkin", payload={
            "type": "doctor_message", "patient_id": patient.id, "appointment_id": None, "due": now, "status": "Open", "opened_at": now,
            "language": patient.payload.get("language") or "English", "doctor": doctor, "messages": [msg], "rating": None, "red_flags": [],
            "alert": False, "doctor_summary": ""})
        db.add(thread)
    else:
        p = dict(thread.payload)
        if p.get("type") != "doctor_message" and p.get("alert") and not p.get("acknowledged_at"):
            p["acknowledged_at"], p["acknowledged_by"] = now, user.id
        p.update({"messages": (p.get("messages") or [])[-19:] + [msg], "status": "Open", "opened_at": now, "notified_at": None,
                  "nudge_seq": int(p.get("nudge_seq") or 0) + 1, "unread_reply": False, "doctor": p.get("doctor") or doctor})
        thread.payload = p
    db.flush()
    audit(db, user.clinic, user.id, "patient_messaged", thread.id)
    db.commit()
    return {**checkin_view(thread), "patient": patient.payload.get("name")}


@app.post("/followups/{record_id}/close")
def close_thread(record_id: str, user=Depends(current_user), db: Session = Depends(db_session)):
    allowed(user, {"owner", "doctor"})
    c = find(db, user, "checkin", record_id)
    check_patient_scope(db, user, c.payload.get("patient_id"))
    c.payload = {**c.payload, "status": "Closed", "unread_reply": False, "acknowledged_at": c.payload.get("acknowledged_at") or datetime.now(timezone.utc).isoformat()}
    db.commit()
    return checkin_view(c)


class Acknowledge(BaseModel):
    message: str = Field(default="", max_length=1000)


@app.post("/followups/{record_id}/ack")
def acknowledge_followup(record_id: str, body: Acknowledge, user=Depends(current_user), db: Session = Depends(db_session)):
    allowed(user, {"owner", "doctor"})
    c = find(db, user, "checkin", record_id)
    check_patient_scope(db, user, c.payload.get("patient_id"))
    msgs = c.payload.get("messages", []) + ([{"role": "doctor", "text": body.message.strip()}] if body.message.strip() else [])
    c.payload = {**c.payload, "acknowledged_at": datetime.now(timezone.utc).isoformat(), "acknowledged_by": user.id, "messages": msgs}
    audit(db, user.clinic, user.id, "followup_acknowledged", c.id)
    db.commit()
    return checkin_view(c)


@app.get("/queue/live")
def staff_queue(doctor: str, user=Depends(current_user), db: Session = Depends(db_session)):
    allowed(user, {"owner", "doctor", "receptionist"})
    if doctor not in DOCTOR_NAMES:
        raise HTTPException(422, "Choose a doctor")
    scope = doctor_scope(db, user)
    if scope and doctor != scope:
        raise HTTPException(403, "You can only see your own queue")
    live = followup_agent.live_queue(db, user.clinic, doctor)
    names = {p.id: p.payload.get("name") for p in rows(db, user.clinic, "patient")}
    for r in live["queue"]:
        a = db.get(Record, r["appointment_id"])
        r["name"] = a.payload.get("attendee_name") or names.get(r["patient_id"], "Patient")
        r["reason"] = a.payload.get("reason")
    live["possible_no_shows"] = [r["appointment_id"] for r in live["queue"] if r.get("missing")]
    return live


class QueueAction(BaseModel):
    action: Literal["arrived", "call", "start", "done", "no_show"]


@app.post("/queue/{record_id}/action")
def queue_action(record_id: str, body: QueueAction, user=Depends(current_user), db: Session = Depends(db_session)):
    allowed(user, {"owner", "doctor", "receptionist"})
    a = find(db, user, "appointment", record_id)
    check_appointment_scope(db, user, a)
    now = datetime.now(timezone.utc).isoformat()
    q = dict(a.payload.get("queue") or {})
    offered = 0
    if body.action == "arrived":
        q.update(state="waiting", arrived_at=q.get("arrived_at") or now)
    elif body.action == "call":
        q.update(state="called", called_at=now)
    elif body.action == "start":
        q.update(state="in_consult", started_at=now)
    elif body.action == "done":
        q.update(state="done", done_at=now)
    else:
        q.update(state="no_show", no_show_at=now)
        offered = followup_agent.offer_freed_slot(db, user.clinic, a)
        a.active_slot = None
        a.payload = {**a.payload, "status": "No-show"}
    a.payload = {**a.payload, "queue": q}
    audit(db, user.clinic, user.id, f"queue_{body.action}", a.id)
    db.commit()
    return {"queue": followup_agent.live_queue(db, user.clinic, a.payload.get("doctor")), "offered": offered}
