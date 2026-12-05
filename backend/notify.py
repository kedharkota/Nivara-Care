"""Patient notifications: an outbox of SMS/WhatsApp messages with an optional Twilio sender.

Every message is saved as a "notification" record (so staff can see what was or was not sent).
Nothing is sent until TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_FROM are configured;
until then each record honestly says "not_configured". TWILIO_FROM may be a phone number
(SMS) or "whatsapp:+<number>" (WhatsApp).
"""
import logging
import threading
import time
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo
import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session
from .settings import get_setting
from .store import Record, engine

log = logging.getLogger("uvicorn.error")
IST = ZoneInfo("Asia/Kolkata")

MESSAGES = {
    "English": {"booked": "Nivara Care: {name}, your appointment with {doctor} is confirmed for {when}. Please arrive 10 minutes early.",
                "cancelled": "Nivara Care: {name}, your appointment with {doctor} on {when} has been cancelled.",
                "rescheduled": "Nivara Care: {name}, your appointment with {doctor} is moved to {when}.",
                "reminder": "Nivara Care reminder: {name}, you have an appointment with {doctor} on {when}."},
    "Hindi": {"booked": "निवारा केयर: {name}, {doctor} के साथ आपका अपॉइंटमेंट {when} के लिए पक्का है। कृपया 10 मिनट पहले पहुँचें।",
              "cancelled": "निवारा केयर: {name}, {when} को {doctor} के साथ आपका अपॉइंटमेंट रद्द कर दिया गया है।",
              "rescheduled": "निवारा केयर: {name}, {doctor} के साथ आपका अपॉइंटमेंट अब {when} को है।",
              "reminder": "निवारा केयर याद दिलाता है: {name}, {when} को {doctor} के साथ आपका अपॉइंटमेंट है।"},
    "Telugu": {"booked": "నివారా కేర్: {name}, {doctor} తో మీ అపాయింట్‌మెంట్ {when} కి ఖరారైంది. దయచేసి 10 నిమిషాలు ముందుగా రండి.",
               "cancelled": "నివారా కేర్: {name}, {when} న {doctor} తో మీ అపాయింట్‌మెంట్ రద్దు చేయబడింది.",
               "rescheduled": "నివారా కేర్: {name}, {doctor} తో మీ అపాయింట్‌మెంట్ {when} కి మార్చబడింది.",
               "reminder": "నివారా కేర్ రిమైండర్: {name}, {when} న {doctor} తో మీకు అపాయింట్‌మెంట్ ఉంది."},
    "Tamil": {"booked": "நிவாரா கேர்: {name}, {doctor} உடன் உங்கள் சந்திப்பு {when} க்கு உறுதியானது. 10 நிமிடம் முன்னதாக வாருங்கள்.",
              "cancelled": "நிவாரா கேர்: {name}, {when} அன்று {doctor} உடனான உங்கள் சந்திப்பு ரத்து செய்யப்பட்டது.",
              "rescheduled": "நிவாரா கேர்: {name}, {doctor} உடனான உங்கள் சந்திப்பு {when} க்கு மாற்றப்பட்டது.",
              "reminder": "நிவாரா கேர் நினைவூட்டல்: {name}, {when} அன்று {doctor} உடன் சந்திப்பு உள்ளது."},
    "Malayalam": {"booked": "നിവാര കെയർ: {name}, {doctor} യുമായുള്ള അപ്പോയിന്റ്മെന്റ് {when} ന് ഉറപ്പായി. 10 മിനിറ്റ് നേരത്തെ എത്തുക.",
                  "cancelled": "നിവാര കെയർ: {name}, {when} ന് {doctor} യുമായുള്ള അപ്പോയിന്റ്മെന്റ് റദ്ദാക്കി.",
                  "rescheduled": "നിവാര കെയർ: {name}, {doctor} യുമായുള്ള അപ്പോയിന്റ്മെന്റ് {when} ലേക്ക് മാറ്റി.",
                  "reminder": "നിവാര കെയർ ഓർമ്മപ്പെടുത്തൽ: {name}, {when} ന് {doctor} യുമായി അപ്പോയിന്റ്മെന്റ് ഉണ്ട്."},
}


def configured() -> bool:
    from . import comms_provider as comms
    return comms.enabled() and any(comms.configured(c) for c in comms.channels())


def _when(starts_at: str) -> str:
    local = datetime.fromisoformat(str(starts_at).replace("Z", "+00:00")).astimezone(IST)
    return local.strftime("%a %d %b, %I:%M %p").replace(" 0", " ")


def queue(db: Session, clinic: str, appointment: dict, kind: str, phone: str | None, name: str) -> dict:
    """Persist an outbox event. Network delivery happens after the caller commits."""
    import hashlib
    from . import comms_provider as comms
    language = appointment.get("preferred_language") if appointment.get("preferred_language") in MESSAGES else "English"
    fields = {"name":name or "", "doctor":appointment.get("doctor", ""), "when":_when(appointment["starts_at"])}
    text = MESSAGES[language][kind].format(**fields)
    from . import email_notifications as email
    email_result = email.queue_email(db, clinic, appointment, kind)
    results=[]
    for channel in comms.channels():
        event = f"{appointment.get('id')}:{kind}:{appointment['starts_at']}:{channel}"
        operation = hashlib.sha256(event.encode()).hexdigest()
        existing = db.scalar(select(Record).where(Record.clinic==clinic, Record.kind=="notification", Record.operation_key==operation))
        if existing:
            results.append({k:existing.payload.get(k) for k in ("status","channel","detail")});continue
        status = "skipped" if not phone else "pending" if configured() and comms.configured(channel) else "not_configured"
        note={"kind":kind,"to":f"******{phone[-4:]}" if phone else "","text":text,"status":status,
              "detail":"Queued for delivery" if status=="pending" else "Provider not connected or sending not enabled" if phone else "No mobile number on record",
              "provider":comms.provider(),"channel":channel,"appointment_id":appointment.get("id"),"starts_at":appointment["starts_at"],
              "language":language,"fields":fields,"attempts":0}
        db.add(Record(clinic=clinic,kind="notification",operation_key=operation,payload=note))
        results.append({k:note[k] for k in ("status","channel","detail")})
    if email_result:
        results.insert(0, email_result)
    return {**(results[0] if results else {"status":"disabled","channel":"none","detail":"No channel selected"}),"channels":results}


def contact_for(db: Session, appointment: dict) -> tuple[str | None, str]:
    patient = db.get(Record, appointment.get("patient_id"))
    payload = patient.payload if patient else {}
    return payload.get("phone"), payload.get("name") or appointment.get("attendee_name") or ""


def process_outbox(limit=20):
    from . import comms_provider as comms
    from .email_notifications import process_email_outbox
    email_done = process_email_outbox(limit)
    if not comms.enabled():return email_done
    done=0
    with Session(engine) as db:
        candidates=db.scalars(select(Record).where(Record.kind=="notification").order_by(Record.created)).all()
        for candidate in candidates:
            if done>=limit:break
            if candidate.payload.get("status") not in ("pending","retry"):continue
            record=db.scalar(select(Record).where(Record.id==candidate.id).with_for_update(skip_locked=True).execution_options(populate_existing=True))
            if not record or record.payload.get("status") not in ("pending","retry"):continue
            p=dict(record.payload)
            if p.get("next_attempt","")>datetime.now(timezone.utc).isoformat():continue
            appointment=db.get(Record,p.get("appointment_id"))
            if not appointment or appointment.clinic!=record.clinic:
                record.payload={**p,"status":"skipped","detail":"Appointment unavailable"};db.commit();continue
            if p["kind"] in ("booked","reminder") and (appointment.payload.get("status")!="Confirmed" or appointment.payload.get("starts_at")!=p.get("starts_at")):
                record.payload={**p,"status":"skipped","detail":"Appointment changed before delivery"};db.commit();continue
            if comms.provider()!=p.get("provider"):
                record.payload={**p,"status":"blocked","detail":"Provider changed; staff review required"};db.commit();continue
            phone,_=contact_for(db,appointment.payload)
            record.payload={**p,"status":"dispatching","attempts":p.get("attempts",0)+1};db.commit()
            result=comms.send(p["channel"],phone,p["text"],p["kind"],p["language"],p["fields"])
            attempts=record.payload["attempts"]
            if result["status"]=="retry":
                result.update(status="retry" if attempts<4 else "failed",next_attempt=(datetime.now(timezone.utc)+timedelta(seconds=30*2**attempts)).isoformat())
            record.payload={**record.payload,**result,"last_attempt":datetime.now(timezone.utc).isoformat()};db.commit();done+=1
    return done + email_done


def send_due_reminders() -> int:
    now = datetime.now(timezone.utc);count=0
    with Session(engine) as db:
        for a in db.scalars(select(Record).where(Record.kind=="appointment").with_for_update(skip_locked=True)).all():
            p=a.payload
            if p.get("status")!="Confirmed" or p.get("reminder_sent"):continue
            try:start=datetime.fromisoformat(str(p["starts_at"]).replace("Z","+00:00"))
            except (KeyError,ValueError):continue
            if now<start<=now+timedelta(hours=24):
                phone,name=contact_for(db,p)
                queue(db,a.clinic,{**p,"id":a.id},"reminder",phone,name)
                a.payload={**p,"reminder_sent":now.isoformat()};count+=1
        db.commit()
    return count


_started=False

def start_reminder_loop(every_seconds=15):
    global _started
    if _started:return
    _started=True
    def loop():
        last_sweep=0.0
        while True:
            try:
                if time.monotonic()-last_sweep>=900:
                    send_due_reminders();last_sweep=time.monotonic()
                process_outbox()
                from .followup_agent import process_messages
                process_messages()   # agent 4: open due check-ins, email/SMS the patients, alert doctors
            except Exception as exc:log.warning("notifications: worker failed: %s",type(exc).__name__)
            time.sleep(every_seconds)
    threading.Thread(target=loop,name="kedara-messaging",daemon=True).start()
