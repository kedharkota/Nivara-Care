"""Doctor logins see only their own doctor's appointments and patients; the clinic owner sees everything."""
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session
from .test_api import signup_patient
from .test_receptionist_features import book, workday
from .app import app, password_hash
from .store import User, engine


def login(email, password):
    return {"Authorization": "Bearer " + TestClient(app).post("/auth/login", json={"email": email, "password": password}).json()["access_token"]}


def owner():
    with Session(engine) as db:
        if not db.query(User).filter_by(email="scope-owner@test.local").first():
            db.add(User(email="scope-owner@test.local", clinic="demo-clinic", role="owner", password_hash=password_hash("TestingOnlyPassword123")))
            db.commit()
    return login("scope-owner@test.local", "TestingOnlyPassword123")


def test_doctor_sees_only_own_work():
    c = TestClient(app)
    boss = owner()
    a_browser, a_pid = signup_patient("scope-a@test.local", "9000000911")
    b_browser, b_pid = signup_patient("scope-b@test.local", "9000000912")
    day = workday(30)
    mine = book(a_browser, day, "10:00", doctor="Dr. Sana Ali", key="scope-a")
    other = book(b_browser, day, "10:00", doctor="Dr. Rohan Patel", key="scope-b")

    # The owner must say which doctor a doctor login belongs to.
    assert c.post("/staff", headers=boss, json={"email": "sana@test.local", "password": "DoctorPass123", "role": "doctor"}).status_code == 422
    made = c.post("/staff", headers=boss, json={"email": "sana@test.local", "password": "DoctorPass123", "role": "doctor", "doctor": "Dr. Sana Ali"})
    assert made.status_code == 201 and made.json()["doctor"] == "Dr. Sana Ali"
    assert any(s["email"] == "sana@test.local" and s["doctor"] == "Dr. Sana Ali" for s in c.get("/staff", headers=boss).json()["staff"])
    sana = login("sana@test.local", "DoctorPass123")
    assert c.get("/me", headers=sana).json()["doctor"] == "Dr. Sana Ali"

    ws = c.get("/workspace", headers=sana).json()
    ids, pids = {a["id"] for a in ws["appointment"]}, {p["id"] for p in ws["patient"]}
    assert mine["id"] in ids and other["id"] not in ids and a_pid in pids and b_pid not in pids
    assert all(a["doctor"] == "Dr. Sana Ali" for a in ws["appointment"])
    assert ws["audit"] == [] and ws["me"]["doctor"] == "Dr. Sana Ali"
    everything = c.get("/workspace", headers=boss).json()
    assert {mine["id"], other["id"]} <= {a["id"] for a in everything["appointment"]}

    q = c.get(f"/copilot/queue?date={day}&doctor=Dr. Rohan Patel", headers=sana).json()
    seen = [x["appointment_id"] for x in q["appointments"]]
    assert mine["id"] in seen and other["id"] not in seen and all(x["doctor"] == "Dr. Sana Ali" for x in q["appointments"])
    assert c.get(f"/copilot/brief/{mine['id']}", headers=sana).status_code == 200
    assert c.get(f"/copilot/brief/{other['id']}", headers=sana).status_code == 404
    assert c.post(f"/copilot/notes/{other['id']}/dictation", headers=sana, json={"text": "x"}).status_code == 404
    assert c.get("/queue/live?doctor=Dr. Rohan Patel", headers=sana).status_code == 403
    assert c.get("/queue/live?doctor=Dr. Sana Ali", headers=sana).status_code == 200
    assert c.post(f"/queue/{other['id']}/action", headers=sana, json={"action": "arrived"}).status_code == 404
    assert c.patch(f"/appointments/{other['id']}", headers=sana, json={"status": "Checked in"}).status_code in (404, 422)

    # A doctor login that was never linked sees nothing until the owner links it.
    with Session(engine) as db:
        db.add(User(email="unlinked@test.local", clinic="demo-clinic", role="doctor", password_hash=password_hash("DoctorPass123")))
        db.commit()
        uid = db.query(User).filter_by(email="unlinked@test.local").first().id
    loose = login("unlinked@test.local", "DoctorPass123")
    assert c.get("/workspace", headers=loose).status_code == 403
    assert c.post(f"/staff/{uid}/doctor", headers=boss, json={"doctor": "Dr. Rohan Patel"}).status_code == 200
    rohan = {a["id"] for a in c.get("/workspace", headers=loose).json()["appointment"]}
    assert other["id"] in rohan and mine["id"] not in rohan
    assert c.post(f"/staff/{uid}/doctor", headers=sana, json={"doctor": "Dr. Sana Ali"}).status_code == 403


def test_owner_can_reset_a_doctor_password():
    c = TestClient(app)
    boss = owner()
    made = c.post("/staff", headers=boss, json={"email": "reset-doc@test.local", "password": "FirstPass123", "role": "doctor", "doctor": "Dr. Dev Thomas"}).json()
    assert TestClient(app).post("/auth/login", json={"email": "reset-doc@test.local", "password": "FirstPass123"}).status_code == 200
    assert c.post(f"/staff/{made['id']}/password", headers=boss, json={"password": "short"}).status_code == 422
    assert c.post(f"/staff/{made['id']}/password", headers=boss, json={"password": "SecondPass456"}).status_code == 200
    assert TestClient(app).post("/auth/login", json={"email": "reset-doc@test.local", "password": "FirstPass123"}).status_code == 401
    assert TestClient(app).post("/auth/login", json={"email": "reset-doc@test.local", "password": "SecondPass456", "portal": "doctor"}).status_code == 200


def test_owner_can_remove_a_login():
    c = TestClient(app)
    boss = owner()
    made = c.post("/staff", headers=boss, json={"email": "gone-doc@test.local", "password": "FirstPass123", "role": "doctor", "doctor": "Dr. Arjun Menon"}).json()
    doc = login("gone-doc@test.local", "FirstPass123")
    assert c.get("/me", headers=doc).status_code == 200
    assert c.post(f"/staff/{made['id']}/remove", headers=boss, json={}).status_code == 422          # must confirm
    assert c.post(f"/staff/{made['id']}/remove", headers=doc, json={"confirmed": True}).status_code == 403
    assert c.post(f"/staff/{made['id']}/remove", headers=boss, json={"confirmed": True}).status_code == 200
    assert c.get("/me", headers=doc).status_code == 401                                              # signed out at once
    assert TestClient(app).post("/auth/login", json={"email": "gone-doc@test.local", "password": "FirstPass123"}).status_code == 401
    assert not any(s["email"] == "gone-doc@test.local" for s in c.get("/staff", headers=boss).json()["staff"])
    me = c.get("/me", headers=boss).json()
    assert c.post(f"/staff/{me['id']}/remove", headers=boss, json={"confirmed": True}).status_code == 404   # the owner login can't be removed


def test_doctor_overview():
    c = TestClient(app)
    boss = owner()
    everyone = c.get("/doctors/overview", headers=boss).json()["doctors"]
    assert len(everyone) >= 8 and all(d["specialty"] and d["stats"] is not None for d in everyone)
    assert all(d["hours"]["slot_minutes"] == 30 for d in everyone)
    c.post("/staff", headers=boss, json={"email": "overview-doc@test.local", "password": "DoctorPass123", "role": "doctor", "doctor": "Dr. Meera Nair"})
    doc = login("overview-doc@test.local", "DoctorPass123")
    seen = c.get("/doctors/overview", headers=doc).json()["doctors"]
    assert [d["name"] for d in seen if d["stats"] is not None] == ["Dr. Meera Nair"]
    assert all(d["logins"] is None for d in seen) and next(d for d in seen if d["name"] == "Dr. Meera Nair")["is_me"]
    assert "overview-doc@test.local" in next(d for d in c.get("/doctors/overview", headers=boss).json()["doctors"] if d["name"] == "Dr. Meera Nair")["logins"]
