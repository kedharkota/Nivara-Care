"""Isolated, local-only reviewer demo. Never loads the working clinic's runtime."""
from pathlib import Path
import argparse, json, os, subprocess, sys
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

ROOT=Path(__file__).resolve().parents[1]
RUNTIME=Path(os.getenv('NIVARA_DEMO_RUNTIME',str(ROOT/'.demo-runtime'))).resolve()
PASSWORD='DemoOnly-Nivara-2026!'
ADMIN='admin@nivara.example'
PATIENT='patient@nivara.example'

def configure():
    RUNTIME.mkdir(exist_ok=True)
    if any((RUNTIME/name).exists() for name in ['integrations.dpapi','database.dpapi']):
        raise SystemExit('This demo runtime contains local integration settings. Use a fresh demo checkout.')
    os.environ.update(CARERELAY_RUNTIME=str(RUNTIME),DATABASE_URL='sqlite:///'+str(RUNTIME/'demo.sqlite3'),
        CARERELAY_REMINDERS='off',CORS_ORIGINS='http://127.0.0.1:5175,http://localhost:5175',
        EMAIL_ENABLED='false',NOTIFICATIONS_ENABLED='false',PHONE_TRIAL_ENABLED='false',
        NEXT_PUBLIC_API_URL='http://localhost:8781',PYTHONDONTWRITEBYTECODE='1')
    # An empty isolated runtime and removed provider variables keep this path offline.
    for key in ['GEMINI_API_KEY','SARVAM_API_KEY','TWILIO_ACCOUNT_SID','TWILIO_AUTH_TOKEN',
                'EXOTEL_API_KEY','EXOTEL_API_TOKEN','EMAIL_APP_PASSWORD','LANGSMITH_API_KEY']:
        os.environ.pop(key,None)
    sys.path.insert(0,str(ROOT))

def seed():
    configure()
    from fastapi.testclient import TestClient
    from sqlalchemy import select
    from sqlalchemy.orm import Session
    from backend.app import app, password_hash
    from backend.store import engine, User, Record, PatientAccount
    with Session(engine) as db:
        if db.scalar(select(User)):
            raise SystemExit('Demo data already exists. It has not been overwritten. Use the existing demo accounts.')
        owner=User(clinic='review-demo',email=ADMIN,password_hash=password_hash(PASSWORD),role='owner')
        db.add(owner);db.commit()
    owner_client=TestClient(app)
    login=owner_client.post('/auth/login',json={'email':ADMIN,'password':PASSWORD,'portal':'doctor'})
    login.raise_for_status()
    headers={'Authorization':'Bearer '+login.json()['access_token']}
    result=owner_client.post('/patients',headers=headers,json={'name':'Fictional Demo Patient','phone':'9000000001',
        'age':30,'gender':'Prefer not to say','language':'English','reason':'Fictional software demonstration'})
    result.raise_for_status();patient_id=result.json()['id']
    with Session(engine) as db:
        patient=User(clinic='review-demo',email=PATIENT,password_hash=password_hash(PASSWORD),role='patient')
        db.add(patient);db.flush();db.add(PatientAccount(user_id=patient.id,patient_id=patient_id));db.commit()
    local=datetime.now(ZoneInfo('Asia/Kolkata'))+timedelta(days=2)
    while local.weekday()==6:local+=timedelta(days=1)
    slot=local.replace(hour=10,minute=0,second=0,microsecond=0).isoformat()
    booking={'patient_id':patient_id,'doctor':'Dr. Ananya Rao','starts_at':slot,
             'reason':'Fictional demonstration visit','confirmed':True}
    first=owner_client.post('/appointments',headers={**headers,'Idempotency-Key':'demo-booking-request-1'},json=booking)
    first.raise_for_status();appointment_id=first.json()['id']
    again=owner_client.post('/appointments',headers={**headers,'Idempotency-Key':'demo-booking-request-1'},json=booking)
    conflict=owner_client.post('/appointments',headers={**headers,'Idempotency-Key':'demo-booking-request-2'},json=booking)
    patient_client=TestClient(app)
    patient_login=patient_client.post('/auth/login',json={'email':PATIENT,'password':PASSWORD,'portal':'patient'})
    patient_login.raise_for_status()
    own=patient_client.get('/patient/workspace');own.raise_for_status()
    clinic=owner_client.get('/workspace',headers=headers);clinic.raise_for_status()
    checks={
        'patient_account_sees_own_profile':own.json()['profile']['id']==patient_id,
        'doctor_workspace_sees_booking':any(r['id']==appointment_id for r in clinic.json()['appointment']),
        'patient_workspace_sees_booking':any(r['id']==appointment_id for r in own.json()['appointment']),
        'repeat_request_returns_same_booking':again.status_code==201 and again.json()['id']==appointment_id,
        'conflicting_slot_rejected':conflict.status_code==409,
        'database':'SQLite (isolated local demo)',
        'records':'fictional',
        'appointment_local_time':slot,
    }
    (RUNTIME/'seed-verification.json').write_text(json.dumps(checks,indent=2),encoding='utf-8')
    if not all(v for v in checks.values()):raise SystemExit('A demo verification failed; inspect .demo-runtime/seed-verification.json')
    print('Fictional demo seeded and five software checks passed.')
    print('Doctor/admin portal: '+ADMIN)
    print('Patient portal: '+PATIENT)
    print('Demo-only password for both: '+PASSWORD)
    print('Scheduled fictional visit: '+slot)

def serve():
    configure()
    if not (RUNTIME/'seed-verification.json').exists():
        raise SystemExit('Run python scripts/demo.py seed first.')
    frontend=ROOT/'node_modules/vinext/dist/cli.js'
    if not frontend.exists():raise SystemExit('Install frontend dependencies first: npm run install:ci')
    options={'cwd':ROOT,'env':os.environ.copy()}
    if os.name=='nt':options['creationflags']=subprocess.CREATE_NO_WINDOW
    children=[];logs=[];failed=None
    try:
        commands=[('backend',[sys.executable,'-m','uvicorn','backend.app:app','--host','127.0.0.1','--port','8781']),
                  ('frontend',['node',str(frontend),'dev','--port','5175','--strictPort'])]
        for name,command in commands:
            log=(RUNTIME/(name+'.log')).open('a',encoding='utf-8');logs.append(log)
            children.append(subprocess.Popen(command,stdin=subprocess.DEVNULL,stdout=log,stderr=subprocess.STDOUT,**options))
        print('Patient: http://localhost:5175/patient\nDoctor/admin: http://localhost:5175/doctor\nAPI: http://localhost:8781/docs',flush=True)
        while all(c.poll() is None for c in children):
            import time;time.sleep(.5)
        failed=[(commands[i][0],child.returncode) for i,child in enumerate(children) if child.poll() is not None]
    except KeyboardInterrupt:pass
    finally:
        for child in children:
            if child.poll() is None:child.terminate()
        for child in children:
            try:child.wait(timeout=8)
            except subprocess.TimeoutExpired:child.kill()
        for log in logs:log.close()
    if failed:raise SystemExit('A demo service exited: '+str(failed)+'. Read the logs in '+str(RUNTIME))

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('action',choices=['seed','serve']);args=parser.parse_args()
    {'seed':seed,'serve':serve}[args.action]()

