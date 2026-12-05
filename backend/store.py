"""Tenant-scoped storage. SQLite for development; PostgreSQL via DATABASE_URL."""
import os
import uuid
from datetime import datetime, timezone
from pathlib import Path
from sqlalchemy import create_engine, String, Text, JSON, UniqueConstraint, select
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, Session

RUNTIME = Path(os.getenv("CARERELAY_RUNTIME", "runtime"))
RUNTIME.mkdir(exist_ok=True, parents=True)
def configured_database():
    if os.getenv("DATABASE_URL"):
        return os.environ["DATABASE_URL"]
    secret = RUNTIME / "database.dpapi"
    if secret.exists():
        import json
        from scripts.local_access import protect
        return json.loads(protect(secret.read_bytes(), True))["url"]
    return f"sqlite:///{RUNTIME / 'clinic.sqlite3'}"

DATABASE_URL = configured_database()
engine = create_engine(DATABASE_URL, connect_args={"check_same_thread": False} if DATABASE_URL.startswith("sqlite") else {}, pool_pre_ping=True)

# Reload the saved password on fresh connections after a local credential rotation.
if engine.dialect.name == "postgresql" and not os.getenv("DATABASE_URL"):
    from sqlalchemy import event
    from sqlalchemy.engine import make_url

    @event.listens_for(engine, "do_connect")
    def current_connection_password(dialect, connection_record, connection_args, connection_params):
        current = make_url(configured_database())
        if current.username != engine.url.username or current.host != engine.url.host or current.port != engine.url.port or current.database != engine.url.database:
            raise RuntimeError("Database endpoint changed; restart the API to use the new endpoint")
        connection_params["password"] = current.password

def uid():
    return str(uuid.uuid4())

def now():
    return datetime.now(timezone.utc).isoformat()

class Base(DeclarativeBase):
    pass

class Record(Base):
    __tablename__ = "records"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=uid)
    clinic: Mapped[str] = mapped_column(String(64), index=True)
    kind: Mapped[str] = mapped_column(String(32), index=True)
    payload: Mapped[dict] = mapped_column(JSON)
    # Slot and idempotency keys are scoped to the tenant by unique constraints.
    active_slot: Mapped[str | None] = mapped_column(String(150), nullable=True)
    operation_key: Mapped[str | None] = mapped_column(String(100), nullable=True)
    created: Mapped[str] = mapped_column(String(40), default=now)
    __table_args__ = (UniqueConstraint("clinic", "active_slot"), UniqueConstraint("clinic", "kind", "operation_key"))

class User(Base):
    __tablename__ = "users"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=uid)
    clinic: Mapped[str] = mapped_column(String(64), index=True)
    email: Mapped[str] = mapped_column(String(254), unique=True)
    password_hash: Mapped[str] = mapped_column(Text)
    role: Mapped[str] = mapped_column(String(24))

class PatientAccount(Base):
    __tablename__ = "patient_accounts"
    user_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    patient_id: Mapped[str] = mapped_column(String(36), unique=True)

class LoginSession(Base):
    __tablename__ = "sessions"
    token_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(36))
    expires: Mapped[str] = mapped_column(String(40))

def rows(db: Session, clinic: str, kind: str):
    return db.scalars(select(Record).where(Record.clinic == clinic, Record.kind == kind).order_by(Record.created.desc())).all()

def serialize(record):
    return {"id": record.id, **record.payload, "created": record.created}

def audit(db, clinic, actor, action, record_id=None):
    db.add(Record(clinic=clinic, kind="audit", payload={"actor": actor, "action": action, "record_id": record_id}))

Base.metadata.create_all(engine)
