"""Signed fictional telephone requests. Never calls Twilio or live PostgreSQL."""
from .test_api import client as unused_app_client
from . import phone_trial as phone
from .store import Record, engine
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session
import pytest

SID = "AC" + "4" * 32
CALL = "CA" + "3" * 32
BASE = "https://phone-test.example"
TOKEN = "fictional-token"


@pytest.fixture
def gateway(monkeypatch):
    settings = {"PHONE_TRIAL_ENABLED": "true", "PHONE_PUBLIC_URL": BASE, "PHONE_TEST_NUMBERS": "+919000000123",
                "PHONE_CLINIC_ID": "phone-test", "TWILIO_AUTH_TOKEN": TOKEN, "TWILIO_ACCOUNT_SID": SID}
    from datetime import datetime, timedelta, timezone
    settings.update(PHONE_TRIAL_SECRET="fictional-launch-secret", PHONE_TRIAL_EXPIRES=(datetime.now(timezone.utc)+timedelta(minutes=20)).isoformat())
    monkeypatch.setattr(phone, "get_setting", lambda name, default=None: settings.get(name, default))
    with Session(engine) as db:
        for r in db.scalars(select(Record).where(Record.clinic == "phone-test")):
            db.delete(r)
        db.commit()
    return TestClient(phone.app)


def send(client, path="/voice/start", **extra):
    body = {"AccountSid": SID, "CallSid": CALL, "Direction": "outbound-api", "To": "+919000000123", **extra}
    return client.post(path, data=body, headers={"X-Twilio-Signature": phone.signature(BASE + path, body, TOKEN)})


def count(kind):
    with Session(engine) as db:
        return len(db.scalars(select(Record).where(Record.clinic == "phone-test", Record.kind == kind)).all())


def through_confirmation(client):
    assert "Press 1 to agree" in send(client).text
    assert "full name" in send(client, "/voice/step?seq=0", Digits="1").text
    assert "purpose" in send(client, "/voice/step?seq=1", SpeechResult="Fictional Attendee").text
    assert "General medicine" in send(client, "/voice/step?seq=2", SpeechResult="Routine checkup, no other symptoms, one week").text
    assert "Available appointments" in send(client, "/voice/step?seq=3", Digits="1").text
    assert "Please check what I heard" in send(client, "/voice/step?seq=4", Digits="1").text


def test_confirmation_atomic_and_replay_safe(gateway):
    through_confirmation(gateway)
    assert count("appointment") == count("patient") == 0
    result = send(gateway, "/voice/step?seq=5", Digits="1")
    assert "is confirmed" in result.text and count("appointment") == count("patient") == 1
    assert send(gateway, "/voice/step?seq=5", Digits="1").text == result.text
    assert count("appointment") == 1
    with Session(engine) as db:
        p = db.scalar(select(Record).where(Record.clinic == "phone-test", Record.kind == "patient"))
        assert p.payload["identity_verified"] is False


def test_declined_consent_and_cancel_never_book(gateway):
    send(gateway)
    assert "without creating" in send(gateway, "/voice/step?seq=0", Digits="2").text
    assert count("appointment") == 0


def test_cancel_at_confirmation(gateway):
    through_confirmation(gateway)
    assert "without creating" in send(gateway, "/voice/step?seq=5", Digits="9").text
    assert count("appointment") == count("patient") == 0


def test_auth_allowlist_and_no_admin_surface(gateway):
    assert gateway.post("/voice/start", data={"CallSid": CALL}).status_code == 403
    assert send(gateway, To="+919000000124").status_code == 403
    assert send(gateway, AccountSid="AC" + "0" * 32).status_code == 403
    assert gateway.get("/workspace").status_code == gateway.get("/docs").status_code == 404
    body = {"AccountSid": SID, "CallSid": CALL, "To": "+919000000123"}
    bad = phone.signature(BASE + "/voice/start", body, TOKEN)
    assert gateway.post("/voice/start", data={**body, "CallSid": "CA" + "5" * 32}, headers={"X-Twilio-Signature": bad}).status_code == 403


def test_speech_cannot_confirm_and_xml_is_escaped(gateway):
    through_confirmation(gateway)
    assert "Nothing is booked" in send(gateway, "/voice/step?seq=5", SpeechResult="yes book now").text
    assert count("appointment") == 0
    assert "&lt;Hangup" in phone.twiml("<Hangup/>")


def test_no_answer_is_bounded_and_out_of_order_rejected(gateway):
    send(gateway)
    assert send(gateway, "/voice/step?seq=5", Digits="1").status_code == 409
    send(gateway, "/voice/step?seq=0", Digits="1")
    for i in range(1, 9):
        response = send(gateway, f"/voice/step?seq={i}")
    assert "turn limit" in response.text and count("appointment") == 0


def test_competing_booking_does_not_create_orphan_patient(gateway):
    through_confirmation(gateway)
    with Session(engine) as db:
        call = db.scalar(select(Record).where(Record.clinic == "phone-test", Record.kind == "phone_call"))
        state = call.payload["state"]
        from datetime import datetime, timezone
        slot = datetime.fromisoformat(state["selected_slot"]).astimezone(timezone.utc).isoformat()
        db.add(Record(clinic="phone-test", kind="appointment", active_slot=state["doctor"] + ":" + slot, payload={"status": "Confirmed"}))
        db.commit()
    assert "Available appointments" in send(gateway, "/voice/step?seq=5", Digits="1").text
    assert count("appointment") == 1 and count("patient") == 0


def test_expired_call_cannot_book_or_read_back_details(gateway):
    through_confirmation(gateway)
    with Session(engine) as db:
        call = db.scalar(select(Record).where(Record.clinic == "phone-test", Record.kind == "phone_call"))
        payload = dict(call.payload)
        payload["state"] = {**payload["state"], "expires": "2000-01-01T00:00:00+00:00"}
        call.payload = payload
        db.commit()
    response = send(gateway, "/voice/step?seq=5", Digits="1")
    assert "Fictional Attendee" not in response.text
    assert count("appointment") == 0


def test_public_bootstrap_is_generic_and_consent_callback_stays_signed(gateway):
    assert gateway.get("/voice/welcome.xml").status_code == 403
    for method in (gateway.get, gateway.post):
        response = method("/voice/welcome.xml?gate=" + phone.gateway_token("welcome"))
        assert response.status_code == 200 and "/voice/call/" in response.text
        assert count("phone_call") == count("patient") == count("appointment") == 0
    assert gateway.post("/voice/enter", data={"Digits": "1"}).status_code == 403
    assert "full name" in send(gateway, "/voice/enter", Digits="1").text
    assert count("phone_call") == 1 and count("appointment") == 0


def test_trial_relay_requires_private_token_and_real_active_allowed_call(gateway, monkeypatch):
    import httpx
    calls = []
    actual = {"sid": CALL, "account_sid": SID, "status": "in-progress", "direction": "outbound-api", "to": "+919000000123"}
    def lookup(*args, **kwargs):
        calls.append(True)
        return httpx.Response(200, json=actual)
    monkeypatch.setattr(phone.httpx, "get", lookup)
    body = {"CallSid": CALL, "Digits": "1", "To": "+919000000999"}
    assert gateway.post("/voice/enter?gate=wrong", data=body).status_code == 403 and not calls
    path = "/voice/enter?gate=" + phone.gateway_token("enter")
    actual["status"] = "completed"
    assert gateway.post(path, data=body).status_code == 403
    actual["status"] = "in-progress"
    actual["to"] = "+919000000999"
    assert gateway.post(path, data=body).status_code == 403
    actual["to"] = "+919000000123"
    response = gateway.post(path, data=body)
    assert response.status_code == 200 and "full name" in response.text
    assert count("phone_call") == 1 and count("appointment") == 0
    # Forged callback number is replaced with the provider-verified number.
    with Session(engine) as db:
        r = db.scalar(select(Record).where(Record.clinic == "phone-test", Record.kind == "phone_call"))
        assert r.payload["state"]["contact"] == "+919000000123"


def test_trial_path_callbacks_follow_returned_urls_through_booking(gateway, monkeypatch):
    import httpx
    from urllib.parse import urlsplit
    from xml.etree.ElementTree import fromstring
    actual = {"sid": CALL, "account_sid": SID, "status": "in-progress", "direction": "outbound-api", "to": "+919000000123"}
    monkeypatch.setattr(phone.httpx, "get", lambda *a, **k: httpx.Response(200, json=actual))
    response = gateway.get("/voice/welcome.xml?gate=" + phone.gateway_token("welcome"))
    answers = [{"Digits": "1"}, {"SpeechResult": "Fictional Friend"}, {"SpeechResult": "Routine checkup, no symptoms, one week"},
               {"Digits": "1"}, {"Digits": "1"}, {"Digits": "1"}]
    for i, answer in enumerate(answers):
        action = fromstring(response.text).find("Gather").get("action")
        assert not urlsplit(action).query
        if i < 5:
            assert count("appointment") == 0
        response = gateway.post(urlsplit(action).path, data={"CallSid": CALL, **answer})
        assert response.status_code == 200
    assert "is confirmed" in response.text and count("appointment") == 1
