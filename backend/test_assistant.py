"""Chat booking assistant: tool use, server-side validation, no auto-booking, fallback."""
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo
from .test_api import client, signup_patient
from . import providers, booking_agent
import pytest

@pytest.fixture(autouse=True)
def reset_pause():
    booking_agent._gemini_paused_until = 0.0
    yield
    booking_agent._gemini_paused_until = 0.0

def next_workday():
    d = datetime.now(ZoneInfo("Asia/Kolkata")) + timedelta(days=12)
    while d.weekday() == 6:
        d += timedelta(days=1)
    return d.strftime("%Y-%m-%d")

def scripted(steps, seen):
    def step(system, contents, tools, deadline=None):
        seen.append(contents[-1])
        return steps.pop(0)
    return step

def call(name, **args):
    return {"role": "model", "parts": [{"functionCall": {"name": name, "args": args}}]}

def text(t):
    return {"role": "model", "parts": [{"text": t}]}

def test_assistant_proposes_but_never_books(monkeypatch):
    browser, pid = signup_patient("chat-assistant@test.local", "9000000101")
    day = next_workday()
    slot = f"{day}T11:00:00+05:30"
    seen = []
    monkeypatch.setattr(providers, "chat_step", scripted([
        call("check_availability", doctor="Dr. Rohan Patel", date=day),
        call("propose_booking", doctor="Dr. Rohan Patel", starts_at=slot, purpose="Skin consultation", reason="Itchy rash"),
        call("propose_booking", doctor="Dr. Rohan Patel", starts_at=slot, purpose="Skin consultation", reason="Itchy rash", symptoms="None reported", duration="1 week"),
        text("Please review the card and press Confirm."),
    ], seen))
    r = browser.post("/patient/assistant", json={"messages": [{"role": "user", "text": f"Rash for a week, skin doctor on {day} at 11"}], "language": "English"})
    assert r.status_code == 200, r.text
    data = r.json()
    assert data["proposal"]["doctor"] == "Dr. Rohan Patel" and data["proposal"]["starts_at"] == slot
    assert slot in seen[1]["parts"][0]["functionResponse"]["response"]["slots"]
    assert "symptoms" in seen[2]["parts"][0]["functionResponse"]["response"]["error"]  # no card without symptoms/duration
    assert data["proposal"]["symptoms"] == "None reported" and data["proposal"]["duration"] == "1 week"
    assert browser.get("/patient/workspace").json()["appointment"] == []
    booked = browser.post("/patient/appointments", headers={"Idempotency-Key": "chat-booking-0001"}, json={**{k: data["proposal"][k] for k in ("doctor", "starts_at", "purpose", "reason", "symptoms", "duration")}, "booking_method": "chat-assistant", "confirmed": True})
    assert booked.status_code == 201, booked.text

def test_assistant_rejects_unavailable_or_invented_slots(monkeypatch):
    browser, _ = signup_patient("chat-assistant2@test.local", "9000000102")
    day = next_workday()
    seen = []
    monkeypatch.setattr(providers, "chat_step", scripted([
        call("propose_booking", doctor="Dr. Rohan Patel", starts_at=f"{day}T03:00:00+05:30", reason="Rash"),
        call("propose_booking", doctor="Dr. Nobody", starts_at=f"{day}T11:00:00+05:30", reason="Rash"),
        text("That time is not available. Shall I check other times?"),
    ], seen))
    r = browser.post("/patient/assistant", json={"messages": [{"role": "user", "text": "Book 3am"}]})
    assert r.status_code == 200 and r.json()["proposal"] is None
    assert "error" in seen[1]["parts"][0]["functionResponse"]["response"]
    assert "error" in seen[2]["parts"][0]["functionResponse"]["response"]

def test_assistant_emergency_and_fallback(monkeypatch):
    browser, _ = signup_patient("chat-assistant3@test.local", "9000000103")
    r = browser.post("/patient/assistant", json={"messages": [{"role": "user", "text": "My father has chest pain right now"}]})
    assert r.status_code == 200 and r.json()["emergency"] and "112" in r.json()["reply"]
    def down(*a, **k):
        raise providers.ProviderUnavailable("down")
    monkeypatch.setattr(providers, "chat_step", down)
    r = browser.post("/patient/assistant", json={"messages": [{"role": "user", "text": "I want to book"}]})
    assert r.status_code == 200 and r.json()["provider"] == "local" and "someone else" in r.json()["reply"]

def test_local_assistant_handles_typos_friend_and_corrections(monkeypatch):
    browser, _ = signup_patient("chat-local@test.local", "9000000104")
    def down(*a, **k):
        raise providers.ProviderUnavailable("down")
    monkeypatch.setattr(providers, "chat_step", down)
    day = next_workday()
    d = datetime.strptime(day, "%Y-%m-%d")
    history = []
    def say(text):
        history.append({"role": "user", "text": text})
        r = browser.post("/patient/assistant", json={"messages": history})
        assert r.status_code == 200, r.text
        history.append({"role": "assistant", "text": r.json()["reply"]})
        return r.json()
    assert "full name" in say("i need to  book an appointmnet for my freind")["reply"]
    assert "old" in say("ravi kumar")["reply"]
    assert "mobile" in say("32")["reply"]
    assert "gender" in say("98765 43210")["reply"]
    assert "problem" in say("male")["reply"]
    assert "symptoms" in say("he has itchy skin rashs")["reply"]
    assert "How long" in say("no fever, just itching at night")["reply"]
    out = say("about a week")
    assert "Dr. Rohan Patel" in out["reply"] and any(":" in o["value"] for o in out["options"])  # offers real slots, not "which day?"
    out = say(d.strftime("%d %b") + " morning")
    assert "Dr. Rohan Patel" in out["reply"] and out["options"] and all("AM" in o["label"] for o in out["options"][:-1])
    out = say("10:30 am")
    p = out["proposal"]
    assert p["doctor"] == "Dr. Rohan Patel" and p["starts_at"] == f"{day}T10:30:00+05:30"
    assert p["attendee"] == {"name": "Ravi Kumar", "age": 32, "phone": "9876543210", "gender": "Male", "relationship": "friend"}
    assert p["symptoms"] == "no fever, just itching at night" and p["duration"] == "1 week" and p["purpose"] == "Skin consultation"
    out = say("sorry, make it 11.30 instead")
    assert out["proposal"], out["reply"]
    assert out["proposal"]["starts_at"] == f"{day}T11:30:00+05:30"
    assert browser.get("/patient/workspace").json()["appointment"] == []

def test_assistant_requires_patient_session():
    assert client.post("/patient/assistant", json={"messages": [{"role": "user", "text": "hi"}]}).status_code == 401

def test_local_assistant_understands_hinglish_in_one_message(monkeypatch):
    browser, _ = signup_patient("chat-hinglish@test.local", "9000000105")
    def down(*a, **k):
        raise providers.ProviderUnavailable("down")
    monkeypatch.setattr(providers, "chat_step", down)
    day = next_workday()
    d = datetime.strptime(day, "%Y-%m-%d")
    history = [{"role": "user", "text": "i need to  book an appointmnet for my friend"},
               {"role": "assistant", "text": "Sure. What problem is your friend having?"},
               {"role": "user", "text": f"uska naam ravi kumar hai 32 yrs, number 98765 43210. usko kaan mein dard hai since 3 days, {d:%d %b} evening chahiye"}]
    r = browser.post("/patient/assistant", json={"messages": history}).json()
    assert "gender" in r["reply"]
    history += [{"role": "assistant", "text": r["reply"]}, {"role": "user", "text": "male"}]
    r = browser.post("/patient/assistant", json={"messages": history}).json()
    assert "Ear pain" in r["reply"] and "symptoms" in r["reply"]
    history += [{"role": "assistant", "text": r["reply"]}, {"role": "user", "text": "thoda bukhar bhi hai"}]
    r = browser.post("/patient/assistant", json={"messages": history}).json()
    assert "Dr. Sana Ali" in r["reply"] and all("PM" in o["label"] for o in r["options"][:-1]) and r["proposal"] is None
    history += [{"role": "assistant", "text": r["reply"]}, {"role": "user", "text": "3 pm"}]
    p = browser.post("/patient/assistant", json={"messages": history}).json()["proposal"]
    assert p["doctor"] == "Dr. Sana Ali" and p["starts_at"] == f"{day}T15:00:00+05:30"
    assert p["attendee"]["name"] == "Ravi Kumar" and p["attendee"]["phone"] == "9876543210" and p["attendee"]["age"] == 32
    assert p["reason"] == "Ear pain" and p["symptoms"] == "thoda bukhar bhi hai" and p["duration"] == "3 days" and p["purpose"] == "Ear, nose and throat"
    assert p["attendee"]["relationship"] == "friend" and p["attendee"]["gender"] == "Male"


def test_local_receptionist_replies_in_hindi_with_choices(monkeypatch):
    browser, _ = signup_patient("chat-hindi@test.local", "9000000106")
    monkeypatch.setattr(providers, "chat_step", lambda *a, **k: (_ for _ in ()).throw(providers.ProviderUnavailable("down")))
    history = [{"role": "user", "text": "mere dost ke liye appointment chahiye"}]
    def say(text=None):
        if text:
            history.append({"role": "user", "text": text})
        r = browser.post("/patient/assistant", json={"messages": history, "language": "Hindi"}).json()
        history.append({"role": "assistant", "text": r["reply"]})
        return r
    r = say()
    assert "नाम" in r["reply"]
    say("Ravi Kumar"); say("32"); r = say("9876543210")
    assert "लिंग" in r["reply"] and [o["label"] for o in r["options"]][:2] == ["महिला", "पुरुष"]
    r = say("male")
    assert "समस्या" in r["reply"]
    r = say("कान में दर्द")
    assert "लक्षण" in r["reply"] and r["options"][0]["value"] == "none"
    r = say("none")
    assert "कब से" in r["reply"]
    r = say("3 days")
    assert "Dr. Sana Ali" in r["reply"] and "नाक-कान-गला" in r["reply"]
    slot = next(o for o in r["options"] if ":" in o["value"])
    assert any(w in slot["label"] for w in ["सोम", "मंगल", "बुध", "गुरु", "शुक्र", "शनि"])
    r = say(slot["value"])
    p = r["proposal"]
    assert p["doctor"] == "Dr. Sana Ali" and p["reason"] == "Ear pain (कान में दर्द)" and p["symptoms"] == "None reported" and p["duration"] == "3 days"
    assert "पुष्टि" in r["reply"]

def test_another_day_and_other_doctor_choices(monkeypatch):
    browser, _ = signup_patient("chat-choices@test.local", "9000000107")
    monkeypatch.setattr(providers, "chat_step", lambda *a, **k: (_ for _ in ()).throw(providers.ProviderUnavailable("down")))
    history = [{"role": "user", "text": "for me, knee pain for 2 weeks"}, {"role": "assistant", "text": "x"}]
    def say(text):
        history.append({"role": "user", "text": text})
        r = browser.post("/patient/assistant", json={"messages": history}).json()
        history.append({"role": "assistant", "text": r["reply"]})
        return r
    history.pop(); history.pop()
    r = say("for me, knee pain for 2 weeks")
    assert "symptoms" in r["reply"]
    r = say("none")
    assert "Dr. Vikram Reddy" in r["reply"] and {"label": "Another day", "value": "another day"} in r["options"]
    r = say("another day")
    assert len(r["options"]) == 6 and all(len(o["value"]) == 10 for o in r["options"])
    r = say(r["options"][2]["value"])
    assert "Free times on" in r["reply"]
    r = say("show other doctors")
    assert any(o["value"] == "Dr. Ananya Rao" for o in r["options"])
    r = say("Dr. Ananya Rao")
    assert "Dr. Ananya Rao" in r["reply"]

def test_gemini_options_are_split_into_chips():
    from .booking_agent import split_options
    text, options = split_options("Dr. Sana Ali is free.\nOPTIONS: Mon 19 Oct 3:30 PM | Tue 20 Oct 10:00 AM | Another day")
    assert text == "Dr. Sana Ali is free." and [o["label"] for o in options] == ["Mon 19 Oct 3:30 PM", "Tue 20 Oct 10:00 AM", "Another day"]

def test_model_rotation_skips_rate_limited_and_hung_models(monkeypatch):
    import httpx
    providers._pool.update(models=["model-a", "model-b", "model-c"], fetched=__import__("time").monotonic())
    providers._cooldown.clear()
    monkeypatch.setattr(providers, "get_setting", lambda name, default=None: {"GEMINI_API_KEY": "k"}.get(name, default))
    calls = []
    def post(url, **kw):
        model = url.split("/models/")[1].split(":")[0]
        calls.append(model)
        req = httpx.Request("POST", url)
        if model == "model-a":
            return httpx.Response(429, text="quota exceeded per minute", request=req)
        if model == "model-b":
            raise httpx.ReadTimeout("slow", request=req)
        return httpx.Response(200, json={"candidates": [{"content": {"role": "model", "parts": [{"text": "hi"}]}}]}, request=req)
    monkeypatch.setattr(httpx, "post", post)
    assert providers.chat_step("s", [], [])["parts"][0]["text"] == "hi"
    assert calls == ["model-a", "model-b", "model-c"]
    calls.clear()
    providers.chat_step("s", [], [])
    assert calls == ["model-c"]  # rested models are skipped
    providers._cooldown.clear(); providers._pool.update(models=[], fetched=0.0)
