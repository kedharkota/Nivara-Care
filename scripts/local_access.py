"""Windows-encrypted credentials for this laptop's fictional development owner."""
from pathlib import Path
import ctypes, json, os, secrets, sys
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
os.environ.setdefault('CARERELAY_RUNTIME',str(ROOT/'runtime'))
FILE=ROOT/'runtime/local-owner.dpapi'

def protect(data,decrypt=False):
 class Blob(ctypes.Structure):
  _fields_=[('length',ctypes.c_ulong),('data',ctypes.POINTER(ctypes.c_ubyte))]
 buffer=ctypes.create_string_buffer(data)
 source=Blob(len(data),ctypes.cast(buffer,ctypes.POINTER(ctypes.c_ubyte)))
 output=Blob()
 crypt=ctypes.WinDLL('crypt32',use_last_error=True)
 kernel=ctypes.WinDLL('kernel32',use_last_error=True)
 kernel.LocalFree.argtypes=[ctypes.c_void_p];kernel.LocalFree.restype=ctypes.c_void_p
 fn=crypt.CryptUnprotectData if decrypt else crypt.CryptProtectData
 fn.argtypes=[ctypes.POINTER(Blob),ctypes.c_void_p,ctypes.c_void_p,ctypes.c_void_p,ctypes.c_void_p,ctypes.c_ulong,ctypes.POINTER(Blob)]
 if not fn(ctypes.byref(source),None,None,None,None,1,ctypes.byref(output)):
  raise ctypes.WinError(ctypes.get_last_error())
 try:return ctypes.string_at(output.data,output.length)
 finally:kernel.LocalFree(output.data)

def get_login():
 if FILE.exists():return json.loads(protect(FILE.read_bytes(),True))
 from sqlalchemy import select
 from sqlalchemy.orm import Session
 from backend.store import engine,User,Record
 from backend.app import password_hash
 credentials={'email':'admin@carerelay.local','password':secrets.token_urlsafe(24)}
 encrypted=protect(json.dumps(credentials).encode())
 with Session(engine) as db:
  if db.scalar(select(User).where(User.email==credentials['email'])):
   raise RuntimeError('A local owner already exists. Existing credentials were not changed.')
  db.add(User(clinic='demo-clinic',email=credentials['email'],password_hash=password_hash(credentials['password']),role='owner'))
  if not db.scalar(select(Record).where(Record.clinic=='demo-clinic',Record.kind=='document')):
   db.add(Record(clinic='demo-clinic',kind='document',payload={'title':'Fictional clinic hours','content':'The fictional clinic is open Monday to Saturday, 9 AM to 5 PM IST. Closed Sundays.','approved':True}))
  db.commit()
 FILE.write_bytes(encrypted)
 return credentials

if __name__=='__main__':
 credentials=get_login()
 if '--show' in sys.argv:
  print('LOCAL FICTIONAL DEMO ONLY')
  print('Email:',credentials['email'])
  print('Password:',credentials['password'])
 else:print('Local owner ready. Credentials are encrypted for this Windows user; use SHOW-LOCAL-LOGIN.cmd to view them.')
