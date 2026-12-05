"""Doctor-reviewed reminder schedules and an opt-in, durable email outbox."""
import hashlib
import json
from datetime import datetime, timedelta, timezone
from email.utils import make_msgid
from zoneinfo import ZoneInfo
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session
from .store import Record, engine
from . import email_notifications as mail

IST = ZoneInfo('Asia/Kolkata')


def reviewed(payload):
    return payload.get('status') == 'Reviewed' and bool(payload.get('medicine_reviewed_at'))


def require_review(report):
    if not reviewed(report.payload):
        raise HTTPException(409, 'A doctor must check and approve the medicine details before reminders can be enabled.')


def validate_schedule(report, reminders):
    require_review(report)
    medicines = {m['name']: m for m in report.payload.get('result', {}).get('medicines', [])}
    seen = set()
    result = []
    for item in reminders:
        item = dict(item)
        med = medicines.get(item['name'])
        if not med or item['name'] in seen:
            raise HTTPException(422, 'Choose each doctor-reviewed medicine at most once.')
        seen.add(item['name'])
        if len(item['times']) > len(med.get('times') or []):
            raise HTTPException(422, 'Reminder frequency cannot exceed the doctor-reviewed schedule.')
        days = item.get('days') if item.get('days') is not None else med.get('days')
        if med.get('days') and days and days > med['days']:
            raise HTTPException(422, 'Reminder duration cannot exceed the doctor-reviewed prescription.')
        result.append({**item, 'days': days})
    return result


def version(payload):
    value = [payload.get('reminders') or [], payload.get('medicine_reviewed_at'), payload.get('medicine_email_enabled_at')]
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


def due_items(payload, stamp):
    local = stamp.astimezone(IST)
    today = local.date().isoformat()
    taken = set((payload.get('taken') or {}).get(today, []))
    groups = {}
    for reminder in payload.get('reminders') or []:
        try:
            start = datetime.fromisoformat(reminder['start']).date()
            if local.date() < start or (reminder.get('days') and local.date() >= start+timedelta(days=int(reminder['days']))):
                continue
            for time_ in reminder.get('times') or []:
                due = datetime.fromisoformat(f'{today}T{time_}:00').replace(tzinfo=IST).astimezone(timezone.utc)
                if not due <= stamp < due+timedelta(minutes=15):
                    continue
                if due.isoformat() < payload.get('medicine_email_enabled_at', ''):
                    continue
                if f"{reminder['name']}|{time_}" not in taken:
                    groups[time_] = due.isoformat()
        except (KeyError, ValueError, TypeError):
            continue
    return groups


def process_medicine_emails(limit=20, stamp=None):
    if not mail.enabled():
        return 0
    stamp = stamp or datetime.now(timezone.utc)
    done = 0
    with Session(engine) as db:
        reports = db.scalars(select(Record).where(Record.kind == 'report')).all()
        for report in reports:
            p = report.payload
            if not reviewed(p) or not p.get('medicine_email_enabled') or not p.get('medicine_email_enabled_at'):
                continue
            revision = version(p)
            for time_, due in due_items(p, stamp).items():
                # Group simultaneous medicines into one generic reminder email.
                # One send per report/date/time even if the schedule is edited.
                key = hashlib.sha256(f'{report.id}:{due}'.encode()).hexdigest()
                if db.scalar(select(Record).where(Record.clinic == report.clinic, Record.kind == 'medicine_email', Record.operation_key == key)):
                    continue
                db.add(Record(clinic=report.clinic, kind='medicine_email', operation_key=key,
                              payload={'report_id': report.id, 'due': due, 'time': time_, 'version': revision,
                                       'status': 'pending', 'attempts': 0, 'message_id': make_msgid(domain='kedara.local')}))
        db.commit()
        candidates = db.scalars(select(Record).where(Record.kind == 'medicine_email').order_by(Record.created)).all()
        for candidate in candidates:
            if done >= limit:
                break
            if candidate.payload.get('status') not in ('pending', 'retry'):
                continue
            record = db.scalar(select(Record).where(Record.id == candidate.id).with_for_update(skip_locked=True).execution_options(populate_existing=True))
            if not record or record.payload.get('status') not in ('pending', 'retry'):
                continue
            note = dict(record.payload)
            if note.get('next_attempt', '') > stamp.isoformat():
                continue
            report = db.get(Record, note['report_id'])
            p = report.payload if report and report.clinic == record.clinic else {}
            eligible = reviewed(p) and p.get('medicine_email_enabled') and version(p) == note['version'] and due_items(p, stamp).get(note['time']) == note['due']
            address = mail.recipient(db, record.clinic, p) if eligible else None
            if not address:
                record.payload = {**note, 'status': 'skipped', 'detail': 'Reminder changed, expired, already logged, disabled or recipient unavailable'}
                db.commit()
                continue
            record.payload = {**note, 'status': 'dispatching', 'attempts': note['attempts']+1}
            db.commit()
            # Do not put medicine names, doses or conditions into email previews.
            result = mail.submit(address, 'Nivara Care — Medicine reminder',
                                 f"You have a medicine reminder scheduled for {note['time']} IST.\nOpen your Nivara Care patient portal to view your doctor-reviewed schedule and record your dose.\n\nYou can turn email medicine reminders off in Reports & medicines.", note['message_id'])
            if result['status'] == 'retry':
                result.update(status='retry' if record.payload['attempts'] < 4 else 'failed', next_attempt=(stamp+timedelta(minutes=2**record.payload['attempts'])).isoformat())
            record.payload = {**record.payload, **result, 'last_attempt': stamp.isoformat()}
            db.commit()
            done += 1
    return done
