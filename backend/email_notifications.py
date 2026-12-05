"""Gmail SMTP outbox. No clinical details or credentials in messages/logs."""
import hashlib
import re
import smtplib
import ssl
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from email.utils import formataddr, make_msgid
from sqlalchemy import select
from sqlalchemy.orm import Session
from .settings import get_setting
from .store import Record, PatientAccount, User, engine


def enabled():
    return get_setting('EMAIL_ENABLED', 'false') == 'true' and bool(get_setting('EMAIL_SENDER')) and bool(get_setting('EMAIL_APP_PASSWORD'))


def recipient(db, clinic, appointment):
    # Only an account relationship can authorize the destination. Never infer it
    # from a matching phone number, or accept an arbitrary attendee email.
    patient_id = appointment.get('booked_by_patient_id') or appointment.get('patient_id')
    patient = db.get(Record, patient_id)
    if not patient or patient.clinic != clinic or patient.kind != 'patient':
        return None
    owner_id = patient.payload.get('booking_owner_patient_id') or patient.id
    owner = db.get(Record, owner_id)
    if not owner or owner.clinic != clinic:
        return None
    user = db.scalar(select(User).join(PatientAccount, PatientAccount.user_id == User.id).where(
        PatientAccount.patient_id == owner_id, User.clinic == clinic, User.role == 'patient'))
    return user.email if user else None


def queue_email(db, clinic, appointment, kind):
    if not enabled():
        return None
    operation = hashlib.sha256(f"email:{appointment['id']}:{kind}:{appointment['starts_at']}".encode()).hexdigest()
    existing = db.scalar(select(Record).where(Record.clinic == clinic, Record.kind == 'email_notification', Record.operation_key == operation))
    if existing:
        return {'channel': 'email', 'status': existing.payload['status']}
    address = recipient(db, clinic, appointment)
    note = {'appointment_id': appointment['id'], 'kind': kind, 'starts_at': appointment['starts_at'],
            'status': 'pending' if address else 'skipped', 'attempts': 0,
            'detail': 'Queued for email delivery' if address else 'No registered booking owner email',
            'message_id': make_msgid(domain='kedara.local')}
    db.add(Record(clinic=clinic, kind='email_notification', operation_key=operation, payload=note))
    db.flush()
    return {'channel': 'email', 'status': note['status']}


def compose(appointment, reference, kind, language='English'):
    from .notify import MESSAGES, _when
    fields = {'name': appointment.get('attendee_name') or 'Patient', 'doctor': appointment.get('doctor', ''), 'when': _when(appointment['starts_at']) + ' IST'}
    text = MESSAGES.get(language, MESSAGES['English'])[kind].format(**fields)
    subjects = {'booked': 'Appointment confirmed', 'reminder': 'Appointment reminder', 'cancelled': 'Appointment cancelled', 'rescheduled': 'Appointment rescheduled'}
    return f"Nivara Care — {subjects[kind]}", f"{text}\n\nBooking reference: {reference[:8].upper()}\nPlease use the clinic portal to review your booking or request changes.\n"


def submit(address, subject, body, message_id, sender=None, password=None):
    sender = sender or get_setting('EMAIL_SENDER', '')
    password = password or get_setting('EMAIL_APP_PASSWORD', '')
    if not re.fullmatch(r'[^\s@<>\r\n]+@[^\s@<>\r\n]+\.[^\s@<>\r\n]+', address or ''):
        return {'status': 'skipped', 'detail': 'Invalid recipient email'}
    message = EmailMessage()
    message['From'] = formataddr(('Nivara Care', sender))
    message['To'] = address
    message['Subject'] = subject
    message['Message-ID'] = message_id
    message.set_content(body)
    submitted = False
    try:
        with smtplib.SMTP_SSL('smtp.gmail.com', 465, timeout=20, context=ssl.create_default_context()) as smtp:
            smtp.login(sender, password)
            submitted = True
            refused = smtp.send_message(message)
            if refused:
                return {'status': 'failed', 'detail': 'Recipient refused by mail server'}
        return {'status': 'accepted', 'detail': 'Accepted by Gmail; inbox delivery not confirmed'}
    except smtplib.SMTPAuthenticationError:
        return {'status': 'failed', 'detail': 'Gmail authentication failed. Check the App Password.'}
    except smtplib.SMTPRecipientsRefused:
        return {'status': 'failed', 'detail': 'Recipient refused by mail server'}
    except smtplib.SMTPResponseException as error:
        return {'status': 'retry' if 400 <= error.smtp_code < 500 else 'failed', 'detail': f'Mail server response {error.smtp_code}'}
    except (OSError, smtplib.SMTPException):
        return {'status': 'unknown' if submitted else 'retry', 'detail': 'Mail submission uncertain; no automatic retry' if submitted else 'Could not connect to Gmail'}


def process_email_outbox(limit=20):
    if not enabled():
        return 0
    now = datetime.now(timezone.utc)
    done = 0
    with Session(engine) as db:
        # Do not send reminders for historical/demo records predating activation.
        since = get_setting('EMAIL_ENABLED_AT', now.isoformat())
        appointments = db.scalars(select(Record).where(Record.kind == 'appointment', Record.created >= since)).all()
        for record in appointments:
            appointment = record.payload
            # Reconcile durable bookings too: this allows the email worker to run
            # independently of an already-running API process.
            if appointment.get('status') == 'Cancelled':
                queue_email(db, record.clinic, {**appointment, 'id': record.id}, 'cancelled')
            elif appointment.get('status') == 'Confirmed':
                kind = 'rescheduled' if appointment.get('rescheduled_at', '') >= since else 'booked'
                queue_email(db, record.clinic, {**appointment, 'id': record.id}, kind)
            if appointment.get('status') != 'Confirmed':
                continue
            try:
                start = datetime.fromisoformat(appointment['starts_at'].replace('Z', '+00:00'))
            except (KeyError, ValueError):
                continue
            if now < start <= now + timedelta(hours=24):
                queue_email(db, record.clinic, {**appointment, 'id': record.id}, 'reminder')
        db.commit()
        candidates = db.scalars(select(Record).where(Record.kind == 'email_notification').order_by(Record.created)).all()
        for candidate in candidates:
            if done >= limit:
                break
            if candidate.payload.get('status') not in ('pending', 'retry'):
                continue
            record = db.scalar(select(Record).where(Record.id == candidate.id).with_for_update(skip_locked=True).execution_options(populate_existing=True))
            if not record or record.payload.get('status') not in ('pending', 'retry'):
                continue
            note = dict(record.payload)
            if note.get('next_attempt', '') > now.isoformat():
                continue
            appointment = db.get(Record, note['appointment_id'])
            if not appointment or appointment.clinic != record.clinic or appointment.payload.get('starts_at') != note['starts_at'] or (note['kind'] != 'cancelled' and appointment.payload.get('status') != 'Confirmed') or (note['kind'] == 'cancelled' and appointment.payload.get('status') != 'Cancelled'):
                record.payload = {**note, 'status': 'skipped', 'detail': 'Appointment changed before delivery'}
                db.commit()
                continue
            address = recipient(db, record.clinic, appointment.payload)
            if not address:
                record.payload = {**note, 'status': 'skipped', 'detail': 'Registered booking owner unavailable'}
                db.commit()
                continue
            subject, body = compose(appointment.payload, appointment.id, note['kind'], appointment.payload.get('preferred_language', 'English'))
            record.payload = {**note, 'status': 'dispatching', 'attempts': note['attempts'] + 1}
            db.commit()
            result = submit(address, subject, body, note['message_id'])
            if result['status'] == 'retry':
                result.update(status='retry' if record.payload['attempts'] < 4 else 'failed', next_attempt=(now + timedelta(minutes=2 ** record.payload['attempts'])).isoformat())
            record.payload = {**record.payload, **result, 'last_attempt': now.isoformat()}
            db.commit()
            done += 1
    return done
