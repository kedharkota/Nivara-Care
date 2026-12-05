# Architecture and agent boundaries

NIVARA CARE is a shared clinic application with patient and doctor/admin interfaces. The frontend uses React and TypeScript with the Vinext/Vite build. FastAPI handles authenticated operations; SQLAlchemy stores application records in PostgreSQL in the working setup. The portable reviewer path substitutes an isolated SQLite database.

## From request to visible result

```mermaid
sequenceDiagram
    actor Patient
    participant UI as Patient portal
    participant API as FastAPI
    participant Agent as Receptionist and permitted tools
    participant DB as Shared application records
    participant Staff as Doctor/admin portal
    Patient->>UI: Request a visit
    UI->>API: Authenticated conversation
    API->>Agent: Scoped context and bounded tool calls
    Agent-->>UI: Available options and proposed booking
    Patient->>UI: Explicit confirmation
    UI->>API: Confirm request
    API->>DB: Validate slot, scope and idempotency; save
    DB-->>Staff: Appointment visible in staff workspace
    API-->>UI: Confirmed booking
```

The language model proposes actions through tools. Application code owns the final transaction. Patient confirmation, record scope, repeated-request handling and active-slot constraints remain backend responsibilities.

## Review workflows

Reports use `backend/report_agent.py`: read the uploaded document → deterministic checks → doctor-review interrupt → approved or rejected result. Extraction is labelled as AI-read; clinical flags and explanations are gated by approval. The source accepts supported images and PDFs with size/type checks.

Scribing uses `backend/copilot_agent.py`: structure permitted visit input → check the draft → pause for doctor approval. A clinician can edit the content before publishing. The copilot also provides scoped tools for visit context and note operations.

Selected LangGraph workflows use SQLite checkpoints. PostgreSQL application records and SQLite workflow checkpoints serve different purposes. There is no claim that all four components run under one autonomous supervisor graph.

```mermaid
flowchart LR
    Input[Document or consultation input] --> Draft[Provider-generated draft]
    Draft --> Checks[Deterministic checks]
    Checks --> Review[Persisted human-review pause]
    Draft -->|Provider unavailable| Handoff[Explicit handoff]
    Handoff --> Review
    Review -->|Approved or edited| Patient[Patient-facing reviewed content]
    Review -->|Rejected| Retain[Retain review outcome]
```

## Where to read the implementation

| Concern | Source |
| --- | --- |
| Routes, roles and record access | [`backend/app.py`](../backend/app.py) |
| Database records and constraints | [`backend/store.py`](../backend/store.py) |
| Receptionist tools and conversation | [`backend/booking_agent.py`](../backend/booking_agent.py) |
| Document extraction and review | [`backend/report_agent.py`](../backend/report_agent.py) |
| Patient care tools and approved context | [`backend/care_agent.py`](../backend/care_agent.py) |
| Scribe, copilot and review | [`backend/copilot_agent.py`](../backend/copilot_agent.py) |
| Follow-up and queue rules | [`backend/followup_agent.py`](../backend/followup_agent.py) |
| Shared graph baseline | [`backend/workflow.py`](../backend/workflow.py) |
| Gemini and Sarvam adapters | [`backend/providers.py`](../backend/providers.py) |
| Notifications and delivery state | [`backend/notify.py`](../backend/notify.py), [`backend/comms_provider.py`](../backend/comms_provider.py) |

## Voice and other integrations

Sarvam STT converts recorded speech to text; the application routes text through the relevant workflow; Sarvam TTS can return spoken output. The interfaces support English, Hindi, Telugu, Tamil and Malayalam. The approved video does not demonstrate audio input or output.

Messaging, email and telephone adapters are included as implementation and pilot work. Accepted delivery requests are not equivalent to confirmed delivery. These integrations are disabled in the reviewer launcher.

`backend/vector-schema.sql` is optional PostgreSQL groundwork. Its presence does not establish a working medical vector RAG pipeline. The existing graph retrieval baseline is lexical.

The `db/`, `drizzle/` and `examples/d1/` folders preserve the frontend starter's D1 scaffolding. Clinic records use the FastAPI/SQLAlchemy backend; D1 is not the clinic database.
