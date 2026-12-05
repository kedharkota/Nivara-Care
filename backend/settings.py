"""Server-only settings: environment overrides Windows-encrypted local keys."""
import json
import os
from pathlib import Path

ALLOWED = {"GEMINI_API_KEY", "GEMINI_MODEL", "GEMINI_FALLBACK_MODEL", "SARVAM_API_KEY", "SARVAM_STT_MODEL", "SARVAM_TTS_MODEL", "SARVAM_PRONUNCIATION_DICTIONARY", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM",
    "MESSAGING_PROVIDER", "NOTIFICATIONS_ENABLED", "NOTIFICATION_CHANNELS", "EXOTEL_ACCOUNT_SID", "EXOTEL_API_KEY", "EXOTEL_API_TOKEN", "EXOTEL_REGION", "EXOTEL_SMS_FROM", "EXOTEL_WHATSAPP_FROM", "EXOTEL_SMS_TEMPLATES", "EXOTEL_WA_TEMPLATES", "EXOTEL_DLT_ENTITY", "EXOTEL_EXOPHONE", "COMMS_PUBLIC_URL", "COMMS_WEBHOOK_SECRET", "PHONE_CLINIC_ID"}

ALLOWED.update({"TWILIO_WHATSAPP_FROM", "TWILIO_WA_TEMPLATES", "TWILIO_TRIAL", "TWILIO_TEST_CONTENT_SID"})
ALLOWED.update({"PHONE_TRIAL_ENABLED", "PHONE_PUBLIC_URL", "PHONE_TEST_NUMBERS"})
ALLOWED.update({"PHONE_TRIAL_SECRET", "PHONE_TRIAL_EXPIRES"})

ALLOWED.update({"EMAIL_OTP_SECRET", "EMAIL_ENABLED", "EMAIL_SENDER", "EMAIL_APP_PASSWORD", "EMAIL_ENABLED_AT"})

def secret_file():
    return Path(os.getenv("CARERELAY_RUNTIME", "runtime")) / "integrations.dpapi"

def saved_settings():
    path = secret_file()
    if not path.exists():
        return {}
    from scripts.local_access import protect
    value = json.loads(protect(path.read_bytes(), True))
    return {k: v for k, v in value.items() if k in ALLOWED and isinstance(v, str)}

def get_setting(name, default=None):
    if name not in ALLOWED:
        raise ValueError("Unsupported integration setting")
    if os.getenv(name):
        return os.environ[name]
    try:
        return saved_settings().get(name, default)
    except (OSError, ValueError, KeyError):
        return default

def save_settings(settings):
    from scripts.local_access import protect
    path = secret_file()
    path.parent.mkdir(parents=True, exist_ok=True)
    data = {k: v for k, v in settings.items() if k in ALLOWED and isinstance(v, str)}
    temporary = path.with_suffix(".pending")
    temporary.write_bytes(protect(json.dumps(data).encode("utf-8")))
    temporary.replace(path)
