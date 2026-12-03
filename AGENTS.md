# AGENTS.md — OB-Tracker master instructions

## Branch policy

Create ordinary work from current `dev` on a short-lived `feature/*`, `fix/*`, `refactor/*`,
`docs/*` or `chore/*` branch. Merge it into protected `dev` through a reviewed PR with required CI;
promote `dev` into protected `main` through a separate reviewed PR. Never work directly on either
protected branch. Follow `../docs/git-workflow.md`.

This repository belongs to the onBlank Group workspace.

Before making cross-product, AI, finance, billing, support, privacy, security, integration or shared
contract changes, agents must also read `../AGENTS.md`. If it is unavailable, ask the user for the
global onBlank context.

Before changing this project's portable contract, licensing, security boundary or
release/distribution model, the global file is mandatory.

The global network-integration model does not authorize an OB-Tracker runtime connection: the
offline and Central-prohibition rules below are stricter and remain authoritative.

## Development roadmap

Use [ROADMAP.md](ROADMAP.md) to select the next ready iteration and record closure evidence in
its implementation PR.

## Product

- Product: OB-Tracker
- Brand: onBlank / onBlank Systems
- Repository: `ob-tracker`
- Application ID: `com.onblanksystems.obtracker`
- Packages: `@obt/*`
- License: Apache-2.0
- Platforms: Windows, macOS, Linux

Read the closest nested `AGENTS.md` too.

## Current state

This is an independent pnpm/Turborepo repository with the Electron desktop shell, Clean Architecture
package boundaries, SQLite migrations, domain policies/tests, a documented `.obtracker` v1 contract
and native packaging configuration. The renderer currently implements onboarding, timer switching,
daily history, Client/Project/Task lifecycle, optional Task tracking, local favorites, recency-based
selection, planning estimates/budgets, hierarchy search/status filters, effective-dated billing,
day/week/month reports with generic CSV export, idle resolution, configurable tray/shortcut controls
and local verified backup/restore. Iterations 3.1–5.3 are under open PRs and still require
integration validation on `dev`; 5.3 adds the v1 portable archive export/import flow, with settings
and other desktop-local state excluded;
other navigation areas remain planned foundations. There is no Central importer or runtime
connection in this repository.

Iteration 6.2 native acceptance is in progress on an open stacked PR. A macOS universal DMG can be
built locally, but installer build or image integrity alone is not native acceptance; consult
[docs/NATIVE_ACCEPTANCE.md](docs/NATIVE_ACCEPTANCE.md) and do not mark 6.2 complete until install,
upgrade, data-preservation and offline-flow evidence is recorded for Windows, macOS, AppImage and
Debian.

Central has a separate internal browser app at `../central/apps/tracker` for authenticated onBlank
workers. It may reproduce relevant product workflows and domain semantics, but it is not this
offline application, does not share its SQLite source of truth and does not authorize synchronization
between the two runtimes. Any deliberate shared contract must preserve both projects' ownership
boundaries.

## Runtime boundary: OFFLINE

Never add runtime requirements for accounts, authentication, remote APIs, cloud services, telemetry,
remote feature flags, remote assets, subscription checks or onBlank Central.

Development/package downloads may use the internet. The installed product must not need it.

## Central prohibition

OB-Tracker MUST NEVER synchronize or communicate directly with onBlank Central. Forbidden:
Central API clients, OAuth, tokens, websocket sync, background upload, remote DB access and
“Connect to Central” flows.

The only interoperability boundary is a versioned local `.obtracker` file.

## One worker

One installation represents one worker. The portable worker has stable UUID, `display_name`,
nullable `company_name`, `created_at`, `updated_at`. No email/password/account fields.

## Architecture

Use Clean Architecture:

```text
Electron/React -> Application -> Domain
                     |
                  Contracts
                     ^
         SQLite / OS / filesystem adapters
```

Business rules do not live in React, IPC handlers or raw SQL.

## Hierarchy

Client -> Project -> Task.
Project requires Client. Task requires Project.
A time entry requires Client + Project; Task is optional.
Tracking only against Client is forbidden.
Archived hierarchy cannot start timers.

## Project/task status

`not_started`, `in_progress`, `completed`.
First tracking moves applicable not-started Task/Project to `in_progress`.
Never auto-complete. Reopening completed work is explicit.

Projects/Tasks have descriptions, colors, created/updated/completed/archived timestamps.

## Work type

`billable`, `non_billable`, `learning`.
Resolution: Task override > Project override > Client.
Client always stores an explicit work type.

## Billing

Separate from work type.
Models: `none`, `hourly`, `fixed`.
Resolution for a time entry: Task term > Project term > Client term > none.
Client may use none/hourly, never fixed. Project/Task may use fixed.

Project fixed is its base closed price. Child Tasks without explicit billing are included. Explicit
child fixed/hourly terms are additional scope; explicit fixed 0 means zero extra. Historical revisions
of the same entity are not cumulative fixed charges.

OB-Tracker reports fixed contract/billable value but does not perform accounting revenue recognition.

## Money

Integer minor units only. Never FLOAT/REAL.
Use uppercase three-letter currency codes.

## Timers

Max active per worker: 1. Overlaps: forbidden.
Starting another timer offers stop-current-and-start or cancel.
Active state is persisted immediately (`ended_at IS NULL`).

Default auto-stop: 24h configurable. On recovery, close at `started_at + limit`, not restart time.

## Manual entries

Reject zero, negative, future, end<=start, overlaps and entries beyond configured auto-stop duration.

## Clock manipulation

While running, compare wall clock with a monotonic clock. Material drift closes active tracking with
`clock_change` using last trusted time. Timezone changes alone do not count as clock manipulation.
After shutdown, tamper detection is best-effort because there is intentionally no remote trusted clock.

## Idle

Default 120 minutes. Never silently delete time. User resolves idle. Removing an idle gap while
continuing creates separate contiguous entries. Auto-stop wins.

## Rounding

Raw duration stays factual. Billing rounding: none/nearest/up/down, increments 1/5/6/10/15/30/60 min.
Snapshot applicable rule on closed entries.

## Snapshots

Closed hourly entries snapshot effective work type/model/term/rate/currency/rounding, raw and rounded
duration and calculated amount. Later changes must not alter historical value. Fixed amounts live in
billing terms, not repeated on each entry.

## Estimates/budgets

Projects/Tasks may store estimated seconds and monetary budget minor units + currency. Percentages are derived.

## Archive

Prefer archival over destructive deletion. Historical references stay valid.

## Favorites/recents

Favorites are local-only. Recents derive from time entries; avoid redundant recency state.

## Files

- `.sqlite`: full local backup/restore
- `.obtracker`: portable shared-domain transfer
- generic CSV: human/spreadsheet reporting

Weekly backup reminder 7 days, retention 5 by default.

## Shared/exported

`workers`, `clients`, `projects`, `tasks`, `billing_terms`, `time_entries`.

## Local-only/not exported

`favorites`, `app_settings`, `backup_history`, `import_history`, `schema_migrations`.

## Central-only — never add here merely for future needs

organizations/tenants, accounts/auth, memberships/RBAC, subscriptions, invoices/accounting, cloud sync,
Central import mappings.

## SQLite

better-sqlite3, no ORM, explicit SQL migrations, raw SQL only under `packages/db-sqlite`.
SQLite has no PostgreSQL schemas/domains/enums/stored PL/pgSQL functions. `001_initials.sql` holds
reference/type-like tables. `002_functions.sql` intentionally reserves the normal onBlank functions slot and is a no-op in SQLite; custom SQLite functions live in TypeScript. Feature migrations hold tables/indexes/triggers.

## Native import

Export every shared field; no local-only dependency may be required. Import is validate-first,
transactional, identical-ID idempotent, and conflicting same-ID data aborts v1 import.

## Electron security

`contextIsolation: true`, `nodeIntegration: false`, sandbox renderer where compatible, narrow typed
preload, validate IPC input, renderer never opens SQLite/filesystem directly.

## Brand palette

Canonical HEX:

- Navy #182332
- Blue #5C6BFF
- Cloud White #F7F8FC
- Soft Blue Gray #DCEBFF
- Graphite #2D3645
- Signal Lime #B8FFD8

The provided reference has inconsistent RGB text for some colors; treat printed HEX values as canonical.

## Toolchain

Node 24, pnpm 12.4.1, Electron 44.3.0, React 19.3.0, Vite 8.3.0, TypeScript 5.9.3,
Tailwind 4.3.3, better-sqlite3 13.0.3, Vitest 5.0.0, Playwright 1.63.0,
electron-builder 26.15.3. Pin exact versions.

## Environment

No `.env` required. App settings live in SQLite/static config. Signing secrets only in CI.

## Distribution

Normal users must get native downloads (.exe/.dmg/.AppImage/.deb) without development knowledge.
GitHub Releases first; future onblanksystems.com/OpenSource can link or mirror them.

## Agent workflow

Domain rule -> tests -> application use case/ports -> adapter -> Electron/UI last.
Update docs/schema/export contract together. Never bypass layers.
