# Source package scope

This repository draft contains the application source for both portals, the FastAPI backend, four agent components, provider adapters, tests, build configuration and an added fictional reviewer launcher. It also includes actual portal screenshots, the approved walkthrough, documentation and a prepared CI workflow.

The source was compared with `D:/CareRelay/carerelay`. Core application folders were checked for omissions. Supporting Docker, optional vector-schema and third-party notices are included. Frontend D1 starter scaffolding is retained and identified separately from the clinic's SQLAlchemy database.

## Portable-export changes

- Package name changed to `nivara-care-demo`, with matching lockfile metadata and two demo launcher commands.
- Added `scripts/demo.py`, fictional seed accounts, documentation and CI checks.
- The appointment-test date helper counts open days so adjacent offsets do not collide after a Sunday. This changes test fixtures only.
- One test skips the private Windows Twilio setup-helper contract when that helper is absent; mocked communications tests remain included.
- Local hosting identity is replaced with portable configuration. This draft does not claim a hosted live demo.

## Excluded local material

Working runtime records, uploaded documents, local credentials, encrypted integration settings, database files, Git history, downloaded tools, dependency folders, caches and private operational setup scripts are excluded. Environment-variable names and empty placeholders are provided in `.env.example`.

The provider integration code is included; your API key values are not required to understand it or run the offline reviewer path. Live services require the reader's own separately configured accounts and keys.

## Ownership

The application and integration work is credited to Kota Kedhar Nadh. Third-party notices remain with the source. This draft does not grant a new open-source licence; provider services and dependencies retain their own terms.
