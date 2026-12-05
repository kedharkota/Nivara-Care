"""Email dispatch tests use a fake SMTP server and an isolated test database."""
from datetime import datetime, timedelta, timezone
from sqlalchemy import select
from sqlalchemy.orm import Session
from .test_api import client
from .store import engine, Record, User, PatientAccount
from . import email_notifications as mail, notify


def configure(monkeypatch):
    values = {'EMAIL_ENABLED': 'true', 'EMAIL_SENDER': 'sender@gmail.com', 'EMAIL_APP_PASSWORD': 'a' * 16,
              'EMAIL_ENABLED_AT': datetime.now(timezone.utc).isoformat()}
    monkeypatch.setattr(mail, 'get_setting', lambda key, default=None: values.get(key, default))
    return values


def booking(db, clinic='email-test', family=False):
    patient = Record(clinic=clinic, kind='patient', payload={'name': 'Fictional'})
    db.add(patient); db.flush()
    user = User(clinic=clinic, role='patient', email=clinic+'@example.com', password_hash='unused')
    db.add(user); db.flush()
    db.add(PatientAccount(user_id=user.id, patient_id=patient.id))
    attendee = patient
    if family:
        attendee = Record(clinic=clinic, kind='patient', payload={'booking_owner_patient_id': patient.id})
        db.add(attendee); db.flush()
    appointment = Record(clinic=clinic, kind='appointment', payload={
        'patient_id': attendee.id, 'doctor': 'Dr. Fictional', 'attendee_name': 'Fictional Attendee',
        'starts_at': (datetime.now(timezone.utc)+timedelta(hours=20)).isoformat(), 'status': 'Confirmed',
        'reason': 'SECRET CLINICAL REASON', 'symptoms': 'SECRET SYMPTOMS', 'preferred_language': 'Telugu'})
    db.add(appointment); db.flush()
    return appointment, user


def test_family_recipient_tenant_boundary_and_no_clinical_details(monkeypatch):
    configure(monkeypatch)
    with Session(engine) as db:
        a, user = booking(db, family=True)
        assert mail.recipient(db, a.clinic, a.payload) == user.email
        assert mail.recipient(db, 'wrong-clinic', a.payload) is None
        subject, body = mail.compose(a.payload, a.id, 'booked', 'Telugu')
        assert 'SECRET' not in subject+body and 'IST' in body and a.id[:8].upper() in body
        db.rollback()


def test_duplicate_queue_and_cancelled_booking_not_sent(monkeypatch):
    values = configure(monkeypatch)
    values['EMAIL_ENABLED_AT'] = (datetime.now(timezone.utc)+timedelta(days=1)).isoformat()
    monkeypatch.setattr(mail, 'submit', lambda *a, **kw: (_ for _ in ()).throw(AssertionError('No stale booking send')))
    with Session(engine) as db:
        a, _ = booking(db, 'email-cancel')
        data = {**a.payload, 'id': a.id}
        assert mail.queue_email(db, a.clinic, data, 'booked')['status'] == 'pending'
        mail.queue_email(db, a.clinic, data, 'booked')
        assert len(db.scalars(select(Record).where(Record.kind=='email_notification', Record.clinic==a.clinic)).all()) == 1
        a.payload = {**a.payload, 'status': 'Cancelled'}
        db.commit()
    mail.process_email_outbox()
    with Session(engine) as db:
        assert db.scalar(select(Record).where(Record.clinic=='email-cancel', Record.kind=='email_notification')).payload['status'] == 'skipped'


def test_reminder_once_and_email_works_with_sms_disabled(monkeypatch):
    configure(monkeypatch)
    monkeypatch.setattr(notify, 'get_setting', lambda *a: 'false')
    monkeypatch.setattr(notify, 'configured', lambda: False)
    from . import comms_provider
    monkeypatch.setattr(comms_provider, 'enabled', lambda: False)
    sent = []
    monkeypatch.setattr(mail, 'submit', lambda *a, **kw: sent.append(a) or {'status':'accepted', 'detail':'Accepted by Gmail'})
    with Session(engine) as db:
        a, _ = booking(db, 'email-reminder')
        result = notify.queue(db, a.clinic, {**a.payload, 'id':a.id}, 'booked', None, 'Fictional')
        assert result['channel'] == 'email' and result['status'] == 'pending'
        db.commit()
    assert notify.process_outbox() == 2
    assert notify.process_outbox() == 0
    assert len(sent) == 2 and all('SECRET' not in str(args) for args in sent)


def test_smtp_timeout_after_submission_not_retried(monkeypatch):
    configure(monkeypatch)
    class SMTP:
        def __init__(self, host, port, **kw):
            assert host == 'smtp.gmail.com' and port == 465 and kw['context'].check_hostname
        def __enter__(self): return self
        def __exit__(self, *args): pass
        def login(self, sender, password): pass
        def send_message(self, message): raise TimeoutError()
    monkeypatch.setattr(mail.smtplib, 'SMTP_SSL', SMTP)
    assert mail.submit('recipient@example.com', 'Test', 'Fictional', '<test@kedara.local>')['status'] == 'unknown'


def test_historical_appointments_do_not_get_reminders(monkeypatch):
    values = configure(monkeypatch)
    values['EMAIL_ENABLED_AT'] = (datetime.now(timezone.utc)+timedelta(days=1)).isoformat()
    monkeypatch.setattr(mail, 'submit', lambda *a, **kw: (_ for _ in ()).throw(AssertionError('No historical send')))
    with Session(engine) as db:
        booking(db, 'email-historical'); db.commit()
    assert mail.process_email_outbox() == 0
