"""Exercise OTP lifecycle and recovery without sending real emails."""
from datetime import timedelta
from unittest.mock import patch
from fastapi import BackgroundTasks
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session
from .test_api import client, signup_patient
from .app import app
from .store import Record, User, engine
from . import email_auth as auth


def delivery(monkeypatch):
    captured = []
    monkeypatch.setattr(auth.mail, 'enabled', lambda: True)
    monkeypatch.setattr(auth.mail, 'submit', lambda *args, **kw: captured.append(args) or {'status':'accepted'})
    monkeypatch.setattr(auth.secrets, 'randbelow', lambda bound: 123456)
    return captured


def request(email, purpose='register', ip=None):
    background = BackgroundTasks()
    with Session(engine) as db:
        result = auth.request_code(db, email, purpose, ip or email, background)
    for task in background.tasks:
        task.func(*task.args, **task.kwargs)
    return result


def test_registration_requires_matching_email_otp_and_rejects_replay(monkeypatch):
    captured = delivery(monkeypatch)
    email = 'otp-new@test.local'
    result = request(email)
    assert len(captured) == 1 and '123456' in captured[0][2]
    body = {'name':'OTP Fictional','email':email,'phone':'9000000871','password':'EightCharacters123','consent':True}
    browser = TestClient(app)
    assert browser.post('/auth/register-patient', json=body).status_code == 422
    body.update(challenge_id=result['challenge_id'], code='000000')
    assert browser.post('/auth/register-patient', json=body).status_code == 400
    body['code'] = '123456'
    assert browser.post('/auth/register-patient', json={**body,'email':'otp-wrong@test.local'}).status_code == 400
    assert browser.post('/auth/register-patient', json=body).status_code == 201
    with Session(engine) as db:
        record = db.get(Record, result['challenge_id'])
        assert record.payload['consumed'] and record.payload['digest'] == ''
        patient = db.scalar(select(Record).where(Record.kind=='patient',Record.operation_key=='9000000871'))
        assert patient.payload['email_verified_at'] and 'code' not in patient.payload and 'challenge_id' not in patient.payload
    with Session(engine) as db:
        import pytest
        from fastapi import HTTPException
        with pytest.raises(HTTPException): auth.verify(db, result['challenge_id'], email, 'register', '123456')


def test_expiry_purpose_attempt_budget_and_resend_cooldown(monkeypatch):
    delivery(monkeypatch)
    import pytest
    from fastapi import HTTPException
    email='otp-limits@test.local'
    result=request(email)
    with pytest.raises(HTTPException) as error: request(email)
    assert error.value.status_code==429
    with Session(engine) as db:
        with pytest.raises(HTTPException): auth.verify(db,result['challenge_id'],email,'reset','123456')
        record=db.get(Record,result['challenge_id'])
        record.payload={**record.payload,'expires':(auth.now()-timedelta(seconds=1)).isoformat()};db.commit()
        with pytest.raises(HTTPException): auth.verify(db,result['challenge_id'],email,'register','123456')
    email='otp-attempts@test.local';result=request(email)
    with Session(engine) as db:
        for _ in range(5):
            with pytest.raises(HTTPException): auth.verify(db,result['challenge_id'],email,'register','000000')
        with pytest.raises(HTTPException): auth.verify(db,result['challenge_id'],email,'register','123456')


def test_reset_unknown_is_generic_and_real_reset_revokes_sessions(monkeypatch):
    captured=delivery(monkeypatch)
    browser,_=signup_patient('otp-reset@test.local','9000000872')
    old_session=browser.cookies.get('carerelay_session')
    known=request('otp-reset@test.local','reset')
    unknown=request('otp-missing@test.local','reset')
    assert known['message']==unknown['message'] and len(captured)==1
    reset={'email':'otp-reset@test.local','challenge_id':known['challenge_id'],'code':'123456','password':'ChangedPassword123'}
    assert browser.post('/auth/reset-password',json=reset).status_code==200
    assert browser.post('/auth/reset-password',json=reset).status_code==400
    assert browser.get('/me',headers={'Authorization':'Bearer '+old_session}).status_code==401
    assert browser.post('/auth/login',json={'email':reset['email'],'password':'PortalTestPassword123!'}).status_code==401
    assert browser.post('/auth/login',json={'email':reset['email'],'password':reset['password']}).status_code==200


def test_resend_invalidates_previous_and_failed_delivery_cannot_verify(monkeypatch):
    delivery(monkeypatch)
    import pytest
    from fastapi import HTTPException
    email='otp-resend@test.local';first=request(email)
    with Session(engine) as db:
        record=db.get(Record,first['challenge_id'])
        record.payload={**record.payload,'requested_at':(auth.now()-timedelta(seconds=61)).isoformat()};db.commit()
    monkeypatch.setattr(auth.secrets,'randbelow',lambda bound:654321)
    second=request(email)
    with Session(engine) as db:
        with pytest.raises(HTTPException): auth.verify(db,first['challenge_id'],email,'register','123456')
        auth.verify(db,second['challenge_id'],email,'register','654321');db.rollback()
    monkeypatch.setattr(auth.mail,'submit',lambda *a,**kw:{'status':'failed'})
    result=request('otp-failed@test.local')
    with Session(engine) as db:
        with pytest.raises(HTTPException): auth.verify(db,result['challenge_id'],'otp-failed@test.local','register','654321')


def test_ip_send_budget_is_persistent(monkeypatch):
    delivery(monkeypatch)
    import pytest
    from fastapi import HTTPException
    for index in range(20): request(f'otp-rate-{index}@test.local',ip='rate-test-ip')
    with pytest.raises(HTTPException) as error: request('otp-over@test.local',ip='rate-test-ip')
    assert error.value.status_code==429
