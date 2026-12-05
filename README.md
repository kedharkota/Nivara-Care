# NIVARA CARE

**Two portals. Four scoped agents. One connected clinic workflow.**

Built by **Kota Kedhar Nadh** — an engineering prototype connecting patient access, clinician review and aftercare.

Patient and doctor/admin portals connect appointments, report review, consultation drafts and follow-up. The project integrates pretrained Gemini and Sarvam services with a controlled application backend; it does not train those models.

![NIVARA CARE website](docs/assets/home.jpg)

[Working video](#watch-the-working-application) · [Run locally](#try-the-local-reviewer-demo) · [Architecture](docs/ARCHITECTURE.md) · [How I built it](docs/BUILD-PROCESS.md) · [Results](docs/RESULTS.md)

**Project status:** working engineering prototype · two portals · four scoped agent components · fictional reviewer demo

## Problem and approach

A clinic visit connects several steps: arranging an appointment, bringing reports, preparing consultation notes and following up afterwards. This project models those steps around shared patient and appointment records.

The **patient portal** brings bookings, reports, approved care notes and queue updates together. The **doctor/admin portal** brings the schedule, permitted patient context, draft notes, review decisions and follow-up tasks together.

I built the interfaces, backend workflows and provider integrations. Gemini and Sarvam supply pretrained AI and speech capabilities; application code controls record access, validation and when a proposed action is committed. Bookings require explicit confirmation, and clinical drafts pass through human review before they are shared with patients.

## Watch the working application

[![Watch the NIVARA CARE working walkthrough](docs/assets/working-video-poster.jpg)](https://kedharkota.github.io/Nivara-Care/)

**[Watch the 3:30 working video online](https://kedharkota.github.io/Nivara-Care/)** · [Chapters and recording coverage](docs/WORKING-DEMO.md)

Watch the video directly in your browser�no download or sign-in required. The public watch page includes playback controls, fullscreen and chapter shortcuts.

The recording shows patient booking, a generated consultation draft, human edits and approval, a contextual copilot response, fictional report extraction and approved results, follow-up creation, and patient-side queue updates. It includes observed AI-busy fallbacks.

The recording uses the configured working application. **The portable reviewer demo below runs offline with provider calls disabled.** The video uses fictional records, about two captured browser updates per second, shortened waits and reading holds. Staff report approval and queue actions were verified in the session; the video does not recreate their off-screen clicks. Microphone speech, TTS playback, telephone calls and email delivery are not demonstrated. See [recording coverage and chapters](docs/WORKING-DEMO.md).

### Actual portal results

<table>
<tr><td><strong>Patient booking</strong><br><img src="docs/assets/patient-receptionist.jpg" alt="Patient portal displaying a confirmed fictional appointment" width="460"></td><td><strong>Doctor review</strong><br><img src="docs/assets/doctor-reviewed-note.jpg" alt="Doctor portal displaying the approved fictional clinical note" width="460"></td></tr>
<tr><td><strong>Approved report explanation</strong><br><img src="docs/assets/patient-report-explanation.jpg" alt="Patient portal showing the doctor-approved explanation of a fictional report" width="460"></td><td><strong>Live queue</strong><br><img src="docs/assets/live-queue.jpg" alt="Patient portal showing that the fictional visit is with the doctor" width="460"></td></tr>
</table>

## What I built and demonstrated

| Stage | Application behaviour | Observed result |
| --- | --- | --- |
| Before the visit | Receptionist gathers details and proposes a booking | Confirmed visit saved and visible across portals |
| During consultation | Scribe and copilot use permitted visit context | Editable draft corrected, approved and shown to the patient |
| Report review | Extraction produces a reviewable draft | Three fictional values extracted; approved explanation displayed |
| After the visit | Follow-up and queue logic connect visit states | Follow-up entry and patient-visible queue changes |
| When a provider is busy | Application returns an explicit fallback | Busy responses retained in the recording |

Read the [implementation process](docs/BUILD-PROCESS.md), [architecture and source links](docs/ARCHITECTURE.md), and [results with evidence](docs/RESULTS.md).

## Try the local reviewer demo

The reviewer path uses **fictional records, an isolated SQLite database and no paid provider keys**. The full application supports PostgreSQL. The offline demo shows the interfaces and backend transactions; Gemini-generated conversations, document extraction and Sarvam audio require separately configured live services.

Requirements: Python 3.12+ and Node.js 22.13+.

```bash
python -m venv .venv
# Windows PowerShell: .venv\Scripts\Activate.ps1
# macOS/Linux: source .venv/bin/activate
python -m pip install -r backend/requirements.lock.txt
npm run install:ci
python scripts/demo.py seed
python scripts/demo.py serve
```

| Portal | URL | Demo account |
| --- | --- | --- |
| Patient | http://localhost:5175/patient | `patient@nivara.example` |
| Doctor/admin | http://localhost:5175/doctor | `admin@nivara.example` |
| API reference | http://localhost:8781/docs | Sign in through the application |

Both demo accounts use **`DemoOnly-Nivara-2026!`**. These are public, fictional local-demo credentials, not the working application's accounts. Use separate browser profiles for simultaneous patient/admin sessions; the application uses a shared session cookie per browser profile. The demo binds to loopback addresses.

## A five-minute walkthrough

1. Sign in as the patient. Open Appointments, My health and Help.
2. View the fictional future appointment created by the seed script.
3. Sign out, then sign in to the doctor/admin portal. Open Appointments and locate Fictional Demo Patient.
4. Open Consult and choose the seeded visit date. Review the Overview, Note & prescription and Ask copilot interfaces. Do not expect live model output in the offline path.
5. Open Reviews, Queue and Inbox to inspect the workflow surfaces. Empty queues are shown honestly.

The seed operation verifies shared booking visibility, patient scope, repeated-request idempotency and a conflicting slot rejection. It saves its local results under `.demo-runtime/seed-verification.json` and refuses to overwrite an existing demo database.

## Architecture

```mermaid
flowchart TD
  Patient[React / TypeScript patient portal] --> API[FastAPI: roles, validation and scoped operations]
  Staff[React / TypeScript doctor-admin portal] --> API
  API --> Reception[Receptionist: bounded Gemini tool loop]
  API --> Reports[Reports and care: extraction and review]
  API --> Scribe[Copilot and scribe: editable clinical drafts]
  API --> Follow[Follow-up and queue: scheduling and alerts]
  Reports --> Review[Doctor review / LangGraph interrupt]
  Scribe --> Review
  Review --> Publish[Approved patient-facing content]
  API --> Records[(PostgreSQL application records)]
  Reports --> State[(Selected SQLite workflow checkpoints)]
  Scribe --> State
  API <--> Speech[Sarvam STT / TTS]
```

Read the [detailed architecture](docs/ARCHITECTURE.md) for request flow, persisted review boundaries, speech adapters and implementation links.

The four logical components do not all run as a single autonomous supervisor graph. The reviewer demo substitutes SQLite for application records, without changing the role checks or booking constraints.

## The four agents

Here, an agent is a component with a defined job, access to permitted context and specific tools. Selected review workflows persist their state; queue timing and some follow-up operations use scheduling rules.

| Component | Responsibility | Commit/review boundary |
| --- | --- | --- |
| [AI Receptionist](backend/booking_agent.py) | Find doctors and slots; propose booking, cancellation or rescheduling | Patient confirmation and backend validation |
| [Report & Patient Care Assistant](backend/report_agent.py) | Extract document fields, explain approved information, track reported doses and questions | Persisted doctor-review gate |
| [Doctor Copilot & Scribe](backend/copilot_agent.py) | Build permitted visit context and editable consultation drafts | Doctor approval controls publication |
| [Follow-up & Smart Queue](backend/followup_agent.py) | Plan check-ins, summarise replies, surface alerts and estimate waits | Doctor review of clinical concerns; heuristic queue estimates |

## Technology and implementation

- **Interface:** React, TypeScript, Vinext/Vite, Tailwind CSS and component-level styles.
- **Backend:** Python, FastAPI, Pydantic, SQLAlchemy and PostgreSQL; SQLite for this local demo.
- **AI and workflow:** Gemini tool/document/language tasks; selected LangGraph workflows with SQLite checkpoints.
- **Speech:** Sarvam STT/TTS with English, Hindi, Telugu, Tamil and Malayalam interfaces.
- **Reliability:** scoped tools, bounded loops, confirmation, idempotency keys, unique active-slot constraints, validation, audit events and provider-failure fallbacks.

## Check the software

```bash
python -m pytest backend -q
npx tsc --noEmit --incremental false
npm run build
```

Local review validation is recorded in [docs/VALIDATION.md](docs/VALIDATION.md). A saved historical result is not a claim that every environment or live provider integration has passed. Tests use fictional records and mocked provider contracts where appropriate.

## Source map

| Path | Purpose |
| --- | --- |
| `components/Portal.tsx` | Shared patient and staff portal shell |
| `backend/app.py` | API routes, roles and record scoping |
| `backend/booking_agent.py` | Receptionist tools and bounded conversation loop |
| `backend/report_agent.py`, `backend/care_agent.py` | Document review and patient care tools |
| `backend/copilot_agent.py` | Consultation drafting and copilot |
| `backend/followup_agent.py` | Check-ins, alerts and queue calculations |
| `backend/providers.py` | Gemini and Sarvam adapters |
| `scripts/demo.py` | Isolated fictional seed and local launcher |

## Repository guide

- [How I built it](docs/BUILD-PROCESS.md): problem, interfaces, integrations, review and recovery.
- [Architecture](docs/ARCHITECTURE.md): flows, source files and component boundaries.
- [Demonstrated results](docs/RESULTS.md): screenshots, observed outcomes and evidence limits.
- [Working video](docs/WORKING-DEMO.md): chapters and capture coverage.
- [Validation](docs/VALIDATION.md): saved test and build results.
- [Configuration reference](docs/CONFIGURATION.md): provider settings, server-side keys and offline/live differences.
- [Source package scope](docs/SOURCE-COVERAGE.md): included application code, portable changes and excluded local material.

## Current boundaries

This is an engineering prototype without clinical validation. Medical vector RAG, clinical evaluation and production operational controls remain future work. Messaging and telephone integrations are pilots. Queue estimates are scheduling heuristics; basic allergy checks are not a comprehensive drug-interaction engine. The exported demo excludes the working clinic database, uploads and local keys.

## Links and authorship

[Portfolio](https://kedharkota.github.io/My-Portfolio/) · [Visual project walkthrough](https://www.linkedin.com/posts/kedharkota_nivara-care-build-process-agents-portals-ugcPost-7534661179403788290-FHrz/)

Application and integration work: **Kota Kedhar Nadh**. Third-party libraries and pretrained provider services retain their respective ownership and licensing. No open-source licence is granted for the application code in this repository; third-party notices are included with their respective files.

