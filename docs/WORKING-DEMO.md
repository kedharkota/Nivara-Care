# Working demonstration

[Watch online without downloading](https://kedharkota.github.io/Nivara-Care/) · [Optional MP4 download](media/NIVARA-CARE-Working-Walkthrough.mp4).

Created by **Kota Kedhar Nadh**. Recorded across 4-5 December 2026 with fictional demonstration records. The source browser capture updates at about 2 fps; the export adds captions, chapter cards, shortened waits and reading holds. Several fictional visits are used.

| Start | Workflow |
| --- | --- |
| 00:10 | Patient booking |
| 00:45 | Consultation and human review |
| 01:37 | Doctor copilot |
| 01:54 | Reports and patient care |
| 02:48 | Follow-up |
| 03:00 | Live queue |

## Observed outcomes

- Patient and staff bookings persisted in shared application records.
- The scribe returned a generated draft; the reviewer edited unsupported certainty before approving it.
- The patient account displayed that reviewed summary.
- A fictional PDF yielded three extracted values that matched its source; the staff explanation was approved and then displayed to the patient.
- The contextual copilot returned a patient summary.
- The consultation created a follow-up entry.
- Queue arrival and consultation-start changes appeared in the patient view; the active card cleared after queue completion and refresh.

## Recording limits

The staff report-approval click was not captured correctly. It was performed and verified, and the video presents the resulting patient-visible approval rather than a recreated click. Queue staff actions were also performed and verified off-screen; the recorded patient-side changes are labelled accordingly.

AI-busy fallbacks occurred in patient care and during part of the receptionist conversation. The walkthrough retains those outcomes. It does not demonstrate microphone input, live TTS playback, telephone pilot calls or email inbox delivery.

The working application uses PostgreSQL and configured provider integrations. The separate portable reviewer launcher uses an isolated SQLite database, fictional accounts and disabled provider calls. Local software checks and their limits are in [VALIDATION.md](VALIDATION.md).

This engineering prototype has not undergone clinical validation.
