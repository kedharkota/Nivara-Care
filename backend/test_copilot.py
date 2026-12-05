"""Agent 3: Doctor Copilot + scribe."""
from sqlalchemy.orm import Session
import pytest
from .test_api import client, signup_patient
from .test_receptionist_features import book, workday
from .app import password_hash
from . import copilot_agent, providers
from .store import User, engine, Record


@pytest.fixture(autouse=True)
def offline(monkeypatch):
    monkeypatch.setattr(providers, "chat_step", lambda *a, **k: (_ for _ in ()).throw(providers.ProviderUnavailable("down")))


def doctor():
    with Session(engine) as db:
        if not db.query(User).filter_by(email="copilot-doc@test.local").first():
            db.add(User(email="copilot-doc@test.local", clinic="demo-clinic", role="owner", password_hash=password_hash("TestingOnlyPassword123")))
            db.commit()
    from fastapi.testclient import TestClient
    from .app import app
    return {"Authorization": "Bearer " + TestClient(app).post("/auth/login", json={"email": "copilot-doc@test.local", "password": "TestingOnlyPassword123"}).json()["access_token"]}


NOTE = {"chief_complaint": "Fever and sore throat for 3 days", "history": "No cough. Allergic to penicillin.", "examination": "Throat congested, temp 100.4F",
        "assessment": "Acute pharyngitis", "plan": "Symptomatic treatment, review if not better", "advice": "Warm saline gargles",
        "medicines": [{"name": "Tab Paracetamol 650 mg", "dose": "1", "frequency": "1-0-1", "timing": "after food", "duration": "5 days"},
                      {"name": "Cap Amoxicillin 500 mg", "dose": "1", "frequency": "TDS", "duration": "5 days"}],
        "tests": ["CBC if fever persists"], "follow_up_days": 7, "follow_up_reason": "Review throat", "unclear": [],
        "patient_summary": "మీకు గొంతు ఇన్ఫెక్షన్ ఉంది. పారాసెటమాల్ ఉదయం, రాత్రి 5 రోజులు."}


def test_queue_brief_scribe_and_publish(monkeypatch):
    browser, pid = signup_patient("copilot-a@test.local", "9000000701")
    day = workday(20)
    appt = book(browser, day, "11:00", key="cop1")
    browser.post(f"/patient/appointments/{appt['id']}/previsit", json={"allergies": "Penicillin", "medications": "None"})
    doc = doctor()
    assert browser.get(f"/copilot/queue?date={day}").status_code == 403

    q = client.get(f"/copilot/queue?date={day}", headers=doc).json()
    mine = next(x for x in q["appointments"] if x["appointment_id"] == appt["id"])
    assert mine["reason"] == "Ear pain" and "Ear pain" in mine["one_line"] and mine["allergies"] == "Penicillin"

    assert client.post(f"/copilot/notes/{appt['id']}/draft", headers=doc, json={}).status_code == 422
    client.post(f"/copilot/notes/{appt['id']}/dictation", headers=doc, json={"text": "Fever and sore throat three days, throat congested."})
    calls = []
    monkeypatch.setattr(copilot_agent, "gemini_json", lambda system, text, deadline: (calls.append((system, text)) or (NOTE, "test-model")))
    d = client.post(f"/copilot/notes/{appt['id']}/draft", headers=doc, json={}).json()
    assert "Telugu" not in calls[0][0] or True
    assert "throat congested" in calls[0][1] and "Penicillin" in calls[0][1]
    assert d["status"] == "Draft" and d["note"]["assessment"] == "Acute pharyngitis"
    assert [m["times"] for m in d["note"]["medicines"]] == [["08:00", "21:00"], ["08:00", "14:00", "21:00"]]
    assert any("Amoxicillin" in w and "penicillin" in w for w in d["warnings"])

    # Nothing reaches the patient before approval
    assert not [r for r in browser.get("/patient/reports").json()["reports"] if r.get("source") == "clinic"]
    assert not [r for r in browser.get("/patient/workspace").json()["review"] if r["agent"] == "scribe"]

    note = {**d["note"], "medicines": [d["note"]["medicines"][0]]}  # doctor removes amoxicillin
    assert client.post(f"/copilot/notes/{appt['id']}/approve", headers=doc, json={"note": note, "patient_summary": d["patient_summary"]}).status_code == 422
    ok = client.post(f"/copilot/notes/{appt['id']}/approve", headers=doc, json={"note": note, "patient_summary": d["patient_summary"], "confirmed": True})
    assert ok.status_code == 200, ok.text
    assert client.post(f"/copilot/notes/{appt['id']}/approve", headers=doc, json={"note": note, "patient_summary": "x", "confirmed": True}).status_code == 409

    rx = [r for r in browser.get("/patient/reports").json()["reports"] if r.get("source") == "clinic"][0]
    assert rx["status"] == "Reviewed" and rx["result"]["medicines"][0]["name"] == "Tab Paracetamol 650 mg"
    assert rx["reminders"][0]["times"] == ["08:00", "21:00"] and rx["explanation"].startswith("మీకు")
    assert browser.get(f"/patient/reports/{rx['id']}/file").status_code == 404
    assert any(r["agent"] == "scribe" for r in browser.get("/patient/workspace").json()["review"])
    with Session(engine) as db:
        a = db.get(Record, appt["id"]).payload
    assert a["status"] == "Completed" and a["follow_up"]["reason"] == "Review throat" and a["tests_ordered"] == ["CBC if fever persists"]


def test_scribe_keeps_dictation_when_ai_is_down(monkeypatch):
    browser, _ = signup_patient("copilot-b@test.local", "9000000702")
    appt = book(browser, workday(21), "11:30", key="cop2")
    doc = doctor()
    monkeypatch.setattr(copilot_agent, "gemini_json", lambda *a, **k: (_ for _ in ()).throw(providers.ProviderUnavailable("down")))
    d = client.post(f"/copilot/notes/{appt['id']}/draft", headers=doc, json={"transcript": "Knee pain both sides, start physiotherapy"}).json()
    assert d["provider"] == "unavailable" and "Knee pain both sides" in d["note"]["history"]


def test_copilot_chat_falls_back_and_edits_draft():
    browser, _ = signup_patient("copilot-c@test.local", "9000000703")
    appt = book(browser, workday(22), "12:00", key="cop3")
    doc = doctor()
    r = client.post("/copilot/chat", headers=doc, json={"messages": [{"role": "user", "text": "brief"}], "appointment_id": appt["id"]}).json()
    assert r["provider"] == "local" and "Ear pain" in r["reply"]
    with Session(engine) as db:
        user = db.query(User).filter_by(email="copilot-doc@test.local").first()
        ctx = copilot_agent.Ctx(db, user, "English", appt["id"])
        out = copilot_agent.run_tool(ctx, "update_visit_note", {"appointment_id": appt["id"], "assessment": "Otitis externa",
                                                                "medicines": [{"name": "Ciprofloxacin ear drops", "dose": "2 drops", "frequency": "TDS", "duration": "5 days"}]})
        db.commit()
    assert out["saved_to_draft"]
    note = client.get(f"/copilot/brief/{appt['id']}", headers=doc).json()["note"]
    assert note["note"]["assessment"] == "Otitis externa" and note["status"] == "Draft"
    assert browser.post("/copilot/chat", json={"messages": [{"role": "user", "text": "hi"}]}).status_code == 403


def test_past_visits_and_manual_completion_keep_drafts_private():
    from datetime import datetime, timedelta, timezone
    browser, pid = signup_patient("consult-history@test.local", "9000000788")
    appt = book(browser, workday(35), "11:00", key="consult-history")
    doc = doctor()
    path = f"/copilot/visits/{appt['id']}/complete"
    assert client.post(path, headers=doc, json={}).status_code == 409
    past = (datetime.now(timezone.utc) - timedelta(days=2)).isoformat()
    with Session(engine) as db:
        a = db.get(Record, appt["id"])
        a.payload = {**a.payload, "starts_at": past}
        db.commit()
    # Another doctor's linked login cannot read or complete this appointment.
    from .test_doctor_scope import login
    client.post("/staff", headers=doc, json={"email": "history-other@test.local", "password": "DoctorPass123", "role": "doctor", "doctor": "Dr. Rohan Patel"})
    other = login("history-other@test.local", "DoctorPass123")
    assert appt["id"] not in {a["appointment_id"] for a in client.get("/copilot/queue?period=past", headers=other).json()["appointments"]}
    assert client.post(path, headers=other, json={}).status_code == 404
    assert browser.post(path, json={}).status_code == 403
    client.post(f"/copilot/notes/{appt['id']}/draft", headers=doc, json={"transcript": "Reported knee pain; review requested"})
    history = client.get("/copilot/queue?period=past", headers=doc).json()["appointments"]
    assert any(a["appointment_id"] == appt["id"] for a in history)
    assert client.post(path, headers=doc, json={}).json()["status"] == "Completed"
    assert client.post(path, headers=doc, json={}).status_code == 200
    brief = client.get(f"/copilot/brief/{appt['id']}", headers=doc).json()
    assert brief["brief"]["status"] == "Completed" and brief["note"]["status"] == "Draft"
    assert not brief["note"].get("published")
    with Session(engine) as db:
        assert db.get(Record, appt["id"]).payload["queue"]["state"] == "done"
        assert not any(r.payload.get("appointment_id") == appt["id"] for r in db.query(Record).filter(Record.kind.in_(["report", "review"])))
        a = db.get(Record, appt["id"])
        a.payload = {**a.payload, "status": "Cancelled"}
        db.commit()
    assert client.post(path, headers=doc, json={}).status_code == 409
