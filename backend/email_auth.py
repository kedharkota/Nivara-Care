"""Single-use, email-bound OTP challenges. Codes are never logged or stored raw."""
import hashlib
import hmac
import secrets
from datetime import datetime, timedelta, timezone
from email.utils import make_msgid
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from .store import Record, User, engine
from .settings import get_setting
from . import email_notifications as mail

AUTH_CLINIC = '__email_auth__'


def now():
    return datetime.now(timezone.utc)


def digest(identifier, code):
    secret = get_setting('EMAIL_OTP_SECRET')
    if not secret:
        raise HTTPException(503, 'Email verification is not configured. Contact the clinic.')
    return hmac.new(secret.encode(), f'{identifier}:{code}'.encode(), hashlib.sha256).hexdigest()


def bucket(db, operation, kind):
    record = db.scalar(select(Record).where(Record.clinic == AUTH_CLINIC, Record.kind == kind, Record.operation_key == operation).with_for_update())
    if not record:
        record = Record(clinic=AUTH_CLINIC, kind=kind, operation_key=operation, payload={})
        db.add(record)
        try:
            db.flush()
        except IntegrityError:
            db.rollback()
            raise HTTPException(429, 'Another request is being processed. Please try again shortly.')
    return record


def request_code(db, email, purpose, ip, background):
    if not mail.enabled() or not get_setting('EMAIL_OTP_SECRET'):
        raise HTTPException(503, 'Email verification is unavailable. Please try again later.')
    stamp = now()
    # Ignore untrusted X-Forwarded-For. The local socket peer is the rate key.
    ip_key = hashlib.sha256(str(ip).encode()).hexdigest()
    rate = bucket(db, ip_key, 'auth_rate')
    ip_data = dict(rate.payload)
    if ip_data.get('window', '') <= (stamp - timedelta(hours=1)).isoformat():
        ip_data = {'window': stamp.isoformat(), 'count': 0}
    if ip_data.get('count', 0) >= 20:
        raise HTTPException(429, 'Too many email requests. Try again later.')
    key = hashlib.sha256(f'{purpose}:{email}'.encode()).hexdigest()
    challenge = bucket(db, key, 'auth_challenge')
    previous = dict(challenge.payload)
    if previous.get('window', '') <= (stamp - timedelta(hours=1)).isoformat():
        previous = {'window': stamp.isoformat(), 'count': 0, 'attempts': 0}
    if previous.get('requested_at', '') > (stamp - timedelta(seconds=60)).isoformat():
        raise HTTPException(429, 'Wait 60 seconds before requesting another code.')
    if previous.get('count', 0) >= 5 or previous.get('attempts', 0) >= 5:
        raise HTTPException(429, 'Too many requests or incorrect codes. Try again in an hour.')
    code = f'{secrets.randbelow(1_000_000):06d}'
    generation = secrets.token_hex(16)
    known = db.scalar(select(User).where(User.email == email)) is not None
    should_send = known if purpose == 'reset' else not known
    challenge.payload = {'email': email, 'purpose': purpose, 'generation': generation,
                         'digest': digest(generation, code), 'expires': (stamp+timedelta(minutes=10)).isoformat(),
                         'requested_at': stamp.isoformat(), 'window': previous['window'],
                         'count': previous.get('count', 0)+1, 'attempts': previous.get('attempts', 0),
                         'consumed': False, 'sent': False}
    rate.payload = {**ip_data, 'count': ip_data.get('count', 0)+1}
    db.commit()
    # Always the same response and background task, even for an unknown account.
    background.add_task(deliver, challenge.id, generation, code, should_send)
    return {'challenge_id': challenge.id, 'expires_in': 600, 'resend_after': 60,
            'message': 'If this address is eligible, a code will arrive shortly. Check your inbox and Spam folder.'}


def deliver(identifier, generation, code, should_send):
    if not should_send:
        return
    with Session(engine) as db:
        record = db.get(Record, identifier)
        if not record or record.payload.get('generation') != generation:
            return
        purpose = record.payload['purpose']
        action = 'verify your email for registration' if purpose == 'register' else 'reset your Nivara Care password'
        result = mail.submit(record.payload['email'], 'Nivara Care — Email verification code' if purpose == 'register' else 'Nivara Care — Password reset code',
                             f'Your Nivara Care code is: {code}\n\nUse this code to {action}. It expires in 10 minutes. Never share it with anyone. If you did not request this, ignore this email. Your password has not changed.', make_msgid(domain='kedara.local'))
        db.expire_all()
        record = db.scalar(select(Record).where(Record.id == identifier).with_for_update())
        if record and record.payload.get('generation') == generation:
            record.payload = {**record.payload, 'sent': result['status'] == 'accepted', 'delivery_status': result['status']}
            db.commit()


def verify(db, identifier, email, purpose, code):
    record = db.scalar(select(Record).where(Record.id == identifier, Record.clinic == AUTH_CLINIC, Record.kind == 'auth_challenge').with_for_update())
    payload = dict(record.payload) if record else {}
    valid = bool(record and payload.get('email') == email and payload.get('purpose') == purpose
                 and payload.get('sent') and not payload.get('consumed') and payload.get('expires', '') > now().isoformat()
                 and payload.get('attempts', 5) < 5)
    if not valid or not hmac.compare_digest(payload.get('digest', ''), digest(payload.get('generation', ''), code)):
        if record:
            record.payload = {**payload, 'attempts': payload.get('attempts', 0)+1}
            # Persist failed attempts even though the endpoint returns an error.
            db.commit()
        raise HTTPException(400, 'Code is invalid, expired or already used. Request a new code if needed.')
    record.payload = {**payload, 'consumed': True, 'digest': ''}
    return record
