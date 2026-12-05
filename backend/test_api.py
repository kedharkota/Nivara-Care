import os
import tempfile
from pathlib import Path
from datetime import datetime, timedelta, timezone
os.environ["CARERELAY_RUNTIME"] = tempfile.mkdtemp(prefix="carerelay-test-")
os.environ["DATABASE_URL"] = "sqlite:///" + str(Path(os.environ["CARERELAY_RUNTIME"]) / "test.sqlite3")
os.environ["CARERELAY_REMINDERS"] = "off"
os.environ["EMAIL_OTP_SECRET"] = "fixture-secret"
os.environ.pop("GEMINI_API_KEY", None)
os.environ.pop("SARVAM_API_KEY", None)
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session
from .app import app, password_hash
from .store import User, engine

client = TestClient(app)

@pytest.fixture(scope="module")
def tokens():
    with Session(engine) as db:
        for email, clinic, role in [("owner@test.local", "clinic-a", "owner"), ("staff@test.local", "clinic-a", "receptionist"), ("other@test.local", "clinic-b", "owner")]:
            db.add(User(email=email, clinic=clinic, role=role, password_hash=password_hash("TestingOnlyPassword123")))
        db.commit()
    return {name: {"Authorization": "Bearer " + client.post("/auth/login", json={"email": email, "password": "TestingOnlyPassword123"}).json()["access_token"]} for name, email in [("owner", "owner@test.local"), ("staff", "staff@test.local"), ("other", "other@test.local")]}

def patient(headers, phone="9000000010"):
    return client.post("/patients", headers=headers, json={"name": "Fictional Tester", "phone": phone, "language": "Telugu"}).json()["id"]

def future_slot():
    dt = datetime.now(timezone.utc) + timedelta(days=10)
    while dt.weekday() == 6:
        dt += timedelta(days=1)
    return dt.replace(hour=5, minute=0, second=0, microsecond=0).isoformat() # 10:30 IST

def test_auth_required_and_invalid_password():
    assert client.get("/workspace").status_code == 401
    assert client.post("/auth/login", json={"email": "missing@test.local", "password": "wrong"}).status_code == 401

def test_patient_duplicates_are_scoped_to_clinic(tokens):
    a = patient(tokens["owner"])
    assert patient(tokens["owner"]) == a
    assert patient(tokens["other"]) != a
    assert client.patch(f"/patients/{a}/intake", headers=tokens["other"], json={"reason": "demo", "allergies": "unknown", "medications": "unknown"}).status_code == 404

def test_booking_idempotency_conflict_and_slot_release(tokens):
    p = patient(tokens["owner"], "9000000011")
    body = {"patient_id": p, "doctor": "Dr. Ananya Rao", "starts_at": future_slot(), "reason": "Demo visit", "confirmed": True}
    headers = {**tokens["owner"], "Idempotency-Key": "booking-request-1"}
    first = client.post("/appointments", headers=headers, json=body)
    assert first.status_code == 201, first.text
    again = client.post("/appointments", headers=headers, json=body)
    assert again.json()["id"] == first.json()["id"]
    assert client.post("/appointments", headers=headers, json={**body, "reason": "Changed"}).status_code == 409
    assert client.post("/appointments", headers={**headers, "Idempotency-Key": "booking-request-2"}, json=body).status_code == 409
    assert client.patch("/appointments/" + first.json()["id"], headers=tokens["owner"], json={"status": "Cancelled"}).status_code == 200
    assert client.post("/appointments", headers={**headers, "Idempotency-Key": "booking-request-3"}, json=body).status_code == 201

def test_booking_requires_timezone_confirmation_and_tenant(tokens):
    p = patient(tokens["owner"], "9000000012")
    body = {"patient_id": p, "doctor": "Dr. Arjun Menon", "starts_at": future_slot(), "reason": "Demo", "confirmed": True}
    h = {**tokens["owner"], "Idempotency-Key": "booking-request-4"}
    assert client.post("/appointments", headers=h, json={**body, "starts_at": "2027-01-04T10:30:00"}).status_code == 422
    assert client.post("/appointments", headers=h, json={**body, "confirmed": False}).status_code == 422
    assert client.post("/appointments", headers={**tokens["other"], "Idempotency-Key": "booking-request-4"}, json=body).status_code == 404

def test_clinical_workflow_fallback_approval_and_permissions(tokens):
    p = patient(tokens["owner"], "9000000013")
    body = {"agent": "scribe", "patient_id": p, "input": "Fictional transcript. Patient asks about a routine check-up.", "language": "Tamil"}
    assert client.post("/workflows", headers=tokens["staff"], json=body).status_code == 403
    result = client.post("/workflows", headers=tokens["owner"], json=body)
    assert result.status_code == 200, result.text
    r = result.json()
    assert r["provider"] == "unavailable"
    assert r["status"] == "Pending"
    assert "STAFF REVIEW REQUIRED" in r["content"]
    decision = {"content": "Clinician-reviewed fictional note", "approved": True}
    assert client.post(f"/reviews/{r['id']}/decision", headers=tokens["staff"], json=decision).status_code == 403
    assert client.post(f"/reviews/{r['id']}/decision", headers=tokens["other"], json=decision).status_code == 404
    approved = client.post(f"/reviews/{r['id']}/decision", headers=tokens["owner"], json=decision)
    assert approved.status_code == 200, approved.text
    assert approved.json()["status"] == "Approved"
    assert client.post(f"/reviews/{r['id']}/decision", headers=tokens["owner"], json=decision).status_code == 409

def test_retrieval_only_approved_tenant_sources(tokens):
    client.post("/documents", headers=tokens["owner"], json={"title": "Clinic opening hours", "content": "Fictional clinic open 9 AM to 5 PM.", "approved": True})
    for role, expected in [("owner", True), ("other", False)]:
        result = client.post("/workflows", headers=tokens[role], json={"agent": "receptionist", "input": "clinic opening hours", "language": "English"}).json()
        assert bool(result["sources"]) == expected
    assert client.post("/documents", headers=tokens["staff"], json={"title": "Invalid", "content": "Not allowed source.", "approved": True}).status_code == 403

def test_voice_fails_honestly_without_keys_and_requires_consent(tokens):
    assert client.post("/voice/speak", headers=tokens["owner"], json={"text": "Hello", "language": "English", "consent": True}).status_code == 503
    assert client.post("/voice/speak", headers=tokens["owner"], json={"text": "Hello", "language": "English", "consent": False}).status_code == 422

def test_logout_revokes_session(tokens):
    h = tokens["staff"]
    assert client.post("/auth/logout", headers=h).status_code == 200
    assert client.get("/workspace", headers=h).status_code == 401


def registration_proof(email):
    # Fixture-only proof: no production endpoint or bypass is introduced.
    from unittest.mock import patch
    from . import email_auth
    from .store import Record
    from datetime import datetime, timedelta, timezone
    generation = "fixture-generation"
    with patch.object(email_auth, "get_setting", return_value="fixture-secret"):
        digest = email_auth.digest(generation, "123456")
    with Session(engine) as db:
        proof = Record(clinic=email_auth.AUTH_CLINIC, kind="auth_challenge", payload={"email":email, "purpose":"register", "generation":generation, "digest":digest, "sent":True, "consumed":False, "attempts":0, "expires":(datetime.now(timezone.utc)+timedelta(minutes=10)).isoformat()})
        db.add(proof);db.commit()
        return {"challenge_id":proof.id,"code":"123456"}


def signup_patient(email, phone):
    browser = TestClient(app)
    response = browser.post('/auth/register-patient', json={'name': 'Portal Test Patient', 'email': email, 'phone': phone, 'age': 32, 'language': 'Malayalam', 'password': 'PortalTestPassword123!', 'consent': True, **registration_proof(email)})
    assert response.status_code == 201, response.text
    pid = response.json()['patient_id']
    result = browser.post('/auth/login', json={'email': email, 'password': 'PortalTestPassword123!', 'portal': 'patient'})
    assert result.status_code == 200
    assert 'HttpOnly' in result.headers['set-cookie']
    return browser, pid


def test_patient_portal_isolated_and_persisted(tokens):
    first, pid = signup_patient('patient-one@test.local', '9000000051')
    second, other_pid = signup_patient('patient-two@test.local', '9000000052')
    assert first.get('/workspace').status_code == 403
    assert first.get('/patient/workspace').json()['profile']['id'] == pid
    assert second.get('/patient/workspace').json()['profile']['id'] == other_pid
    payload = {'reason': 'Portal persistence test', 'allergies': 'None reported', 'medications': 'Unknown'}
    assert first.patch('/patient/intake', json=payload).status_code == 200
    assert first.get('/patient/workspace').json()['profile']['reason'] == payload['reason']
    with Session(engine) as db:
        from .store import Record, PatientAccount
        assert db.get(Record, pid).payload['reason'] == payload['reason']
        assert db.get(PatientAccount, first.get('/me').json()['id']).patient_id == pid
    assert second.get('/patient/workspace').json()['profile']['reason'] != payload['reason']
    assert first.post('/auth/login', json={'email': 'patient-one@test.local', 'password': 'PortalTestPassword123!', 'portal': 'doctor'}).status_code == 403
    assert first.patch('/patient/intake', json=payload, headers={'Origin': 'https://untrusted.example'}).status_code == 403
    assert first.post('/auth/logout', json={}).status_code == 200
    assert first.get('/me').status_code == 401


def test_patient_booking_visible_to_clinic_and_private(tokens):
    browser, pid = signup_patient('booking-patient@test.local', '9000000053')
    outsider, outsider_pid = signup_patient('booking-outsider@test.local', '9000000054')
    body = {'doctor': 'Dr. Arjun Menon', 'starts_at': future_slot(), 'reason': 'Portal visit', 'confirmed': True}
    h = {'Idempotency-Key': 'patient-booking-key-1'}
    first = browser.post('/patient/appointments', json=body, headers=h)
    assert first.status_code == 201, first.text
    aid = first.json()['id']
    assert browser.post('/patient/appointments', json=body, headers=h).json()['id'] == aid
    assert browser.post('/appointments', json={**body, 'patient_id': outsider_pid}, headers={'Idempotency-Key': 'steal-appointment-key'}).status_code == 403
    assert len(outsider.get('/patient/workspace').json()['appointment']) == 0
    assert browser.patch(f'/appointments/{aid}', json={'status': 'Checked in'}).status_code == 403
    # Owner in the public clinic sees the same persisted appointment.
    with Session(engine) as db:
        db.add(User(email='portal-clinic-owner@test.local', clinic='demo-clinic', role='owner', password_hash=password_hash('TestingOnlyPassword123')))
        db.commit()
    staff_browser = TestClient(app)
    assert staff_browser.post('/auth/login', json={'email':'portal-clinic-owner@test.local','password':'TestingOnlyPassword123','portal':'doctor'}).status_code == 200
    workspace = staff_browser.get('/workspace').json()
    assert any(a['id'] == aid for a in workspace['appointment'])
    assert any(p['id'] == pid for p in workspace['patient'])
    draft = staff_browser.post('/workflows', json={'agent':'scribe','patient_id':pid,'input':'Test source for portal sharing.','language':'English'}).json()
    assert browser.get('/patient/workspace').json()['review'] == []
    assert staff_browser.post(f"/reviews/{draft['id']}/decision", json={'content':'Approved portal test note','approved':True}).status_code == 200
    assert browser.get('/patient/workspace').json()['review'][0]['content'] == 'Approved portal test note'
    assert outsider.get('/patient/workspace').json()['review'] == []
    callback = browser.post('/patient/callback', json={'message':'Please call about my appointment'})
    assert callback.status_code == 201
    assert any(r['id'] == callback.json()['id'] for r in staff_browser.get('/workspace').json()['callback'])
    assert staff_browser.patch('/callbacks/' + callback.json()['id'], json={}).status_code == 200
    assert browser.get('/patient/workspace').json()['request'][0]['status'] == 'Completed'


def test_patient_registration_cannot_claim_existing_record_or_staff_role(tokens):
    body = {'name':'Portal Registration','email':'duplicate@test.local','phone':'9000000051','password':'PortalTestPassword123!','consent':True,'role':'owner'}
    body.update(registration_proof(body['email']))
    response = TestClient(app).post('/auth/register-patient', json=body)
    assert response.status_code == 409
    body['phone'] = '9000000055'
    browser = TestClient(app)
    assert browser.post('/auth/register-patient', json=body).status_code == 201
    assert browser.post('/auth/login', json={'email':body['email'],'password':body['password']}).json()['role'] == 'patient'
    assert browser.post('/staff', json={'email':'attack@test.local','password':'TestingOnlyPassword123','role':'doctor'}).status_code == 403
    assert browser.post('/auth/register-patient', json={**body,'email':'short@test.local','phone':'9000000056','password':'short'}).status_code == 422
    assert browser.post('/auth/register-patient', json={**body,'email':'consent@test.local','phone':'9000000056','consent':False}).status_code == 422



def test_expanded_directory_detailed_guest_booking_and_privacy(tokens):
    browser, primary_id = signup_patient('guest-booker@test.local', '9000000061')
    outsider, _ = signup_patient('guest-outsider@test.local', '9000000062')
    directory = browser.get('/doctors?purpose=Skin%20consultation').json()
    assert len(directory['doctors']) == 8
    assert len({d['specialty'] for d in directory['doctors']}) == 8
    assert [d['name'] for d in directory['doctors'] if d['matches_purpose']] == ['Dr. Rohan Patel']
    assert browser.get('/availability?doctor=Unknown&date=2026-11-02').status_code == 422
    body = {'doctor':'Dr. Rohan Patel','starts_at':future_slot(),'reason':'Fictional skin visit','confirmed':True,'purpose':'Skin consultation','symptoms':'Reported skin concern, fictional','duration':'3 days','previous_visit':True,'preferred_language':'Telugu','notes':'Bring previous report','booking_method':'voice-assisted','attendee':{'name':'Manually Entered Friend','age':27,'gender':'Female','phone':'9000000063','relationship':'Friend','permission':True}}
    headers = {'Idempotency-Key':'manual-friend-booking-key'}
    response = browser.post('/patient/appointments',json=body,headers=headers)
    assert response.status_code == 201,response.text
    record=response.json()
    assert record['patient_id'] != primary_id
    assert record['purpose']=='Skin consultation'
    assert record['attendee_details']['name']=='Manually Entered Friend'
    assert record['attendee_details']['gender']=='Female'
    assert record['preferred_language']=='Telugu'
    assert record['booking_method']=='voice-assisted'
    assert browser.post('/patient/appointments',json=body,headers=headers).json()['id']==record['id']
    assert browser.get('/patient/workspace').json()['appointment'][0]['id']==record['id']
    assert outsider.get('/patient/workspace').json()['appointment']==[]
    assert outsider.post('/appointments',json={k:v for k,v in record['request'].items()},headers={'Idempotency-Key':'other-person-attack'}).status_code==403
    assert browser.post('/patient/appointments',json={**body,'attendee':{**body['attendee'],'name':'Changed Person'}},headers=headers).status_code==409
    assert browser.post('/patient/appointments',json={**body,'attendee':{**body['attendee'],'permission':False}},headers={'Idempotency-Key':'no-permission-key'}).status_code==422
    from .store import Record
    with Session(engine) as db:
        guest=db.get(Record,record['patient_id'])
        assert guest.payload['booking_owner_patient_id']==primary_id
        # Even an approved guest note must not be disclosed to the person who merely booked.
        db.add(Record(clinic='demo-clinic',kind='review',payload={'patient_id':guest.id,'status':'Approved','content':'Private guest clinical note','agent':'scribe'}))
        db.commit()
    assert browser.get('/patient/workspace').json()['review']==[]


def test_invalid_doctor_and_purpose_are_rejected(tokens):
    browser,pid=signup_patient('validation-booker@test.local','9000000064')
    body={'doctor':'Invented Doctor','starts_at':future_slot(),'reason':'Validation visit','confirmed':True}
    assert browser.post('/patient/appointments',json=body,headers={'Idempotency-Key':'invalid-doctor-key'}).status_code==422
    assert browser.post('/patient/appointments',json={**body,'doctor':'Dr. Ananya Rao','purpose':'Invented treatment'},headers={'Idempotency-Key':'invalid-purpose-key'}).status_code==422
    assert browser.post('/patient/appointments',json={**body,'doctor':'Dr. Ananya Rao','preferred_language':'Invalid'},headers={'Idempotency-Key':'invalid-language-key'}).status_code==422

