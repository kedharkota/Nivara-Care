"""Doctor approval and page-independent email delivery; no live mail."""
from datetime import datetime, timedelta, timezone
import hashlib
import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session
from .test_api import signup_patient, client
from .test_reports import RX, upload, doctor_client, approve_medicines
from . import report_agent, medicine_reminders as medicine
from .store import Record, User, PatientAccount, engine


def test_api_requires_doctor_review_and_limits_schedule(monkeypatch):
    monkeypatch.setattr(report_agent, 'read_document', lambda *a, **kw: (RX, 'test-model'))
    browser, _ = signup_patient('med-gate@test.local', '9000000881')
    rid = upload(browser).json()['id']
    change = {'report_id': rid, 'medicine': 'Cetirizine', 'times': ['21:00'], 'confirmed': True}
    assert browser.post('/patient/medicines/reminder', json=change).status_code == 409
    assert browser.post(f'/patient/reports/{rid}/email-reminders', json={'enabled': True}).status_code == 409
    assert browser.post(f'/patient/reports/{rid}/taken', json={'name': 'Cetirizine', 'time': '21:00'}).status_code == 409
    report = browser.get('/patient/reports').json()['reports'][0]
    assert client.post(f"/reviews/{report['review_id']}/decision", headers=doctor_client(), json={'content': 'Checked', 'approved': True}).status_code == 422
    approve_medicines(browser, rid)
    assert browser.post('/patient/medicines/reminder', json={**change, 'times': ['08:00', '21:00']}).status_code == 422
    assert browser.post('/patient/medicines/reminder', json={**change, 'days': 100}).status_code == 422
    assert browser.post('/patient/medicines/reminder', json=change).status_code == 200
    monkeypatch.setattr(medicine.mail, 'enabled', lambda: True)
    assert browser.post(f'/patient/reports/{rid}/email-reminders', json={'enabled': True}).status_code == 200
    assert browser.post(f'/patient/reports/{rid}/email-reminders', json={'enabled': False}).json()['medicine_email_enabled'] is False
    # Re-review clears active schedules and consent, and resumes via a fresh checkpoint.
    response = browser.post(f'/patient/reports/{rid}/request-medicine-review', json={})
    assert response.status_code == 200, response.text
    assert response.json()['reminders'] == [] and response.json()['status'] == 'Waiting for doctor'
    approve_medicines(browser, rid)
    assert browser.get('/patient/reports').json()['reports'][0]['medicine_reviewed_at']


STAMP = datetime(2030, 1, 2, 4, 31, tzinfo=timezone.utc)  # 10:01 IST


def create_report(db, clinic, **overrides):
    patient = Record(clinic=clinic, kind='patient', payload={'name': 'Fictional'})
    db.add(patient); db.flush()
    user = User(clinic=clinic, email=clinic+'@example.com', role='patient', password_hash='unused')
    db.add(user); db.flush()
    db.add(PatientAccount(user_id=user.id, patient_id=patient.id))
    record = Record(clinic=clinic, kind='report', payload={
        'patient_id': patient.id, 'status': 'Reviewed', 'medicine_reviewed_at': (STAMP-timedelta(days=1)).isoformat(),
        'medicine_email_enabled': True, 'medicine_email_enabled_at': (STAMP-timedelta(hours=1)).isoformat(),
        'reminders': [{'name': 'Fictional secret medicine', 'times': ['10:00'], 'days': 5, 'start': '2030-01-01'}],
        'result': {'medicines': [{'name': 'Fictional secret medicine', 'times': ['10:00'], 'days': 5}]},
        **overrides})
    db.add(record); db.flush()
    return record


def fake_mail(monkeypatch):
    seen = []
    monkeypatch.setattr(medicine.mail, 'enabled', lambda: True)
    monkeypatch.setattr(medicine.mail, 'submit', lambda *args, **kw: seen.append(args) or {'status': 'accepted', 'detail': 'Accepted by fake SMTP'})
    return seen


def test_worker_sends_once_without_browser_and_excludes_clinical_details(monkeypatch):
    seen = fake_mail(monkeypatch)
    with Session(engine) as db:
        create_report(db, 'med-worker'); db.commit()
    assert medicine.process_medicine_emails(stamp=STAMP) == 1
    assert medicine.process_medicine_emails(stamp=STAMP) == 0
    assert len(seen) == 1 and '10:00 IST' in seen[0][2]
    assert 'Fictional secret medicine' not in str(seen)


@pytest.mark.parametrize('suffix,change', [
    ('no-consent', {'medicine_email_enabled': False}),
    ('unreviewed', {'status': 'Waiting for doctor'}),
    ('legacy-review', {'medicine_reviewed_at': None}),
    ('already-taken', {'taken': {'2030-01-02': ['Fictional secret medicine|10:00']}}),
    ('late-enable', {'medicine_email_enabled_at': STAMP.isoformat()}),
    ('expired', {'reminders': [{'name': 'Fictional secret medicine', 'times': ['10:00'], 'days': 1, 'start': '2030-01-01'}]}),
])
def test_ineligible_schedules_never_send(monkeypatch, suffix, change):
    seen = fake_mail(monkeypatch)
    # Earlier test's dispatched report is safely deduplicated by its stable event key.
    with Session(engine) as db:
        create_report(db, 'med-'+suffix, **change); db.commit()
    assert medicine.process_medicine_emails(stamp=STAMP) == 0
    assert seen == []


def test_pending_message_is_suppressed_after_opt_out_and_timeouts_not_retried(monkeypatch):
    seen = fake_mail(monkeypatch)
    with Session(engine) as db:
        report = create_report(db, 'med-optout')
        due = '2030-01-02T04:30:00+00:00'
        db.add(Record(clinic=report.clinic, kind='medicine_email', operation_key=hashlib.sha256(f'{report.id}:{due}'.encode()).hexdigest(), payload={'report_id': report.id, 'due': due, 'time': '10:00', 'version': medicine.version(report.payload), 'status': 'pending', 'attempts': 0, 'message_id': '<fake@example.com>'}))
        report.payload = {**report.payload, 'medicine_email_enabled': False}; db.commit()
    medicine.process_medicine_emails(stamp=STAMP)
    assert seen == []
    with Session(engine) as db:
        create_report(db, 'med-timeout'); db.commit()
    monkeypatch.setattr(medicine.mail, 'submit', lambda *a, **kw: {'status': 'unknown', 'detail': 'Timeout after submission'})
    assert medicine.process_medicine_emails(stamp=STAMP) == 1
    assert medicine.process_medicine_emails(stamp=STAMP) == 0


def test_stale_due_window_is_not_sent(monkeypatch):
    seen = fake_mail(monkeypatch)
    assert medicine.process_medicine_emails(stamp=STAMP+timedelta(hours=1)) == 0
    assert seen == []
