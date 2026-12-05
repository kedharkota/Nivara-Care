"""Agent 4: Follow-up + Smart queue."""
from datetime import datetime, timedelta, timezone
from sqlalchemy.orm import Session
import pytest
from .test_api import client, signup_patient
from .test_receptionist_features import book, workday
from .test_copilot import doctor, NOTE
from . import followup_agent, copilot_agent, providers
from .store import Record, engine


@pytest.fixture(autouse=True)
def offline(monkeypatch):
    monkeypatch.setattr(providers, "chat_step", lambda *a, **k: (_ for _ in ()).throw(providers.ProviderUnavailable("down")))
    monkeypatch.setattr(copilot_agent, "gemini_json", lambda *a, **k: (_ for _ in ()).throw(providers.ProviderUnavailable("down")))


def approve_visit(browser, key, slot="10:00", offset=25):
    appt = book(browser, workday(offset), slot, key=key)
    doc = doctor()
    ok = client.post(f"/copilot/notes/{appt['id']}/approve", headers=doc, json={"note": NOTE, "patient_summary": "Take paracetamol after food.", "confirmed": True})
    assert ok.status_code == 200, ok.text
    return appt, doc


def test_checkins_planned_opened_answered_and_alerted(monkeypatch):
    browser, pid = signup_patient("follow-a@test.local", "9000000801")
    appt, doc = approve_visit(browser, "fu1")
    assert browser.get("/patient/followups").json()["checkins"] == []  # nothing due yet
    with Session(engine) as db:
        kinds = sorted(c.payload["type"] for c in db.query(Record).filter_by(kind="checkin").all() if c.payload.get("appointment_id") == appt["id"])
    assert kinds == ["followup_due", "post_visit", "tests_due"]

    later = datetime.now(timezone.utc) + timedelta(days=4)
    monkeypatch.setattr(followup_agent, "now_utc", lambda: later)
    open_ = browser.get("/patient/followups").json()["checkins"]
    post = next(c for c in open_ if c["type"] == "post_visit")
    assert post["status"] == "Open" and [o["value"] for o in post["messages"][0]["options"]] == ["better", "same", "worse"]

    r = browser.post(f"/patient/followups/{post['id']}/reply", json={"text": "fever zyada ho gaya, bahut kharab lag raha hai", "language": "Hindi"}).json()
    assert r["checkin"]["rating"] == "worse" and r["checkin"]["alert"] is True
    assert "डॉक्टर" in r["checkin"]["messages"][-1]["text"]
    staff = client.get("/followups", headers=doc).json()
    alert = next(a for a in staff["alerts"] if a["id"] == post["id"])
    assert alert["patient"] == "Portal Test Patient"
    assert any(d["appointment_id"] == appt["id"] and d["reason"] == "Review throat" for d in staff["follow_ups_due"])
    client.post(f"/followups/{post['id']}/ack", headers=doc, json={"message": "Please come tomorrow morning."})
    assert not any(a["id"] == post["id"] for a in client.get("/followups", headers=doc).json()["alerts"])
    mine = next(c for c in browser.get("/patient/followups").json()["checkins"] if c["id"] == post["id"])
    assert mine["messages"][-1] == {"role": "doctor", "text": "Please come tomorrow morning."}

    due = next(c for c in browser.get("/patient/followups").json()["checkins"] if c["type"] == "tests_due")
    other, _ = signup_patient("follow-b@test.local", "9000000802")
    assert other.post(f"/patient/followups/{due['id']}/reply", json={"text": "done"}).status_code == 404


def test_emergency_and_better_replies(monkeypatch):
    browser, _ = signup_patient("follow-c@test.local", "9000000803")
    approve_visit(browser, "fu2", "10:30", 26)
    monkeypatch.setattr(followup_agent, "now_utc", lambda: datetime.now(timezone.utc) + timedelta(days=4))
    post = next(c for c in browser.get("/patient/followups").json()["checkins"] if c["type"] == "post_visit")
    r = browser.post(f"/patient/followups/{post['id']}/reply", json={"text": "better", "language": "English"}).json()["checkin"]
    assert r["rating"] == "better" and r["alert"] is False and r["status"] == "Answered"
    r = browser.post(f"/patient/followups/{post['id']}/reply", json={"text": "now I have chest pain and can't breathe"}).json()["checkin"]
    assert r["alert"] is True and "108" in r["messages"][-1]["text"]


def test_smart_queue_eta_no_show_and_earlier_slot():
    doc = doctor()
    patients = [signup_patient(f"queue-{i}@test.local", f"900000090{i}") for i in range(3)]
    now = datetime.now(timezone.utc).replace(second=0, microsecond=0)
    ist_hour = (now + timedelta(hours=5, minutes=30)).hour
    ist_now = now + timedelta(hours=5, minutes=30)
    to_midnight = (24 * 60) - (ist_now.hour * 60 + ist_now.minute)
    # all three on the same IST day, whatever time the tests run
    offsets = [5, 25, 45] if ist_hour < 1 else [-40, -15, -5] if to_midnight <= 10 else [-30, -10, 5]
    ids = []
    with Session(engine) as db:
        for i, (_, pid) in enumerate(patients):
            starts = (now + timedelta(minutes=offsets[i])).isoformat().replace("+00:00", "Z")
            a = Record(clinic="demo-clinic", kind="appointment", active_slot=f"Dr. Kavya Shah:{starts}", payload={
                "patient_id": pid, "doctor": "Dr. Kavya Shah", "starts_at": starts, "status": "Confirmed", "reason": f"Visit {i}", "preferred_language": "English"})
            db.add(a)
            db.flush()
            ids.append(a.id)
        db.commit()
    first, second, third = patients
    status = first[0].get("/patient/followups").json()["queue"][0]
    assert status["state"] == "booked" and status["can_arrive"] is True
    assert first[0].post(f"/patient/appointments/{ids[0]}/arrive").status_code == 200
    live = client.get("/queue/live?doctor=Dr. Kavya Shah", headers=doc).json()
    assert [r["appointment_id"] for r in live["queue"]] == ids and live["queue"][0]["state"] == "waiting"
    client.post(f"/queue/{ids[0]}/action", headers=doc, json={"action": "start"})
    me = third[0].get("/patient/followups").json()["queue"][0]
    assert me["position"] == 3 and me["ahead"] == 2

    r = client.post(f"/queue/{ids[1]}/action", headers=doc, json={"action": "no_show"}).json()
    assert r["offered"] == 1
    offer = next(c for c in third[0].get("/patient/followups").json()["checkins"] if c["type"] == "earlier_slot")
    moved = third[0].post(f"/patient/followups/{offer['id']}/reply", json={"text": "yes"}).json()["checkin"]
    assert moved["status"] == "Closed"
    with Session(engine) as db:
        a3, a2 = db.get(Record, ids[2]), db.get(Record, ids[1])
        assert a3.payload["starts_at"] == a2.payload["starts_at"] and a3.active_slot == f"Dr. Kavya Shah:{a2.payload['starts_at']}" and a2.payload["status"] == "No-show"
    assert second[0].get("/patient/followups").status_code == 200
    assert client.get("/queue/live?doctor=Nobody", headers=doc).status_code == 422


def test_checkins_reach_patients_by_email_and_doctor_alerts(monkeypatch):
    from . import email_notifications as mail
    sent = []
    monkeypatch.setattr(mail, "enabled", lambda: True)
    monkeypatch.setattr(mail, "submit", lambda to, subject, body, mid, *a, **k: sent.append((to, subject, body)) or {"status": "accepted"})
    browser, _ = signup_patient("follow-mail@test.local", "9000000851")
    approve_visit(browser, "fu-mail", "11:00", 27)
    assert followup_agent.process_messages() == 0 or not [s for s in sent if s[0] == "follow-mail@test.local"]   # nothing due yet
    monkeypatch.setattr(followup_agent, "now_utc", lambda: datetime.now(timezone.utc) + timedelta(days=4))
    followup_agent.process_messages()
    mine = [s for s in sent if s[0] == "follow-mail@test.local"]
    assert mine and all("throat" not in b.lower() and "paracetamol" not in b.lower() for _, _, b in mine)   # no clinical details
    assert "/patient" in mine[0][2]
    n = len(mine)
    followup_agent.process_messages()
    assert len([s for s in sent if s[0] == "follow-mail@test.local"]) == n   # never sent twice
    post = next(c for c in browser.get("/patient/followups").json()["checkins"] if c["type"] == "post_visit")
    browser.post(f"/patient/followups/{post['id']}/reply", json={"text": "worse", "language": "English"})
    followup_agent.process_messages()
    assert any(s[0] == "copilot-doc@test.local" and "attention" in s[1] for s in sent)


def test_patient_queue_card_says_who_and_arrival():
    from fastapi.testclient import TestClient
    from datetime import datetime, timedelta, timezone
    from .app import app
    from .test_api import signup_patient
    browser, pid = signup_patient("queue-who@test.local", "9000000977")
    now = datetime.now(timezone(timedelta(hours=5, minutes=30)))
    slot = None
    for h in range(9, 17):
        for m in (0, 30):
            t = now.replace(hour=h, minute=m, second=0, microsecond=0)
            if now.weekday() != 6 and t > now:
                slot = t; break
        if slot: break
    if not slot:
        return  # after clinic hours / Sunday: nothing to book today
    r = browser.post("/patient/appointments", headers={"Idempotency-Key": "queue-who-1"}, json={"doctor": "Dr. Kavya Shah", "starts_at": slot.isoformat(), "reason": "Check", "purpose": "General consultation", "confirmed": True,
        "attendee": {"name": "Little One", "age": 6, "gender": "Female", "phone": "9000000978", "relationship": "Daughter", "permission": True}})
    assert r.status_code == 201, r.text
    q = browser.get("/patient/followups").json()["queue"]
    card = next(x for x in q if x["appointment_id"] == r.json()["id"])
    assert card["who"] == "Little One" and card["for_self"] is False and card["arrived_at"] is None
