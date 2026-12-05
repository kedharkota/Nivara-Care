"""Doctor writes to a patient directly; the patient sees it and can reply; other doctors can't write to patients who aren't theirs."""
from fastapi.testclient import TestClient
from .app import app
from .test_api import signup_patient
from .test_receptionist_features import book, workday
from .test_doctor_scope import owner, login


def test_doctor_patient_messages():
    c = TestClient(app)
    boss = owner()
    browser, pid = signup_patient("msg-a@test.local", "9000000931")
    book(browser, workday(31), "11:00", doctor="Dr. Sana Ali", key="msg-a")
    c.post("/staff", headers=boss, json={"email": "msg-sana@test.local", "password": "DoctorPass123", "role": "doctor", "doctor": "Dr. Sana Ali"})
    c.post("/staff", headers=boss, json={"email": "msg-rohan@test.local", "password": "DoctorPass123", "role": "doctor", "doctor": "Dr. Rohan Patel"})
    sana, rohan = login("msg-sana@test.local", "DoctorPass123"), login("msg-rohan@test.local", "DoctorPass123")

    assert c.post(f"/patients/{pid}/message", headers=rohan, json={"text": "hi"}).status_code == 404
    first = c.post(f"/patients/{pid}/message", headers=sana, json={"text": "Please bring your old reports tomorrow."})
    assert first.status_code == 200 and first.json()["type"] == "doctor_message" and first.json()["doctor"] == "Dr. Sana Ali"
    tid = first.json()["id"]
    again = c.post(f"/patients/{pid}/message", headers=sana, json={"text": "Also fasting from 10 pm."}).json()
    assert again["id"] == tid and len(again["messages"]) == 2      # same conversation

    mine = browser.get("/patient/followups").json()["checkins"]
    thread = next(x for x in mine if x["id"] == tid)
    assert thread["status"] == "Open" and thread["messages"][-1]["text"] == "Also fasting from 10 pm."
    r = browser.post(f"/patient/followups/{tid}/reply", json={"text": "Okay doctor, will do", "language": "English"}).json()["checkin"]
    assert r["status"] == "Answered" and r["unread_reply"] and r["messages"][-1]["role"] == "assistant"

    inbox = c.get("/followups", headers=sana).json()
    assert any(x["id"] == tid and x["unread_reply"] for x in inbox["answers"])
    assert not any(x["id"] == tid for x in c.get("/followups", headers=rohan).json()["answers"])
    reply = c.post(f"/patients/{pid}/message", headers=sana, json={"text": "Good.", "thread_id": tid}).json()
    assert reply["status"] == "Open" and not reply["unread_reply"] and reply["nudge_seq"] == 2
    assert c.post(f"/followups/{tid}/close", headers=sana).json()["status"] == "Closed"
