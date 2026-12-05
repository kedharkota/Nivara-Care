"""Agent 2 interactive: reports & medicines chat, reminders, doctor questions, adherence view."""
from datetime import datetime
from zoneinfo import ZoneInfo
import pytest
from .test_api import client, signup_patient
from .test_reports import RX, LAB, upload, doctor_client, approve_medicines
from . import report_agent, providers, care_agent

IST = ZoneInfo("Asia/Kolkata")


@pytest.fixture(autouse=True)
def offline(monkeypatch):
    care_agent._paused_until = 0.0
    monkeypatch.setattr(providers, "chat_step", lambda *a, **k: (_ for _ in ()).throw(providers.ProviderUnavailable("down")))
    yield
    care_agent._paused_until = 0.0


def say(browser, history, text, language="English"):
    history.append({"role": "user", "text": text})
    r = browser.post("/patient/care-assistant", json={"messages": history, "language": language})
    assert r.status_code == 200, r.text
    history.append({"role": "assistant", "text": r.json()["reply"]})
    return r.json()


def setup_rx(monkeypatch, email, phone):
    monkeypatch.setattr(report_agent, "read_document", lambda *a, **k: (RX, "test-model"))
    browser, pid = signup_patient(email, phone)
    rid = upload(browser).json()["id"]
    approve_medicines(browser, rid)
    # 00:00 is always already due today, so tests do not depend on the clock.
    r = browser.post(f"/patient/reports/{rid}/reminders", json={"checked": True, "reminders": [{"name": "Tab Paracetamol 650", "times": ["00:00", "23:59"], "days": 5}]})
    assert r.status_code == 200
    return browser, pid, rid


def test_adherence_counts_taken_missed_upcoming():
    reports = [{"id": "r1", "reminders": [{"name": "A", "times": ["08:00", "21:00"], "start": "2026-10-10", "days": 30}],
                "taken": {"2026-10-17": ["A|08:00", "A|21:00"], "2026-10-18": ["A|08:00"]}}]
    now = datetime(2026, 10, 18, 12, 0, tzinfo=IST)
    a = care_agent.adherence(reports, 3, now)
    med = a["medicines"][0]
    assert [d["date"] for d in med["days"]] == ["2026-10-16", "2026-10-17", "2026-10-18"]
    assert [x["status"] for x in med["days"][0]["doses"]] == ["missed", "missed"]
    assert [x["status"] for x in med["days"][2]["doses"]] == ["taken", "upcoming"]
    assert a["due"] == 5 and a["taken"] == 3 and a["percent"] == 60
    assert med["missed_recent"] == ["2026-10-16 08:00", "2026-10-16 21:00"]


def test_local_chat_schedule_and_mark_taken(monkeypatch):
    browser, _, rid = setup_rx(monkeypatch, "care-a@test.local", "9000000601")
    h = []
    r = say(browser, h, "what are my medicines today")
    assert "Paracetamol" in r["reply"] and r["provider"] == "local"
    r = say(browser, h, "I took my paracetamol")
    assert r["changed"] is True and "Paracetamol" in r["reply"]
    rep = browser.get("/patient/reports").json()["reports"][0]
    today = datetime.now(IST).date().isoformat()
    assert "Tab Paracetamol 650|00:00" in rep["taken"][today]
    # "when do I take" must not log a dose
    r = say(browser, h, "when do I take paracetamol")
    assert r["changed"] is False


def test_ask_doctor_flow_and_adherence_view(monkeypatch):
    browser, pid, rid = setup_rx(monkeypatch, "care-b@test.local", "9000000602")
    h = []
    r = say(browser, h, "I have itching after the tablet, ask doctor")
    assert r["proposal"]["type"] == "ask_doctor" and r["proposal"]["category"] == "side_effect"
    assert browser.post("/patient/care/questions", json={"text": "Itching after tablet", "category": "side_effect"}).status_code == 422  # must confirm
    q = browser.post("/patient/care/questions", json={"text": "Itching after tablet", "category": "side_effect", "confirmed": True, "report_id": rid})
    assert q.status_code == 201
    doc = doctor_client()
    view = client.get("/adherence", headers=doc).json()
    me = next(p for p in view["patients"] if p["patient_id"] == pid)
    assert me["open_questions"] == 1 and me["needs_attention"] is True
    assert me["medicines"][0]["name"] == "Tab Paracetamol 650" and me["due"] >= 1 and me["taken"] == 0
    assert client.post(f"/questions/{q.json()['id']}/answer", headers=doc, json={"answer": "Stop if rash spreads and come in tomorrow."}).status_code == 200
    mine = browser.get("/patient/care/questions").json()["questions"][0]
    assert mine["status"] == "Answered" and mine["answer"].startswith("Stop if rash")
    other, _ = signup_patient("care-c@test.local", "9000000603")
    assert other.get("/patient/care/questions").json()["questions"] == []
    assert other.get("/adherence").status_code == 403


def test_reminder_change_needs_confirmation_and_real_medicine(monkeypatch):
    browser, _, rid = setup_rx(monkeypatch, "care-d@test.local", "9000000604")
    assert browser.post("/patient/medicines/reminder", json={"report_id": rid, "medicine": "Cetirizine", "times": ["22:00"]}).status_code == 422
    assert browser.post("/patient/medicines/reminder", json={"report_id": rid, "medicine": "Unknown", "times": ["22:00"], "confirmed": True}).status_code == 422
    r = browser.post("/patient/medicines/reminder", json={"report_id": rid, "medicine": "Cetirizine", "times": ["22:00"], "days": 7, "confirmed": True})
    assert r.status_code == 200
    assert {x["name"] for x in r.json()["reminders"]} == {"Tab Paracetamol 650", "Cetirizine"}


def test_gemini_tools_and_unreviewed_flags_are_hidden(monkeypatch):
    monkeypatch.setattr(report_agent, "read_document", lambda *a, **k: (LAB, "test-model"))
    browser, _ = signup_patient("care-e@test.local", "9000000605")
    upload(browser)
    seen = {}
    replies = iter([{"parts": [{"text": "Your Haemoglobin result is 10.2 g/dL; your doctor is checking it.\nOPTIONS: What is haemoglobin? | Ask my doctor"}]}])

    def fake(system, contents, tools, deadline=None):
        seen["system"] = system
        return next(replies)
    monkeypatch.setattr(providers, "chat_step", fake)
    r = say(browser, [], "is my haemoglobin ok?")
    assert r["provider"] == "gemini" and [o["label"] for o in r["options"]] == ["What is haemoglobin?", "Ask my doctor"]
    assert '"flag": ' not in seen["system"] and "Haemoglobin" in seen["system"] and '"doctor_reviewed": false' in seen["system"]


def test_gemini_can_mark_dose_and_propose_reminder(monkeypatch):
    browser, _, rid = setup_rx(monkeypatch, "care-f@test.local", "9000000606")
    replies = iter([
        {"parts": [{"functionCall": {"name": "mark_dose", "args": {"medicine": "paracetamol", "time": "00:00"}}},
                   {"functionCall": {"name": "propose_reminder_change", "args": {"medicine": "Cetirizine", "times": ["22:30"]}}}]},
        {"parts": [{"text": "Marked. Please confirm the new reminder.\nOPTIONS: Thanks"}]},
    ])
    monkeypatch.setattr(providers, "chat_step", lambda *a, **k: next(replies))
    r = say(browser, [], "took paracetamol, and remind cetirizine at 10:30 pm")
    assert r["changed"] is True and r["proposal"] == {"type": "reminder", "report_id": rid, "medicine": "Cetirizine", "times": ["22:30"], "old_times": [], "days": 7}
    assert r["options"] == []  # a card replaces chips


def test_emergency_rule_wins(monkeypatch):
    browser, _, _ = setup_rx(monkeypatch, "care-g@test.local", "9000000607")
    r = say(browser, [], "I have severe chest pain and can't breathe")
    assert r["emergency"] is True
