"""No live communications: validate deferred delivery and private setup contracts."""
import httpx
from sqlalchemy.orm import Session
from sqlalchemy import select
from .test_api import client
from .store import engine, Record
from . import comms_provider as comms, notify

def settings(monkeypatch, extra=None):
    values={"NOTIFICATIONS_ENABLED":"true","MESSAGING_PROVIDER":"twilio","TWILIO_ACCOUNT_SID":"AC"+"1"*32,"TWILIO_AUTH_TOKEN":"test-token","TWILIO_FROM":"+15005550006","TWILIO_TRIAL":"false"}
    values.update(extra or {})
    monkeypatch.setattr(comms,"get_setting",lambda name,default=None:values.get(name,default))
    return values

def test_submission_is_accepted_not_delivered(monkeypatch):
    settings(monkeypatch)
    monkeypatch.setattr(httpx,"post",lambda url,**kw:httpx.Response(201,json={"sid":"SM-test"},request=httpx.Request("POST",url)))
    result=comms.send("sms","9000000999","Fictional test","booked","English",{})
    assert result["status"]=="accepted" and result["provider_sid"]=="SM-test"
    assert "not confirmed" in result["detail"]

def test_timeout_is_not_blindly_retried(monkeypatch):
    settings(monkeypatch)
    def timeout(*args,**kwargs):raise httpx.ReadTimeout("test")
    monkeypatch.setattr(httpx,"post",timeout)
    assert comms.send("sms","9000000999","test","booked","English",{})["status"]=="unknown"

def test_trial_automatic_sends_blocked(monkeypatch):
    settings(monkeypatch,{"TWILIO_TRIAL":"true"})
    monkeypatch.setattr(httpx,"post",lambda *a,**k:(_ for _ in ()).throw(AssertionError("Network must not be used")))
    assert comms.send("sms","9000000999","test","booked","English",{})["status"]=="blocked"

def test_approved_whatsapp_template_payload(monkeypatch):
    import json
    settings(monkeypatch,{"TWILIO_WHATSAPP_FROM":"whatsapp:+15005550006","TWILIO_WA_TEMPLATES":json.dumps({"English":{"booked":{"sid":"HX"+"2"*32,"parameters":["name","when"]}}})})
    seen={}
    def post(url,**kwargs):
        seen.update(kwargs["data"])
        return httpx.Response(201,json={"sid":"SM-wa-test"},request=httpx.Request("POST",url))
    monkeypatch.setattr(httpx,"post",post)
    result=comms.send("whatsapp","9000000999","unused","booked","English",{"name":"Fictional","when":"Tomorrow"})
    assert result["status"]=="accepted"
    assert "Body" not in seen and seen["To"]=="whatsapp:+919000000999"
    assert json.loads(seen["ContentVariables"])=={"1":"Fictional","2":"Tomorrow"}

def test_outbox_is_deferred_and_event_is_idempotent(monkeypatch):
    settings(monkeypatch)
    monkeypatch.setattr(comms,"send",lambda *a,**k:{"status":"accepted","provider_sid":"SM-outbox-test","detail":"Accepted"})
    with Session(engine) as db:
        patient=Record(clinic="comms-test",kind="patient",payload={"name":"Fictional","phone":"9000000999"})
        db.add(patient);db.flush()
        appointment=Record(clinic="comms-test",kind="appointment",payload={"patient_id":patient.id,"doctor":"Dr. Sana Ali","starts_at":"2030-01-02T05:00:00+00:00","status":"Confirmed"})
        db.add(appointment);db.flush()
        body={**appointment.payload,"id":appointment.id}
        one=notify.queue(db,"comms-test",body,"booked","9000000999","Fictional")
        two=notify.queue(db,"comms-test",body,"booked","9000000999","Fictional")
        assert one["status"]==two["status"]=="pending"
        db.commit()
        notes=db.scalars(select(Record).where(Record.clinic=="comms-test",Record.kind=="notification")).all()
        assert len(notes)==1
    assert notify.process_outbox()>=1
    with Session(engine) as db:
        note=db.scalar(select(Record).where(Record.clinic=="comms-test",Record.kind=="notification"))
        assert note.payload["status"]=="accepted" and note.payload["attempts"]==1

def test_twilio_private_setup_saves_with_sending_off(monkeypatch):
    from importlib.util import find_spec
    if find_spec('scripts.setup_twilio') is None:
        import pytest
        pytest.skip('Optional Windows-only private Twilio setup helper is excluded from this portable demo')
    from scripts import setup_twilio
    values={"TWILIO_ACCOUNT_SID":"AC"+"1"*32,"TWILIO_AUTH_TOKEN":"fictional-token"}
    setup_twilio.validate(values)
    saved={}
    monkeypatch.setattr(setup_twilio,"saved_settings",lambda:{"GEMINI_API_KEY":"fictional-preserved"})
    monkeypatch.setattr(setup_twilio,"save_settings",lambda value:saved.update(value))
    monkeypatch.setattr(httpx,"get",lambda url,**kw:httpx.Response(200,json={"sid":values["TWILIO_ACCOUNT_SID"]},request=httpx.Request("GET",url)))
    ok,message=setup_twilio.perform(values)
    assert ok and "fictional-token" not in message
    assert saved["NOTIFICATIONS_ENABLED"]=="false" and saved["GEMINI_API_KEY"]=="fictional-preserved"
