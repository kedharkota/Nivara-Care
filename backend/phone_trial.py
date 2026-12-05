"""Isolated Twilio trial webhook. No login, workspace or patient lookup routes.

English pilot: consent -> attendee -> visit details -> doctor -> slot -> keypad
confirmation. A signed webhook and an explicit test-number allowlist are required.
State and retry responses live in the clinic database, not process memory.
"""
import base64
import hashlib
import hmac
import re
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qsl, urlsplit
from xml.etree.ElementTree import Element, SubElement, tostring
from pathlib import Path
import json
import os
import httpx
import time

from fastapi import FastAPI, HTTPException, Request, Response
from langgraph.graph import StateGraph, START, END
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .settings import get_setting
from .store import Record, engine, audit, uid
from .app import DOCTOR_CATALOG, Booking, free_slots
from .booking_agent import is_emergency

app = FastAPI(title="Kedara trial phone gateway", docs_url=None, redoc_url=None, openapi_url=None)
STOP = "This call has ended without creating a booking. Please use the clinic website or contact reception. Goodbye."
WELCOME = ("Welcome to Nivara Care's English booking pilot. This is an automated assistant, not an emergency service. "
           "Your answers will be transcribed by Twilio and saved to this clinic for scheduling. Audio recording is off. "
           "For this demo, use fictional visit details. Press 1 to agree and continue, or any other key to end.")


@app.middleware("http")
async def request_status(request, call_next):
    started = time.perf_counter()
    response = await call_next(request)
    known = {"/health", "/voice/start", "/voice/step", "/voice/welcome.xml", "/voice/enter"}
    # Status diagnostics only: never bodies, headers, signatures, query strings
    # or patient answers. Useful when trial URL fetchers behave differently.
    path = request.url.path if request.url.path in known else "unmatched"
    if request.url.path.startswith("/voice/call/"):
        path = "/voice/call/[private]/" + ("enter" if request.url.path.endswith("/enter") else "step")
    log = Path(os.getenv("CARERELAY_RUNTIME", "runtime")) / "phone-request-status.jsonl"
    with log.open("a", encoding="utf-8") as output:
        output.write(json.dumps({"at": datetime.now(timezone.utc).isoformat(), "method": request.method,
                                 "path": path, "status": response.status_code,
                                 "milliseconds": round((time.perf_counter()-started)*1000),
                                 "authentication": getattr(request.state, "phone_auth", "not_required")}) + "\n")
    return response


def public_base():
    base = (get_setting("PHONE_PUBLIC_URL", "") or "").rstrip("/")
    parsed = urlsplit(base)
    if parsed.scheme != "https" or not parsed.netloc or parsed.path or parsed.query or parsed.fragment or parsed.username:
        raise HTTPException(503, "Phone gateway public URL is not configured")
    return base


def gateway_token(scope):
    secret = get_setting("PHONE_TRIAL_SECRET", "")
    if not secret:
        return ""
    return hmac.new(secret.encode(), scope.encode(), hashlib.sha256).hexdigest()


def gated_url(path, scope):
    token = gateway_token(scope)
    return public_base() + path + (("&" if "?" in path else "?") + "gate=" + token if token else "")


def call_action(scope, seq=None):
    token = gateway_token(scope)
    if token:
        return public_base() + "/voice/call/" + token + ("/enter" if seq is None else f"/step/{seq}")
    return public_base() + ("/voice/enter" if seq is None else f"/voice/step?seq={seq}")


def signature(url, params, token):
    value = url + "".join(k + params[k] for k in sorted(params))
    return base64.b64encode(hmac.new(token.encode(), value.encode(), hashlib.sha1).digest()).decode()


def twiml(text, action=None, speech=False):
    root = Element("Response")
    parent = root
    if action:
        parent = SubElement(root, "Gather", {
            "input": "speech" if speech else "dtmf", "action": action,
            "method": "POST", "timeout": "8", "actionOnEmptyResult": "true",
            **({"language": "en-IN", "speechTimeout": "auto"} if speech else {"numDigits": "1"}),
        })
    SubElement(parent, "Say", {"voice": "woman", "language": "en-US"}).text = text
    if action:
        SubElement(root, "Say", {"voice": "woman", "language": "en-US"}).text = "No answer was received. Nothing has been booked. Goodbye."
    SubElement(root, "Hangup")
    return tostring(root, encoding="unicode")


def xml(text):
    return Response(text, media_type="text/xml", headers={"Cache-Control": "no-store"})


def slots(db, clinic, doctor):
    from zoneinfo import ZoneInfo
    today = datetime.now(ZoneInfo("Asia/Kolkata"))
    result = []
    for offset in range(7):
        result.extend(free_slots(db, clinic, doctor, (today + timedelta(days=offset)).strftime("%Y-%m-%d")))
        if len(result) >= 3:
            break
    return result[:3]


def spoken_slot(value):
    return datetime.fromisoformat(value).strftime("%A %d %B at %I:%M %p") + " India time"


def doctor_menu():
    return "Choose the visit category yourself. " + " ".join(
        f"Press {i} for {d['name']}, {d['specialty']}." for i, d in enumerate(DOCTOR_CATALOG, 1))


def prompt(state, base):
    stage = state["stage"]
    texts = {
        "consent": WELCOME,
        "name": "Say the full name of the person attending. You may book for yourself, a family member or a friend with their permission.",
        "details": "Say the purpose of the visit, any other symptoms or none, and how long the concern has been present. Please do not give emergency information on this booking line.",
        "doctor": doctor_menu(),
    }
    if stage == "slot":
        text = "Available appointments. " + " ".join(f"Press {i} for {spoken_slot(s)}." for i, s in enumerate(state["slots"], 1))
    elif stage == "confirm":
        text = (f"Please check what I heard. Patient: {state['name']}. Visit details: {state['details']}. "
                f"Doctor: {state['doctor']}. Time: {spoken_slot(state['selected_slot'])}. "
                "The number receiving this call will be the booking contact. Press 1 to confirm this booking and permission to share these details, "
                "press 2 to choose another time, or press 9 to cancel. Nothing is booked until you press 1.")
    elif stage == "done":
        return twiml(state["message"])
    else:
        text = texts[stage]
    action = call_action("step:" + state["call_sid"], state["seq"])
    return twiml(text, action, speech=stage in {"name", "details"})


def end(state, message=STOP):
    return {**state, "stage": "done", "message": message}


def commit_booking(db, state):
    """One transaction with the call state, unique slot and per-call operation key."""
    key = "phone:" + state["call_sid"]
    prior = db.scalar(select(Record).where(Record.clinic == state["clinic"], Record.kind == "appointment", Record.operation_key == key))
    if prior:
        return prior.id
    patient_id = uid()
    booking = Booking(patient_id=patient_id, attendee_name=state["name"], doctor=state["doctor"],
                      starts_at=state["selected_slot"], reason=state["details"][:500], purpose="Other",
                      symptoms="See caller's combined visit details", duration="See caller's combined visit details",
                      preferred_language="English", booking_method="voice-assisted", confirmed=True,
                      notes="Telephone pilot; contact phone is not proof of patient identity. Staff must verify details at check-in.")
    data = booking.model_dump(mode="json")
    patient = Record(id=patient_id, clinic=state["clinic"], kind="patient", operation_key=key,
                     payload={"name": state["name"], "phone": state["contact"][-10:], "language": "English",
                              "intake": "Pending", "allergies": "Unknown", "medications": "Unknown",
                              "registration_source": "telephone", "identity_verified": False,
                              "booking_permission_confirmed": True})
    appointment = Record(id=uid(), clinic=state["clinic"], kind="appointment", operation_key=key,
                         active_slot=f"{booking.doctor}:{booking.starts_at.isoformat()}",
                         payload={**data, "request": data, "status": "Confirmed", "source": "telephone"})
    # A savepoint keeps the call row locked if a competing booking takes the slot.
    with db.begin_nested():
        db.add_all([patient, appointment]); db.flush()
        audit(db, state["clinic"], "phone-pilot", "appointment_booked", appointment.id)
    return appointment.id


def advance(state, db, digits, speech):
    state = dict(state)
    if state["stage"] == "done":
        return state
    state["seq"] += 1
    if state["seq"] >= 9:
        return end(state, "The trial call has reached its turn limit. " + STOP)
    if digits == "9":
        return end(state)
    if speech and is_emergency(speech):
        return end(state, "This booking line cannot help with emergencies. Seek urgent help from your local emergency service. Nothing has been booked.")
    stage = state["stage"]
    if stage == "consent":
        return {**state, "stage": "name"} if digits == "1" else end(state)
    if stage == "name" and 2 <= len(speech) <= 80:
        return {**state, "name": speech, "stage": "details"}
    if stage == "details" and 3 <= len(speech) <= 500:
        return {**state, "details": speech, "stage": "doctor"}
    if stage == "doctor" and digits in [str(i) for i in range(1, len(DOCTOR_CATALOG) + 1)]:
        doctor = DOCTOR_CATALOG[int(digits) - 1]["name"]
        choices = slots(db, state["clinic"], doctor)
        if not choices:
            return end(state, "No appointments are available for that doctor in the next week. " + STOP)
        return {**state, "doctor": doctor, "slots": choices, "stage": "slot"}
    if stage == "slot" and digits in [str(i) for i in range(1, len(state["slots"]) + 1)]:
        return {**state, "selected_slot": state["slots"][int(digits) - 1], "stage": "confirm"}
    if stage == "confirm":
        if digits == "2":
            return {**state, "stage": "slot"}
        if digits == "1":
            try:
                reference = commit_booking(db, state)
                return end({**state, "appointment_id": reference}, f"Your appointment with {state['doctor']} on {spoken_slot(state['selected_slot'])} is confirmed. Please contact reception to make changes. Goodbye.")
            except (IntegrityError, ValueError):
                choices = slots(db, state["clinic"], state["doctor"])
                if not choices:
                    return end(state)
                return {**state, "slots": choices, "stage": "slot"}
    # No speech or invalid choices cause a bounded repeat, never a booking.
    return state


# Each webhook runs the LangGraph guard and scheduling nodes, then persists its
# resulting state and TwiML together. It never runs an LLM inside a 5s webhook.
def guard_node(ctx):
    if ctx["state"]["stage"] == "done":
        return {**ctx, "stop": True}
    return {**ctx, "stop": False}


def scheduling_node(ctx):
    return {**ctx, "state": advance(ctx["state"], ctx["db"], ctx["digits"], ctx["speech"])}


workflow = StateGraph(dict)
workflow.add_node("guard", guard_node)
workflow.add_node("schedule", scheduling_node)
workflow.add_edge(START, "guard")
workflow.add_conditional_edges("guard", lambda ctx: "stop" if ctx["stop"] else "continue", {"stop": END, "continue": "schedule"})
workflow.add_edge("schedule", END)
phone_graph = workflow.compile()


async def verified_form(request):
    request.state.phone_auth = "rejected"
    if get_setting("PHONE_TRIAL_ENABLED", "false") != "true":
        raise HTTPException(503, "Phone pilot is disabled")
    body = b""
    async for chunk in request.stream():
        body += chunk
        if len(body) > 16000:
            raise HTTPException(400, "Webhook is too large")
    if not request.headers.get("content-type", "").startswith("application/x-www-form-urlencoded"):
        raise HTTPException(400, "Invalid webhook")
    try:
        pairs = parse_qsl(body.decode("utf-8"), keep_blank_values=True, max_num_fields=100)
    except (UnicodeDecodeError, ValueError):
        raise HTTPException(400, "Invalid webhook encoding")
    form = dict(pairs)
    if len(form) != len(pairs):
        raise HTTPException(400, "Duplicate webhook fields")
    # Build the signed URL from trusted configuration, never forwarded headers.
    url = public_base() + request.url.path + ("?" + request.url.query if request.url.query else "")
    token = get_setting("TWILIO_AUTH_TOKEN", "")
    received = request.headers.get("X-Twilio-Signature", "")
    signed = bool(token and received and hmac.compare_digest(signature(url, form, token), received))
    if not signed:
        # Trial relays may not preserve the account signature. An alternative
        # requires a private per-launch capability, not an unsigned public URL.
        expiry = get_setting("PHONE_TRIAL_EXPIRES", "")
        scope = "enter" if request.url.path.endswith("/enter") else "step:" + form.get("CallSid", "")
        expected = gateway_token(scope)
        gate = request.query_params.get("gate", "") or request.path_params.get("gate", "")
        valid_path = request.url.path in {"/voice/enter", "/voice/step"} or request.url.path.startswith("/voice/call/")
        if not valid_path or not expected or not expiry or datetime.fromisoformat(expiry) < datetime.now(timezone.utc) or not hmac.compare_digest(gate, expected):
            raise HTTPException(403, "Invalid provider signature or private call token")
        sid = form.get("CallSid", "")
        if not re.fullmatch(r"CA[0-9a-fA-F]{32}", sid):
            raise HTTPException(403, "Invalid call identifier")
        clinic = get_setting("PHONE_CLINIC_ID", "")
        with Session(engine) as db:
            existing = db.scalar(select(Record).where(Record.clinic == clinic, Record.kind == "phone_call", Record.operation_key == sid))
            if existing and datetime.fromisoformat(existing.payload["state"]["expires"]) < datetime.now(timezone.utc):
                raise HTTPException(403, "Call session expired")
            verified_contact = existing.payload["state"]["contact"] if existing else None
        if not verified_contact:
            # Do not trust a claimed number or CallSid from a callback. Verify
            # the actual live call against this account using its private token.
            account = get_setting("TWILIO_ACCOUNT_SID", "")
            try:
                response = httpx.get(f"https://api.twilio.com/2010-04-01/Accounts/{account}/Calls/{sid}.json", auth=(account, token), timeout=2.5)
                call = response.json() if response.is_success else {}
            except (httpx.HTTPError, ValueError):
                raise HTTPException(503, "Call verification unavailable")
            if call.get("sid") != sid or call.get("account_sid") != account or call.get("status") != "in-progress":
                raise HTTPException(403, "No matching active call in this account")
            verified_contact = call.get("to", "") if call.get("direction", "").startswith("outbound") else call.get("from", "")
        form["AccountSid"] = get_setting("TWILIO_ACCOUNT_SID")
        form["To"] = verified_contact
        form["Direction"] = "outbound-api"
    if form.get("AccountSid") != get_setting("TWILIO_ACCOUNT_SID") or not re.fullmatch(r"CA[0-9a-fA-F]{32}", form.get("CallSid", "")):
        raise HTTPException(403, "Invalid provider account")
    contact = form.get("To", "") if form.get("Direction", "").startswith("outbound") else form.get("From", "")
    allowed = (get_setting("PHONE_TEST_NUMBERS", "") or "").split(",")
    if not re.fullmatch(r"\+91[6-9]\d{9}", contact) or contact not in allowed:
        raise HTTPException(403, "Phone pilot is restricted to configured test numbers")
    form["_contact"] = contact
    request.state.phone_auth = "provider_signature" if signed else "private_token_verified_call"
    return form


@app.get("/health")
def health():
    return {"status": "ok", "service": "isolated-phone-pilot", "languages": ["English"]}


def begin_call(form, accept_consent=False):
    clinic = get_setting("PHONE_CLINIC_ID", "")
    if not clinic:
        raise HTTPException(503, "Clinic is not configured")
    sid = form["CallSid"]
    with Session(engine) as db:
        existing = db.scalar(select(Record).where(Record.clinic == clinic, Record.kind == "phone_call", Record.operation_key == sid))
        if existing:
            if datetime.fromisoformat(existing.payload["state"]["expires"]) < datetime.now(timezone.utc):
                return xml(twiml(STOP))
            return xml(existing.payload["last_xml"])
        state = {"stage": "consent", "seq": 0, "clinic": clinic, "call_sid": sid, "contact": form["_contact"],
                 "expires": (datetime.now(timezone.utc) + timedelta(minutes=12)).isoformat()}
        if accept_consent:
            state = phone_graph.invoke({"state": state, "db": db, "digits": form.get("Digits", ""), "speech": ""})["state"]
        result = prompt(state, public_base())
        db.add(Record(clinic=clinic, kind="phone_call", operation_key=sid, payload={"state": state, "responses": {}, "last_xml": result}))
        try:
            db.commit()
        except IntegrityError:
            db.rollback()
            existing = db.scalar(select(Record).where(Record.clinic == clinic, Record.kind == "phone_call", Record.operation_key == sid))
            return xml(existing.payload["last_xml"])
        return xml(result)


@app.post("/voice/start")
async def start(request: Request):
    return begin_call(await verified_form(request))


@app.api_route("/voice/welcome.xml", methods=["GET", "POST"])
def welcome(gate: str = ""):
    # Some trial interfaces fetch the initial TwiML without a call signature.
    # This public bootstrap is generic and read-only. It never reads or creates
    # a patient/call record. Its consent callback still MUST be signed.
    if get_setting("PHONE_TRIAL_ENABLED", "false") != "true":
        raise HTTPException(503, "Phone pilot is disabled")
    expected = gateway_token("welcome")
    expiry = get_setting("PHONE_TRIAL_EXPIRES", "")
    if not expected or not expiry or datetime.fromisoformat(expiry) < datetime.now(timezone.utc):
        raise HTTPException(503, "Private call setup is missing or expired")
    if not hmac.compare_digest(gate, expected):
        raise HTTPException(403, "Private call link required")
    return xml(twiml(WELCOME, call_action("enter")))


@app.post("/voice/enter")
@app.post("/voice/call/{gate}/enter")
async def enter(request: Request):
    form = await verified_form(request)
    if form.get("Digits") != "1":
        return xml(twiml(STOP))
    return begin_call(form, accept_consent=True)


@app.post("/voice/step")
@app.post("/voice/call/{gate}/step/{seq}")
async def step(request: Request, seq: int):
    form = await verified_form(request)
    clinic = get_setting("PHONE_CLINIC_ID", "")
    with Session(engine) as db:
        record = db.scalar(select(Record).where(Record.clinic == clinic, Record.kind == "phone_call", Record.operation_key == form["CallSid"]).with_for_update())
        if not record:
            raise HTTPException(404, "Call session not found")
        stored = record.payload
        state = stored["state"]
        if datetime.fromisoformat(state["expires"]) < datetime.now(timezone.utc) or state["contact"] != form["_contact"]:
            return xml(twiml(STOP))
        if str(seq) in stored["responses"]:
            return xml(stored["responses"][str(seq)])
        if seq != state["seq"]:
            raise HTTPException(409, "Out-of-order call step")
        state = phone_graph.invoke({"state": state, "db": db, "digits": form.get("Digits", ""), "speech": form.get("SpeechResult", "").strip()})["state"]
        result = prompt(state, public_base())
        record.payload = {"state": state, "responses": {**stored["responses"], str(seq): result}, "last_xml": result}
        db.commit()
        return xml(result)
