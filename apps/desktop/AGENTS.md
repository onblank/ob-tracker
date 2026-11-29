# AGENTS.md — apps/desktop

Also read `../../AGENTS.md` and `../../../AGENTS.md`; both remain applicable to this subtree.

Scope: Electron shell, preload bridge, renderer UI and OS integrations.

## Non-negotiable boundaries

- Runtime network access is forbidden. Do not add Central clients, HTTP sync, telemetry, remote assets or online activation.
- Renderer never opens SQLite or the filesystem directly.
- Renderer has `nodeIntegration: false`; use the narrow typed preload API.
- Main process composes application use cases and infrastructure adapters; it does not own business rules.
- Persist timer state immediately. Never use an in-memory stopwatch as the source of truth.
- All brand assets are local.

## Renderer

React + TypeScript + Vite + Tailwind.

Feature folders may own UI state and presentation, but domain decisions belong in `@obt/domain` and orchestration in `@obt/application`.

Navigation areas:

- Dashboard
- Timer
- Time Entries
- Clients
- Projects
- Tasks
- Reports
- Import / Export
- Backups
- Settings
- About

The Client → Project → Task relationship is a data hierarchy, not a navigation restriction. Global search/filtering must allow direct access.

## Electron security

Required:

- `contextIsolation: true`
- `nodeIntegration: false`
- sandboxed renderer where compatible
- payload validation at IPC boundaries
- no unrestricted `ipcRenderer`, `fs`, shell or database handles exposed to renderer

## OS integration

Support Windows, macOS and Linux for:

- tray/menu-bar controls
- configurable global shortcut
- idle detection
- app data paths
- packaging

Default global shortcut: `CommandOrControl+Shift+T`. When a timer is active it stops through the
persisted StopTimer use case; otherwise it opens Timer so the user can select work. Tray Stop uses
the same StopTimer use case. Registration failure must be surfaced rather than overriding a
conflict. The Settings screen owns idle threshold, shortcut and minimize-to-tray preferences.

The Backups screen owns SQLite backup creation, local retention/reminders and restore requests.
Only the main process may access database or backup paths. Create snapshots with SQLite's backup API,
verify integrity before listing them as successful, and preserve a pre-restore copy before replacing
the live database. Restores must validate the selected file and recover or roll back after interruption.

The Import / Export screen handles `.obtracker` files through narrow preload APIs. First-run
onboarding also offers import before a local Worker is created. The main process owns file dialogs and
paths, validates and previews an archive before confirmation, and delegates persistence to the
application use case and SQLite adapter. Keep export and import progress states distinct. Local
settings and favorites are not part of the interchange file.

Packaged builds register `.obtracker` with the operating system. Opening an archive must route it
through that same validation, preview and confirmation flow whether OB-Tracker is closed, starting,
or already running. Enforce a single app instance; queue paths received before database setup and
serialize multiple imports. Never accept filesystem paths from the renderer for this flow.

Closing the main window hides to tray when configured. Explicit Quit exits the process; a persisted active timer remains logically active and is recovered/auto-stopped on next start.

## Branding assets

Canonical replace-in-place files:

- `src/renderer/assets/brand/onblank-logo.svg`
- `src/renderer/assets/brand/powered-by-onblank.svg`
- `src/renderer/assets/brand/ob-tracker-logo.svg`

UI containers must force intended display dimensions and `object-fit: contain`; never depend on source-image pixel dimensions.
