# OB-Tracker Domain Rules v1

## Worker

One local installation represents one worker. Worker has display name and optional company name. There is no local account/authentication model.

## Hierarchy

`Client → Project → Task`.

Project requires Client. Task requires Project. A time entry requires Project and may omit Task. Client-only tracking is invalid.

## Status

Project and Task independently use `not_started`, `in_progress`, `completed`.

Creation defaults to `not_started`. First valid tracking moves applicable `not_started` Task/Project to `in_progress`. Completion is always explicit. Tracking completed work requires explicit reopen to `in_progress`.

Allowed transitions are `not_started → in_progress`, `not_started → completed`,
`in_progress → completed` and `completed → in_progress` for an explicit reopen. Resetting to
`not_started` is invalid. Completing or archiving an entity with its timer running is rejected.
Tasks can only be created and tracked under an active Client and Project. A Task is optional on a
time entry, and every entry always retains its Client and Project references.

## Work type

`billable`, `non_billable`, `learning`.

Resolution: `Task override > Project override > Client`.

Work type determines whether billing components count as billable value. Non-billable/learning activity produces zero time-derived billable amount.

## Planning and discovery

Projects and Tasks may carry a positive time estimate and an optional non-negative budget in
integer minor units with an ISO currency code. Tracked actuals are derived from closed entries' raw
seconds; they are never stored on the entity and continue to include completed or archived work.
Favorites are machine-local and are not part of `.obtracker` interchange. Recent projects and Tasks
are derived from time-entry start order rather than separately persisted recency state. Search and
status filters include archived records for history, while timer selectors exclude archived and
completed work and prioritize favorites and recently used items.

## Billing

Billing model is independent of work type: `none`, `hourly`, `fixed`.

Effective term: `Task > Project > Client > none`.

Client may define `none`/`hourly`, never fixed. Project/Task may define fixed.

Billing terms are effective-dated and immutable after creation, except that an open term may be
closed once at the next term's effective instant. Changes cannot be backdated. Choosing
`Inherit from parent` closes the local term without creating a replacement, so resolution resumes
at the nearest ancestor with an effective term. A preview resolves both work type and billing at a
chosen instant; it does not modify entries. New timer/manual entries snapshot the effective Task,
Project or Client term at their start instant, preserving historical terms if configuration changes
later.

Fixed Project value is base contract scope. Explicit child billing is additional scope; inherited child work is already included. Fixed `0` is an explicit zero extra, not inheritance.

OB-Tracker reports tracked/billable/contract values, not accounting revenue recognition.

Reports select completed entries by their local start date and support day, Monday–Sunday week and
calendar month ranges. Raw time and rounded billing time remain separate. Hourly report values sum
the entry's saved calculated amounts by currency. Fixed contract reference values are listed once
per Project/Task scope using the latest effective term represented by work in the selected range;
they are not multiplied by time entries and are not recognized revenue.

## Time

Persist full instants, not “date + clock time”. Entries may cross midnight/month/year boundaries.

One active timer maximum. Overlaps are forbidden. Touching intervals are allowed.

Starting another timer while one is active offers:

1. stop current and start requested;
2. cancel.

## Manual entries

Manual entries use the same Project + optional Task context, snapshots and interval rules as timer
entries. They resolve effective work type, billing and rounding at the entered start instant. Reject:

- zero/negative duration;
- future start/end;
- end <= start;
- overlaps;
- duration beyond configured auto-stop maximum.

Closed entries may be corrected by changing their start/end instants and note. The correction must
remain closed, within the configured maximum duration, non-future and non-overlapping. Recalculate
raw duration, rounded duration and calculated hourly amount using the entry's existing snapshots;
never resolve current Client/Project terms again during a correction. Hierarchy and source are not
editable.

Completed entries can also be permanently deleted by the local Worker after explicit confirmation.
Active timer entries cannot be deleted through this action. Deletion removes the row from history,
reports and future portable exports; it does not alter existing backup files.

## Daily history

Entries are grouped by the local calendar date of `started_at`; a session crossing midnight remains
in its start date and its full duration is shown there. Daily totals distinguish factual raw duration
from rounded billing duration. Local day boundaries use the configured IANA time zone, including
daylight-saving transitions.

## Auto-stop and recovery

Default 24h. The active timer is persisted immediately. On app/PC restart, elapsed time is evaluated from persisted timestamps. If limit was exceeded, close at exactly `started_at + limit`, not restart time.

While the app is running, the main process checks the active timer every five seconds. It compares
wall-clock elapsed time with monotonic elapsed time; drift above five seconds closes at the last
trusted wall-clock sample with `clock_change`. If the configured auto-stop boundary has already
passed, auto-stop takes precedence and closes at the exact configured boundary.

## Clock changes

While running, compare wall time with monotonic elapsed time. Material manual clock drift closes at last trusted time with `clock_change`. Timezone changes alone do not count. After a full shutdown, tamper detection is best effort because the product intentionally has no trusted remote clock.

## Idle

Enabled by default at 120 minutes. Never silently remove idle time. User chooses whether to keep, stop at idle start, or remove the gap and continue. Removing a gap creates separate contiguous entries. Auto-stop takes precedence.

The desktop checks OS idle duration and suspend/resume events. Choosing to remove idle time closes
the current entry at the idle boundary and starts a new entry when the user returns in one database
transaction; the original work selection and note carry forward, while billing/work snapshots are
resolved again for the resumed entry. A stale idle prompt cannot stop a different active timer.

## Local backups and restore

- A `.sqlite` backup is a local recovery copy of the complete desktop database, including settings and local history. It is not the portable `.obtracker` interchange format.
- Create backups with SQLite's online backup API so committed WAL data is included. Write to a temporary file, run `PRAGMA integrity_check`, verify required tables and schema version, then publish the completed file and history record.
- Automatic retention applies only to older OB-Tracker backups recorded in the configured backup folder. Never delete arbitrary files; retain the latest pre-restore safety copy separately from regular retention.
- Restoring requires explicit confirmation, rejects invalid or newer-schema files, and first creates a verified pre-restore copy. Stage and validate the replacement before closing the live database.
- A restore marker and retained rollback copy allow startup recovery to finish a fully installed restore or recover the prior database after interruption.

## Rounding

Raw duration is immutable factual time. Billing rounding is a derived/snapshotted billing duration with modes `none`, `nearest`, `up`, `down` and increments `1/5/6/10/15/30/60` minutes.

## Historical integrity

Closed entries snapshot effective billing/work/rounding data. Later rate/configuration changes never rewrite historical values.

Fixed values are historical billing terms, not copied onto every time entry.

## Archive

Archiving is soft: it preserves the Client/Project/Task rows and historical time-entry snapshots.
Archived entities remain visible in history with their original names. They cannot be used for new
tracking until restored. A Project can only be restored after its Client; a Task can only be
restored after its Project and Client. Archiving a parent does not cascade to children; descendants
remain stored and become usable again when the parent is restored. Active timers prevent archiving
their Client, Project or Task.
