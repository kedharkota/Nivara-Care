"""Agent 2: report & prescription explainer."""
import time
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session
import pytest
from .test_api import client, signup_patient
from .app import app, password_hash
from . import report_agent, providers
from .store import User, engine

PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 200

LAB = {"document_type": "lab_report", "readability": "good", "title": "Complete Blood Count", "document_date": "12/10/2026", "issued_by": "City Lab",
       "patient_name": "Portal Test Patient",
       "tests": [{"name": "Haemoglobin", "value": "10.2", "unit": "g/dL", "reference_range": "13.0 - 17.0", "printed_flag": ""},
                 {"name": "WBC", "value": "7,800", "unit": "/cumm", "reference_range": "4000-11000", "printed_flag": ""},
                 {"name": "Fasting glucose", "value": "128", "unit": "mg/dL", "reference_range": "< 100", "printed_flag": "H"}],
       "medicines": [], "unclear": [],
       "explanation": {"summary": "Most values are within range; two are outside.", "items": [{"name": "Haemoglobin", "text": "Below the printed range; discuss with your doctor."}],
                       "questions_for_doctor": ["Do I need a repeat test?"]}}
RX = {"document_type": "prescription", "readability": "partial", "title": "Prescription", "tests": [],
      "medicines": [{"name": "Tab Paracetamol 650", "strength": "650 mg", "form": "tablet", "dose": "1", "frequency": "1-0-1", "timing": "after food", "duration": "5 days", "instructions": "", "confidence": "high"},
                    {"name": "Cetirizine", "strength": "10 mg", "form": "tablet", "dose": "1", "frequency": "HS", "timing": "", "duration": "1 week", "instructions": "", "confidence": "low"},
                    {"name": "ORS", "frequency": "SOS", "duration": "", "confidence": "high"}],
       "unclear": ["Third line partly unreadable"], "explanation": {"summary": "Two tablets and ORS when needed.", "items": [], "questions_for_doctor": []}}


def doctor_client():
    with Session(engine) as db:
        if not db.query(User).filter_by(email="reports-doctor@test.local").first():
            db.add(User(email="reports-doctor@test.local", clinic="demo-clinic", role="owner", password_hash=password_hash("TestingOnlyPassword123")))
            db.commit()
    token = TestClient(app).post("/auth/login", json={"email": "reports-doctor@test.local", "password": "TestingOnlyPassword123"}).json()["access_token"]
    return {"Authorization": "Bearer " + token}


def approve_medicines(browser, rid):
    report = next(r for r in browser.get("/patient/reports").json()["reports"] if r["id"] == rid)
    response = client.post(f"/reviews/{report['review_id']}/decision", headers=doctor_client(), json={"content":"Medicine details checked against the original prescription.","approved":True,"medicines":report["result"]["medicines"]})
    assert response.status_code == 200, response.text


def upload(browser, data=None, mime="image/png"):
    return browser.post("/patient/reports", data={"language": "Telugu", "consent": "true"}, files={"file": ("report.png", data or PNG, mime)})


def test_flags_and_schedules_are_deterministic():
    assert report_agent.flag_for("10.2", "13.0 - 17.0") == "low"
    assert report_agent.flag_for("18", "13–17") == "high"
    assert report_agent.flag_for("7,800", "4000-11000") == "normal"
    assert report_agent.flag_for("128", "< 100") == "high"
    assert report_agent.flag_for("35", "> 40") == "low"
    assert report_agent.flag_for("Positive", "Negative") == "unknown"
    assert report_agent.flag_for("90", "", "H") == "high"
    assert report_agent.schedule_for("1-0-1") == ["08:00", "21:00"]
    assert report_agent.schedule_for("1-1-1") == ["08:00", "14:00", "21:00"]
    assert report_agent.schedule_for("0-0-1") == ["21:00"]
    assert report_agent.schedule_for("BD") == ["08:00", "21:00"]
    assert report_agent.schedule_for("TDS") == ["08:00", "14:00", "21:00"]
    assert report_agent.schedule_for("OD") == ["08:00"]
    assert report_agent.schedule_for("once daily at night") == ["21:00"]
    assert report_agent.schedule_for("HS") == ["21:00"]
    assert report_agent.schedule_for("SOS") == []
    assert report_agent.days_for("5 days") == 5 and report_agent.days_for("1 week") == 7 and report_agent.days_for("x 10 d") == 10


def test_lab_report_hidden_until_doctor_approves(monkeypatch):
    monkeypatch.setattr(report_agent, "read_document", lambda *a, **k: (LAB, "test-model"))
    browser, pid = signup_patient("reports-a@test.local", "9000000501")
    assert browser.post("/patient/reports", data={"language": "Telugu", "consent": "false"}, files={"file": ("r.png", PNG, "image/png")}).status_code == 422
    assert browser.post("/patient/reports", data={"language": "Telugu", "consent": "true"}, files={"file": ("r.txt", b"hello", "text/plain")}).status_code == 415
    r = upload(browser)
    assert r.status_code == 201, r.text
    rid = r.json()["id"]
    mine = browser.get("/patient/reports").json()["reports"][0]
    assert mine["id"] == rid and mine["status"] == "Waiting for doctor"
    tests = mine["result"]["tests"]
    assert [t["name"] for t in tests] == ["Haemoglobin", "WBC", "Fasting glucose"]
    assert all("flag" not in t for t in tests) and "explanation" not in mine["result"] and "explanation" not in mine and "draft" not in mine
    assert "file" not in mine and browser.get(f"/patient/reports/{rid}/file").status_code == 200

    doc = doctor_client()
    ws = client.get("/workspace", headers=doc).json()
    staff_view = next(x for x in ws["report"] if x["id"] == rid)
    assert [t["flag"] for t in staff_view["result"]["tests"]] == ["low", "normal", "high"] and staff_view["result"]["out_of_range"] == 2
    review = next(x for x in ws["review"] if x.get("report_id") == rid)
    assert review["agent"] == "report_explainer" and review["status"] == "Pending" and "Haemoglobin" in review["content"]
    assert client.get(f"/reports/{rid}/file", headers=doc).status_code == 200

    other, _ = signup_patient("reports-b@test.local", "9000000502")
    assert other.get(f"/patient/reports/{rid}/file").status_code == 404
    assert other.get("/patient/reports").json()["reports"] == []

    ok = client.post(f"/reviews/{review['id']}/decision", headers=doc, json={"content": "Haemoglobin is a little low. We will talk at your visit.", "approved": True})
    assert ok.status_code == 200, ok.text
    mine = browser.get("/patient/reports").json()["reports"][0]
    assert mine["status"] == "Reviewed" and mine["explanation"].startswith("Haemoglobin is a little low")
    assert [t["flag"] for t in mine["result"]["tests"]] == ["low", "normal", "high"]


def test_prescription_reminders_and_doses(monkeypatch):
    monkeypatch.setattr(report_agent, "read_document", lambda *a, **k: (RX, "test-model"))
    browser, _ = signup_patient("reports-c@test.local", "9000000503")
    rid = upload(browser).json()["id"]
    mine = browser.get("/patient/reports").json()["reports"][0]
    meds = mine["result"]["medicines"]
    assert [m["times"] for m in meds] == [["08:00", "21:00"], ["21:00"], []]
    assert meds[0]["days"] == 5 and meds[1]["days"] == 7 and meds[1]["confidence"] == "low"
    assert browser.post(f"/patient/reports/{rid}/reminders", json={"checked": True, "reminders": []}).status_code == 409
    approve_medicines(browser, rid)
    assert browser.post(f"/patient/reports/{rid}/reminders", json={"checked": True, "reminders": [{"name": "Made up", "times": ["08:00"]}]}).status_code == 422
    assert browser.post(f"/patient/reports/{rid}/reminders", json={"checked": False, "reminders": []}).status_code == 422
    r = browser.post(f"/patient/reports/{rid}/reminders", json={"checked": True, "reminders": [{"name": "Tab Paracetamol 650", "times": ["08:00", "21:00"], "days": 5}]})
    assert r.status_code == 200 and r.json()["reminders"][0]["times"] == ["08:00", "21:00"]
    d = browser.post(f"/patient/reports/{rid}/taken", json={"name": "Tab Paracetamol 650", "time": "08:00"})
    assert d.status_code == 200 and d.json()["taken"] == ["Tab Paracetamol 650|08:00"]
    d = browser.post(f"/patient/reports/{rid}/taken", json={"name": "Tab Paracetamol 650", "time": "08:00", "taken": False})
    assert d.json()["taken"] == []


def test_unreadable_or_offline_hands_off_to_doctor(monkeypatch):
    monkeypatch.setattr(report_agent, "read_document", lambda *a, **k: (_ for _ in ()).throw(providers.ProviderUnavailable("down")))
    browser, _ = signup_patient("reports-d@test.local", "9000000504")
    rid = upload(browser).json()["id"]
    mine = browser.get("/patient/reports").json()["reports"][0]
    assert mine["status"] == "Not readable"
    doc = doctor_client()
    review = next(x for x in client.get("/workspace", headers=doc).json()["review"] if x.get("report_id") == rid)
    assert review["handoff"] is True and review["status"] == "Pending"
    r = client.post(f"/reviews/{review['id']}/decision", headers=doc, json={"content": "Please bring the original report to your visit.", "approved": False})
    assert r.status_code == 200
    assert browser.get("/patient/reports").json()["reports"][0]["status"] == "Discuss at visit"
