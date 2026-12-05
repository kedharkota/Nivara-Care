# How I built NIVARA CARE

Application and integration work: **Kota Kedhar Nadh**. This explains the implementation decisions in the source and the demonstrated result, rather than claiming a dated development chronology.

## 1. Start with the clinic workflow

I connected the steps before, during and after a visit: booking, preparation, consultation, document review and follow-up. The two portals share application records, while each user's permitted view is controlled by the backend.

## 2. Build the interfaces and API contracts

React/TypeScript provides the patient and staff workspaces. FastAPI validates requests and applies roles and record scope. SQLAlchemy connects the working application to PostgreSQL. The isolated reviewer launcher makes the same project approachable using fictional SQLite records without provider keys.

## 3. Add tools around pretrained models

Gemini supports language, document extraction and tool-calling tasks. I implemented the application context, tools, contracts, validation and handling around those responses. I did not train Gemini or Sarvam.

The receptionist searches and proposes changes; the backend only commits confirmed and valid booking operations. The report assistant extracts draft fields and pauses for review. Scribing creates editable clinical content. Follow-up and queue logic connect record states, reminders, check-ins and estimated waits.

## 4. Make review a real workflow state

Selected LangGraph paths persist checkpoints and interrupt for review. Doctor approval is a distinct application action; a generated draft is not automatically a published clinical note. The working recording includes a correction to unsupported wording before approval.

## 5. Add speech and recovery

I connected Sarvam speech adapters and multilingual interfaces. Provider deadlines, bounded tool loops and explicit fallbacks help the application return useful status when an AI service is unavailable. The recording retains observed AI-busy fallbacks rather than presenting every step as a successful model call.

## 6. Verify shared results

Backend tests exercise permissions, booking conflicts, idempotency, document and consultation workflows, and mocked integration contracts. The fictional seed checks patient/staff booking visibility and repeated/conflicting requests. Browser recordings show selected working flows across both portals.

See [validation](VALIDATION.md) for the exact saved check results and [working-demo coverage](WORKING-DEMO.md) for what is and is not visible in the video.

## What I would improve next

- Evaluate extraction and draft quality against a reviewed benchmark, including failure cases.
- Measure frontend performance and reduce the reported large client bundle.
- Develop and evaluate medical retrieval before claiming vector RAG capability.
- Complete production identity, operations, deployment and integration evaluation before any real clinical use.
