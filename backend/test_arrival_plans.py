"""Arrival plans change estimates; only explicit rescheduling changes a slot."""
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo
import pytest
from sqlalchemy.orm import Session
from .test_api import client, signup_patient
from .store import Record, engine
from . import followup_agent

IST = ZoneInfo('Asia/Kolkata')

def appointment(patient_id, starts, clinic='demo-clinic', queue=None):
    with Session(engine) as db:
        a = Record(clinic=clinic, kind='appointment', active_slot=f'Dr. Dev Thomas:{starts.isoformat()}:{patient_id}', payload={
            'patient_id':patient_id, 'doctor':'Dr. Dev Thomas', 'starts_at':starts.isoformat(), 'status':'Confirmed',
            'reason':'Fictional arrival test', 'queue':queue or {}})
        db.add(a);db.commit()
        return a.id


def morning():
    return datetime.now(IST).replace(hour=10,minute=0,second=0,microsecond=0)


def test_delayed_arrival_reorders_estimates_without_moving_bookings(monkeypatch):
    now=morning();monkeypatch.setattr(followup_agent,'now_utc',lambda:now)
    first=appointment('arrival-queue-a',now+timedelta(minutes=15),'arrival-queue',{'expected_arrival':(now+timedelta(minutes=90)).isoformat()})
    second=appointment('arrival-queue-b',now+timedelta(minutes=30),'arrival-queue')
    with Session(engine) as db:
        result=followup_agent.live_queue(db,'arrival-queue','Dr. Dev Thomas')['queue']
        assert [r['appointment_id'] for r in result]==[second,first]
        assert datetime.fromisoformat(result[1]['eta']) >= now+timedelta(minutes=90)
        assert not result[1]['missing']
        original=db.get(Record,first)
        assert original.payload['starts_at']==(now+timedelta(minutes=15)).isoformat()
        assert result[1]['expected_arrival']
        original.payload={**original.payload,'queue':{'state':'waiting','expected_arrival':(now+timedelta(minutes=90)).isoformat()}}
        db.commit()
        updated=followup_agent.live_queue(db,'arrival-queue','Dr. Dev Thomas')['queue']
        assert updated[0]['appointment_id']==first and updated[0]['expected_arrival'] is None


def test_arrival_plan_is_owned_validated_and_clearable(monkeypatch):
    now=morning();monkeypatch.setattr(followup_agent,'now_utc',lambda:now)
    browser,pid=signup_patient('arrival-owner@test.local','9000000611')
    other,_=signup_patient('arrival-other@test.local','9000000612')
    aid=appointment(pid,now+timedelta(minutes=20))
    route=f'/patient/appointments/{aid}/arrival-plan'
    assert client.post(route,json={'expected_arrival':None}).status_code==401
    assert other.post(route,json={'expected_arrival':None}).status_code==404
    expected=(now+timedelta(minutes=60)).isoformat()
    response=browser.post(route,json={'expected_arrival':expected})
    assert response.status_code==200,response.text
    mine=next(r for r in response.json()['queue'] if r['appointment_id']==aid)
    assert datetime.fromisoformat(mine['expected_arrival'])==datetime.fromisoformat(expected)
    for invalid in [now.isoformat(),(now+timedelta(days=1)).isoformat(),now.replace(hour=17).isoformat(),now.replace(hour=12,tzinfo=None).isoformat()]:
        assert browser.post(route,json={'expected_arrival':invalid}).status_code==422
    assert browser.post(route,json={'expected_arrival':None}).status_code==200
    with Session(engine) as db:
        a=db.get(Record,aid)
        assert a.payload['queue']['expected_arrival'] is None
        assert a.payload['starts_at']==(now+timedelta(minutes=20)).isoformat()
        a.payload={**a.payload,'queue':{'state':'waiting'}};db.commit()
    assert browser.post(route,json={'expected_arrival':expected}).status_code==409


def test_arrival_update_rejects_other_days(monkeypatch):
    now=morning();monkeypatch.setattr(followup_agent,'now_utc',lambda:now)
    browser,pid=signup_patient('arrival-day@test.local','9000000613')
    aid=appointment(pid,now+timedelta(days=1))
    assert browser.post(f'/patient/appointments/{aid}/arrival-plan',json={'expected_arrival':None}).status_code==409


def test_explicit_reschedule_of_late_today_booking_clears_arrival_plan():
    browser,pid=signup_patient('arrival-reschedule@test.local','9000000614')
    past=datetime.now(IST)-timedelta(minutes=1)
    aid=appointment(pid,past,queue={'expected_arrival':(past+timedelta(minutes=40)).isoformat()})
    target=(datetime.now(IST)+timedelta(days=4)).replace(hour=11,minute=0,second=0,microsecond=0)
    while target.weekday()==6:target+=timedelta(days=1)
    response=browser.post(f'/patient/appointments/{aid}/reschedule',json={'starts_at':target.isoformat(),'confirmed':True})
    assert response.status_code==200,response.text
    with Session(engine) as db:
        a=db.get(Record,aid)
        assert datetime.fromisoformat(a.payload['starts_at'].replace('Z','+00:00'))==target
        assert a.payload['queue']=={}
        assert a.active_slot==f'Dr. Dev Thomas:{target.astimezone(timezone.utc).isoformat()}'


def test_yesterdays_missed_booking_cannot_be_rescheduled_by_late_exception():
    browser,pid=signup_patient('arrival-expired@test.local','9000000615')
    aid=appointment(pid,datetime.now(IST)-timedelta(days=1))
    target=(datetime.now(IST)+timedelta(days=5)).replace(hour=11,minute=0,second=0,microsecond=0)
    while target.weekday()==6:target+=timedelta(days=1)
    assert browser.post(f'/patient/appointments/{aid}/reschedule',json={'starts_at':target.isoformat(),'confirmed':True}).status_code==409
