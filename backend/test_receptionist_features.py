"""Cancel/reschedule, my appointments, remembered people, earliest slot, pre-visit, notifications."""
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo
from sqlalchemy import select
from sqlalchemy.orm import Session
from .test_api import client, signup_patient
from . import providers, booking_agent, notify
from .store import Record, engine
import pytest

IST = ZoneInfo("Asia/Kolkata")

@pytest.fixture(autouse=True)
def offline(monkeypatch):
    booking_agent._gemini_paused_until = 0.0
    monkeypatch.setattr(providers, "chat_step", lambda *a, **k: (_ for _ in ()).throw(providers.ProviderUnavailable("down")))
    yield
    booking_agent._gemini_paused_until = 0.0

def workday(offset):
    # Count open days so adjacent offsets never collapse onto the same Monday.
    # Tests share a clinic; rolling a Sunday forward previously double-booked it.
    d = datetime.now(IST)
    for _ in range(offset):
        d += timedelta(days=1)
        while d.weekday() == 6:
            d += timedelta(days=1)
    return d.strftime("%Y-%m-%d")

def book(browser, day, hhmm, doctor="Dr. Sana Ali", key="k", attendee=None):
    body = {"doctor": doctor, "starts_at": f"{day}T{hhmm}:00+05:30", "reason": "Ear pain", "purpose": "Ear, nose and throat", "symptoms": "None reported",
            "duration": "3 days", "booking_method": "chat-assistant", "chat_summary": "Booked through chat.", "confirmed": True}
    if attendee:
        body["attendee"] = {**attendee, "permission": True}
    r = browser.post("/patient/appointments", headers={"Idempotency-Key": "features-" + key}, json=body)
    assert r.status_code == 201, r.text
    return r.json()

def chat(browser, history, text, language="English"):
    history.append({"role": "user", "text": text})
    r = browser.post("/patient/assistant", json={"messages": history, "language": language})
    assert r.status_code == 200, r.text
    history.append({"role": "assistant", "text": r.json()["reply"]})
    return r.json()

def test_reschedule_cancel_endpoints_and_notifications():
    browser, pid = signup_patient("features-a@test.local", "9000000301")
    other, _ = signup_patient("features-b@test.local", "9000000302")
    day = workday(14)
    appt = book(browser, day, "10:00", key="a1")
    assert appt["chat_summary"] == "Booked through chat." and appt["notification"]["status"] == "not_configured"
    assert other.post(f"/patient/appointments/{appt['id']}/cancel", json={"confirmed": True}).status_code == 404
    r = browser.post(f"/patient/appointments/{appt['id']}/reschedule", json={"starts_at": f"{day}T11:30:00+05:30", "confirmed": True})
    assert r.status_code == 200, r.text
    slots = browser.get(f"/availability?doctor=Dr. Sana Ali&date={day}").json()["slots"]
    assert f"{day}T10:00:00+05:30" in slots and f"{day}T11:30:00+05:30" not in slots
    blocker = book(other, day, "12:00", key="b1")
    assert browser.post(f"/patient/appointments/{appt['id']}/reschedule", json={"starts_at": f"{day}T12:00:00+05:30", "confirmed": True}).status_code == 409
    assert browser.post(f"/patient/appointments/{appt['id']}/cancel", json={"confirmed": True}).json()["status"] == "Cancelled"
    assert browser.post(f"/patient/appointments/{appt['id']}/cancel", json={"confirmed": True}).status_code == 409
    with Session(engine) as db:
        kinds = [r.payload["kind"] for r in db.scalars(select(Record).where(Record.kind == "notification")).all() if r.payload.get("appointment_id") == appt["id"]]
    assert kinds == ["booked", "rescheduled", "cancelled"] or sorted(kinds) == sorted(["booked", "rescheduled", "cancelled"])
    assert blocker["status"] == "Confirmed"

def test_previsit_creates_doctor_review():
    browser, pid = signup_patient("features-c@test.local", "9000000303")
    appt = book(browser, workday(15), "10:00", key="c1")
    assert browser.post(f"/patient/appointments/{appt['id']}/previsit", json={}).status_code == 422
    r = browser.post(f"/patient/appointments/{appt['id']}/previsit", json={"allergies": "Penicillin", "medications": "None"})
    assert r.status_code == 200 and r.json()["review_status"] == "Pending doctor review"
    with Session(engine) as db:
        review = [r for r in db.scalars(select(Record).where(Record.kind == "review")).all() if r.payload.get("appointment_id") == appt["id"]]
        stored = db.get(Record, appt["id"]).payload["previsit"]
    assert review and review[0].payload["agent"] == "visit_prep" and review[0].payload["status"] == "Pending" and "Penicillin" in review[0].payload["content"]
    assert stored["allergies"] == "Penicillin"

def test_chat_lists_cancels_and_reschedules_own_appointments():
    browser, _ = signup_patient("features-d@test.local", "9000000304")
    history = []
    assert "no upcoming" in chat(browser, history, "when is my appointment?")["reply"]
    day = workday(16)
    appt = book(browser, day, "10:00", key="d1")
    ref = appt["id"][:8].upper()
    history = []
    out = chat(browser, history, "when is my appointment?")
    assert "Dr. Sana Ali" in out["reply"] and ref in out["reply"] and any(o["value"] == f"cancel appointment {ref}" for o in out["options"])
    out = chat(browser, [], "please cancel my appointment")
    assert out["action"]["type"] == "cancel" and out["action"]["appointment"]["ref"] == ref
    history = []
    out = chat(browser, history, "I want to reschedule my appointment")
    pick = next(o for o in out["options"] if o["value"].startswith(f"reschedule appointment {ref} to "))
    out = chat(browser, history, pick["value"])
    assert out["action"]["type"] == "reschedule" and out["action"]["starts_at"][:16].replace("T", " ") == pick["value"][-16:]
    r = browser.post(f"/patient/appointments/{appt['id']}/reschedule", json={"starts_at": out["action"]["starts_at"], "confirmed": True})
    assert r.status_code == 200, r.text
    hindi = chat(browser, [], "मेरा अपॉइंटमेंट कब है?", "Hindi")
    assert "आपके आने वाले अपॉइंटमेंट" in hindi["reply"]

def test_remembered_people_and_doctor_summary():
    browser, _ = signup_patient("features-e@test.local", "9000000305")
    book(browser, workday(17), "10:00", key="e1", attendee={"name": "Ravi Kumar", "age": 32, "gender": "Male", "phone": "9876543210", "relationship": "friend"})
    history = []
    out = chat(browser, history, "hi")
    person = next(o for o in out["options"] if "Ravi Kumar" in o["label"])
    out = chat(browser, history, person["value"])
    assert "problem" in out["reply"]  # name, age, phone and gender reused
    chat(browser, history, "ear pain"); chat(browser, history, "none")
    out = chat(browser, history, "2 days")
    slot = next(o for o in out["options"] if ":" in o["value"])
    p = chat(browser, history, slot["value"])["proposal"]
    assert p["attendee"]["phone"] == "9876543210" and "Ravi Kumar" in p["chat_summary"] and "Main problem: ear pain" in p["chat_summary"]
    assert browser.get("/patient/people").json()["people"][0]["name"] == "Ravi Kumar"

def test_earliest_slot_across_doctors():
    browser, _ = signup_patient("features-f@test.local", "9000000306")
    history = []
    chat(browser, history, "for me, I need the earliest appointment, sore throat")
    chat(browser, history, "none")
    out = chat(browser, history, "since today")
    doctors = {o["value"].split(" ", 2)[2] for o in out["options"] if o["value"][:4].isdigit()}
    assert "Dr. Sana Ali" in doctors and len(doctors) >= 2
    pick = next(o for o in out["options"] if o["value"][:4].isdigit())
    p = chat(browser, history, pick["value"])["proposal"]
    assert p["doctor"] == pick["value"].split(" ", 2)[2]

def test_gemini_can_propose_cancel(monkeypatch):
    browser, _ = signup_patient("features-g@test.local", "9000000307")
    appt = book(browser, workday(18), "10:00", key="g1")
    steps = [{"role": "model", "parts": [{"functionCall": {"name": "my_appointments", "args": {}}}]},
             {"role": "model", "parts": [{"functionCall": {"name": "propose_cancel", "args": {"appointment_ref": appt["id"][:8]}}}]},
             {"role": "model", "parts": [{"text": "Please confirm below."}]}]
    monkeypatch.setattr(providers, "chat_step", lambda *a, **k: steps.pop(0))
    out = browser.post("/patient/assistant", json={"messages": [{"role": "user", "text": "cancel it"}]}).json()
    assert out["provider"] == "gemini" and out["action"]["type"] == "cancel" and out["action"]["appointment"]["id"] == appt["id"]
    assert browser.get("/patient/workspace").json()["appointment"][0]["status"] == "Confirmed"

def test_reminder_sweep_queues_once():
    with Session(engine) as db:
        patient = Record(clinic="demo-clinic", kind="patient", payload={"name": "Reminder Test", "phone": "9000000399"})
        db.add(patient); db.flush()
        soon = (datetime.now(timezone.utc) + timedelta(hours=3)).isoformat().replace("+00:00", "Z")
        appt = Record(clinic="demo-clinic", kind="appointment", payload={"patient_id": patient.id, "doctor": "Dr. Sana Ali", "starts_at": soon, "status": "Confirmed", "preferred_language": "Tamil"})
        db.add(appt); db.commit(); appt_id = appt.id
    assert notify.send_due_reminders() >= 1
    assert notify.send_due_reminders() == 0
    with Session(engine) as db:
        notes = [r.payload for r in db.scalars(select(Record).where(Record.kind == "notification")).all() if r.payload.get("appointment_id") == appt_id]
    assert len(notes) == 1 and notes[0]["kind"] == "reminder" and "நினைவூட்டல்" in notes[0]["text"] and notes[0]["status"] == "not_configured"

def test_chat_draft_survives_and_is_private():
    browser, _ = signup_patient("features-h@test.local", "9000000308")
    other, _ = signup_patient("features-i@test.local", "9000000309")
    assert browser.get("/patient/assistant/draft").json()["messages"] == []
    draft = {"messages": [{"role": "user", "text": "for my friend"}, {"role": "assistant", "text": "What is the full name?", "options": []}],
             "proposal": None, "action": None, "mode": "chat"}
    assert browser.post("/patient/assistant/draft", json=draft).status_code == 200
    again = browser.post("/patient/assistant/draft", json={**draft, "messages": draft["messages"] + [{"role": "user", "text": "Ravi Kumar"}]})
    assert again.status_code == 200
    saved = browser.get("/patient/assistant/draft").json()
    assert [m["text"] for m in saved["messages"]] == ["for my friend", "What is the full name?", "Ravi Kumar"]
    assert other.get("/patient/assistant/draft").json()["messages"] == []
    assert client.get("/patient/assistant/draft").status_code == 401
    assert browser.post("/patient/assistant/draft", json={"messages": [{"role": "system", "text": "x"}]}).status_code == 422
    browser.post("/patient/assistant/draft/clear")
    assert browser.get("/patient/assistant/draft").json()["messages"] == []

def test_patient_can_update_details_before_visit():
    browser, _ = signup_patient("features-j@test.local", "9000000310")
    other, _ = signup_patient("features-k@test.local", "9000000311")
    appt = book(browser, workday(19), "10:00", key="j1")
    assert browser.post(f"/patient/appointments/{appt['id']}/update", json={}).status_code == 422
    assert other.post(f"/patient/appointments/{appt['id']}/update", json={"new_note": "x"}).status_code == 404
    r = browser.post(f"/patient/appointments/{appt['id']}/update", json={"symptoms": "Ear pain and fever", "new_note": "Pain got worse last night", "medications": "Paracetamol"})
    assert r.status_code == 200, r.text
    data = r.json()
    assert data["symptoms"] == "Ear pain and fever" and data["previsit"]["medications"] == "Paracetamol"
    assert "Pain got worse" in data["patient_updates"][-1]["text"] and "Symptoms changed" in data["patient_updates"][-1]["text"]
    browser.post(f"/patient/appointments/{appt['id']}/cancel", json={"confirmed": True})
    assert browser.post(f"/patient/appointments/{appt['id']}/update", json={"new_note": "late"}).status_code == 409
