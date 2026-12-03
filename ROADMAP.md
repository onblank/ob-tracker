# OB-Tracker — Development Roadmap

**Baseline:** `5b22dbb` on `dev`. **Next:** 3.1, Client/Project/Task lifecycle.

## Objective

Let one local worker organize work, track time reliably and report time and calculated value on
Windows, macOS and Linux. SQLite is authoritative and the desktop works offline. A versioned
`.obtracker` file supports explicit interchange. Central's internal browser tracker is a separate
product boundary.

## How to maintain this roadmap

- `[x]` requires the stated behavior and relevant verification on `dev`. A phase closes when
  its iterations and exit criterion pass. Track packaging evidence separately from product flows.
- Start the first ready iteration unless the owner changes priority. In the same PR, add evidence
  and update **Next**. Use the branch and promotion flow in [AGENTS.md](AGENTS.md).
- [Domain rules](docs/DOMAIN_RULES.md), the [data model](docs/DATA_MODEL.md) and
  [file format](docs/EXPORT_FORMAT.md) define behavior. The
  [original iteration plan](docs/ITERATION_PLAN.md) preserves the first verified journey.

| Phase | Outcome                    | Status                                       |
| ----- | -------------------------- | -------------------------------------------- |
| 1     | First tracked session      | Verified                                     |
| 2     | Reliable daily tracking    | Complete                                     |
| 3     | Work organization          | Open                                         |
| 4     | Billing and reporting      | Open                                         |
| 5     | Resilience and portability | Open                                         |
| 6     | Native release             | Release pipeline present, v1 acceptance open |

## [x] Phase 1 — First tracked session

- [x] **1.1 — Onboarding and persisted tracking.** From first launch, create a Client and Project,
      start one timer, restart, stop and see today's totals. The
      [acceptance record](docs/ITERATION_PLAN.md) reports verification on 2026-09-30 (`b33f15d`).

**Exit:** the app recovers the active timer from SQLite, and the closed entry retains its work,
billing and rounding snapshots.

## [ ] Phase 2 — Reliable daily tracking

- [x] **2.1 — Manual entries and corrections.** Add a dated entry and correct its note/start/end.
      Reject future, non-positive, overlong and overlapping intervals against persisted entries.
      Corrections recalculate duration and amount from the entry's original snapshots without
      resolving current terms. Domain/SQLite integration tests and `pnpm check` pass.
- [x] **2.2 — Timer switching and recovery.** Switching atomically closes the current timer with
      `switch_task` and starts the selected Project; cancellation leaves it untouched. Startup and
      periodic recovery close overlong timers at the configured boundary. A five-second main-process
      monitor compares wall and monotonic clocks and closes clock-drifted timers at the last trusted
      time. SQLite integration tests cover switching, restart recovery and clock drift; `pnpm check`
      passes.
- [x] **2.3 — Daily history.** Navigate local calendar dates with bounded future navigation; group
      complete entries by their local start date. Show raw and rounded durations with work-type
      totals, correctly calculate IANA-zone day boundaries across DST, provide empty/error/retry
      states, and refresh after create/edit. SQLite integration tests cover local-midnight and DST
      boundaries plus raw/rounded totals; `pnpm check` passes.

**Exit:** a worker can reconcile a day's manual and timed work after a restart without overlapping
entries or distorted totals.

## [ ] Phase 3 — Work organization

- [ ] **3.1 — Client, Project and Task lifecycle.** Add editing, archiving and reopening with
      valid status transitions. Track against optional Tasks while retaining Client and Project
      references. Verify historical entries remain readable after archive. Implementation and
      `pnpm check` pass on `feature/work-entity-lifecycle`; keep this item open until its PR is
      integrated and verified on `dev`.
- [ ] **3.2 — Work planning and discovery.** Add estimates, budgets, favorites, recents and
      hierarchy search/filters. Verify selections and reported actuals when items are completed or
      archived. Implementation and `pnpm check` pass on `feature/work-planning-discovery`, stacked
      on pending 3.1; keep this item open until both PRs are integrated and verified on `dev`.

**Exit:** a worker can organize active work, resume the right task and find archived history.

## [ ] Phase 4 — Billing and reporting

- [ ] **4.1 — Effective-dated billing.** Manage inherited work types and Client/Project/Task
      billing terms. Preview the resolved terms and verify that subsequent edits leave older
      snapshots intact. Implemented on `feature/billing-effective-dates`: terms can be changed at
      Client/Project/Task scope, inheritance resumes by ending the local term, previews resolve
      both work type and billing at a selected instant, and timer/manual entry creation now reads
      Task terms. Typecheck passes; keep this item open until the stacked PRs are integrated and
      this branch is validated on `dev`.
- [ ] **4.2 — Reports and CSV.** Verify daily/weekly/monthly totals, raw and rounded durations,
      calculated hourly and fixed contract values against representative records. Keep these values
      distinct from recognized revenue. Export generic CSV
      and check its totals against the same report selection. Implemented on `feature/reports-csv`:
      reports query completed entries by local start date for day, Monday–Sunday week or calendar
      month, with an optional client filter. Hourly values sum saved entry calculations by currency;
      fixed contract reference values are deduplicated by Project/Task scope and use the latest term
      represented by work in the selected period. CSV keeps time-entry and fixed-contract records in
      separate row types and amount columns. SQLite integration coverage checks date ranges, raw vs
      rounded totals, hourly calculations and contract revisions; serializer coverage checks
      distinct totals and spreadsheet-formula neutralization. `pnpm typecheck` and `pnpm test` pass;
      keep this item open until the stacked PRs are integrated and validated on `dev`.

**Exit:** the same historical input reproducibly yields the same operational report and export.

## [ ] Phase 5 — Desktop resilience and portability

- [ ] **5.1 — Idle and desktop controls.** Route idle resolution, tray actions and shortcuts
      through the same persisted timer rules. Verify user choices and surface registration failures.
      Implemented on `feature/idle-desktop-controls`: idle choices keep the full interval, close at
      the idle boundary, or atomically split and resume at the current time. OS suspend/resume is
      considered, with auto-stop taking precedence. Settings now configure idle threshold, shortcut
      and minimize-to-tray behavior; tray stop and the global shortcut use the persisted StopTimer
      use case, and the shortcut opens Timer when no timer is active. Registration failures are
      shown on startup and in Settings. `pnpm check` passes (format, lint, typecheck, 23 tests and
      desktop build); keep this item open until the stacked PRs are integrated and this branch is
      validated on `dev`.
- [ ] **5.2 — Local backup and restore.** Verify versioned, consistent SQLite backups, reminders,
      retention and recovery after interrupted writes. Restore into an isolated profile and compare key records.
      Implemented on `feature/local-backups-restore`: the Backups view creates SQLite online-backup
      snapshots, checks integrity/schema, records local history, applies configurable reminder and
      retention rules, and restores only after confirmation and a pre-restore safety backup. Restore
      uses a staged file and startup recovery marker to finish or roll back an interrupted replacement.
      Local integration coverage checks snapshot consistency, restored records, retained safety copy,
      integrity rejection and preference/history persistence. Keep open until the stacked PRs are
      integrated and validated on `dev`.
- [ ] **5.3 — Portable interchange.** Exercise version/hash validation and transactional
      `.obtracker` import/export, including damaged files and conflicts. Confirm that local settings
      stay out of interchange and incompatible input leaves existing records intact. Implemented on
      `feature/portable-interchange`: the desktop now exports and previews/imports the documented v1
      ZIP-compatible format; archive size, entries, CRC, strict UTF-8, manifest, SHA-256, row counts,
      CSV schemas/types, references, billing history and overlapping entries are validated before
      persistence. The SQLite adapter imports in one transaction, adopts a worker only on an empty
      install, skips identical IDs, rejects conflicts and records local import history. The UI
      refreshes after a successful import. Automated coverage was added for round trips,
      relational and interval validation, idempotency, worker mismatch, local-state preservation and
      rollback. The desktop also registers the `.obtracker` file association and routes OS-opened
      archives through the same preview and confirmation flow, including cold launch and an existing
      single app instance. Keep open until checks pass and the stacked PRs are integrated and
      validated on `dev`.

**Exit:** a worker can recover or move their records explicitly and continue tracking offline.

## [ ] Phase 6 — Native release

- [x] **6.1 — Packaging baseline.** The [release workflow](docs/RELEASING.md) defines NSIS, DMG,
      AppImage/Debian packages, checksums and an existing-tag recovery path. Packaging corrections
      landed through `b00c718`; native product-flow acceptance is tracked in 6.2.
- [ ] **6.2 — Native acceptance.** Install and upgrade on all three platforms, preserve local
      data and exercise tracking, tray, recovery and interchange from the installed app. The
      acceptance sequence and evidence matrix are in [NATIVE_ACCEPTANCE.md](docs/NATIVE_ACCEPTANCE.md).
      The current branch builds a universal macOS DMG with `.obtracker` file association and
      single-instance routing; `hdiutil verify` confirms image integrity, but the artifact has not
      been installed or exercised. The acceptance matrix now covers opening an archive with the app
      closed or already running. Windows NSIS, Linux AppImage and Debian installation/upgrade runs
      are also pending. Keep this iteration open until the matrix contains passing native evidence
      for every distribution target. First-run feedback on macOS also led to a shorter Import/Export
      control label, a monochrome template tray icon for the menu bar, and an explicit delete action
      for completed time entries.
- [ ] **6.3 — Publish v1.** Review installer trust/signing status, verify downloadable assets and
      recovery instructions, and record owner approval once the product and interchange contracts
      are stable.

**Exit:** a validated v1 installer runs the required offline flows without a development toolchain.
