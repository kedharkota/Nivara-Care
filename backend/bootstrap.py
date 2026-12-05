"""Create development users explicitly. No default account or password."""
import os
from sqlalchemy import select
from sqlalchemy.orm import Session
from .store import engine, User, Record
from .app import password_hash

def main():
    password = os.getenv("BOOTSTRAP_PASSWORD", "")
    if len(password) < 14:
        raise SystemExit("Set BOOTSTRAP_PASSWORD to a unique password of at least 14 characters.")
    email = os.getenv("BOOTSTRAP_EMAIL", "admin@carerelay.local").lower()
    clinic = os.getenv("BOOTSTRAP_CLINIC", "demo-clinic")
    with Session(engine) as db:
        if db.scalar(select(User).where(User.email == email)):
            raise SystemExit("Account already exists; bootstrap does not overwrite credentials.")
        db.add(User(clinic=clinic, email=email, password_hash=password_hash(password), role="owner"))
        db.add(Record(clinic=clinic, kind="document", payload={"title": "Fictional clinic hours", "content": "The fictional clinic is open Monday–Saturday, 9 AM–5 PM IST. Closed Sundays.", "approved": True}))
        db.commit()
    print("Development owner created. Use the email and password you configured.")

if __name__ == "__main__":
    main()
