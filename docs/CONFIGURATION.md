# Configuration reference

## Start with the offline reviewer path

Follow the [README setup](../README.md#try-the-local-reviewer-demo). `scripts/demo.py` selects its own isolated SQLite runtime, removes provider keys from its process environment and disables external delivery. Supplying a key to your shell does not turn this launcher into a live-provider demo.

The reviewer path preserves interfaces, role checks and booking transactions. It does not simulate successful Gemini extraction or Sarvam audio. Use the [working recording](WORKING-DEMO.md) to inspect the provider-backed flows already demonstrated.

## Settings used by the full application

| Setting | Purpose |
| --- | --- |
| `DATABASE_URL` | SQLAlchemy application database connection; working setup supports PostgreSQL |
| `CARERELAY_RUNTIME` | Isolated directory for runtime state and workflow checkpoints |
| `GEMINI_API_KEY` | Server-side Gemini credential |
| `GEMINI_MODEL`, `GEMINI_FALLBACK_MODEL` | Optional provider model overrides |
| `SARVAM_API_KEY` | Server-side Sarvam credential |
| `SARVAM_STT_MODEL`, `SARVAM_TTS_MODEL` | Optional speech-model overrides |
| `NEXT_PUBLIC_API_URL` | Frontend API origin; this value is public client configuration |
| `CORS_ORIGINS` | Allowed frontend origins for the API |
| `CARERELAY_REMINDERS` | Set to `off` for isolated software review |
| `EMAIL_ENABLED`, `NOTIFICATIONS_ENABLED`, `PHONE_TRIAL_ENABLED` | External integration switches, disabled in the reviewer path |

The `.env.example` is a reference containing empty credentials, not a configured account. The backend reads process environment settings through `backend/settings.py`; do not assume copying this example automatically loads it into a running process. Restart separately configured services after changing their environment.

API keys belong in server-side configuration and never in `NEXT_PUBLIC_*` variables. No key values, working records, uploaded documents or encrypted local settings are included in the source package.

## Read the implementation

- [Provider adapters](../backend/providers.py)
- [Settings allowlist and environment lookup](../backend/settings.py)
- [Application database selection](../backend/store.py)
- [Offline launcher and fictional seed](../scripts/demo.py)

Live provider calls depend on your own account, current model availability and provider quotas. The portable path is the supported reproduction route in this repository; production deployment and clinical validation remain future work.
