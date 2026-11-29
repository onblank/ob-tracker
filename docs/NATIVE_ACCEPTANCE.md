# Native installer acceptance record

This record is for the manual acceptance required by roadmap iteration 6.2. A successful package
build or unit test does not count as an installed-app acceptance. Keep 6.2 open until every target
platform has evidence for both an install and an in-place upgrade.

## Test sequence

For each platform, record the exact OS version, CPU architecture, old app version, candidate app
version and installer artifact/checksum. Use a disposable test account/profile and retain the
existing app data directory during upgrade.

1. Install the previous packaged version and complete onboarding.
2. Create a Client, Project and Task; record and stop time; create a backup; set one local preference
   and favorite; export a `.obtracker` archive.
3. Install the newer package over the existing installation without removing app data.
4. Confirm the worker, hierarchy, time entry, preferences, favorite and backup history remain.
5. Start and stop a timer, close the window to tray, reopen it from the tray, then explicitly quit
   and relaunch the installed app.
6. Restore the backup and confirm the expected records return. Select a deliberately invalid or
   damaged backup and confirm it is rejected without changing current records.
7. Import the exported `.obtracker` archive into a clean test profile from the first-run onboarding
   screen, before creating a local Worker. Confirm the imported Worker and shared records appear,
   then import it again and confirm the duplicate is harmless. Confirm settings and favorites are
   not transferred.
8. Disconnect the network during the tracking, backup, restore and interchange checks. The installed
   product must not require a connection.
9. With the packaged app registered for `.obtracker`, open an archive from the file manager while
   OB-Tracker is closed. Confirm the app starts and shows the ordinary validated preview. Cancel
   once and confirm no records changed; repeat and import. Then open another archive while
   OB-Tracker is already running: it must focus the existing instance, ask for confirmation and
   refresh the visible data after import. A damaged archive must be rejected without changing data.

Do not simulate interruption by editing a live database or restore marker manually. Recovery from an
interrupted restore is covered by the local SQLite integration tests; record a separate native
recovery test only when a supported, controlled fixture exists.

## Platform evidence

| Platform              | Install | Upgrade/data retained | Tracking + tray | Backup/restore | Interchange | File association | Offline | Evidence / notes |
| --------------------- | ------- | --------------------- | --------------- | -------------- | ----------- | ---------------- | ------- | ---------------- |
| Windows x64 / NSIS    | pending | pending               | pending         | pending        | pending     | pending          | pending |                  |
| macOS universal / DMG | pending | pending               | pending         | pending        | pending     | pending          | pending |                  |
| Linux x64 / AppImage  | pending | pending               | pending         | pending        | pending     | pending          | pending |                  |
| Linux x64 / Debian    | pending | pending               | pending         | pending        | pending     | pending          | pending |                  |

For every row, include test date, OS/build, architecture, source version, candidate version,
installer filename and SHA-256. Attach screenshots or concise logs for install/upgrade and each app
flow. AppImage and Debian are separate distribution targets and both need a smoke pass.

## Current local artifact evidence

- macOS universal DMG built locally from the OS file-association branch; it includes `.obtracker`
  registration and the single-instance import routing.
- Artifact: `apps/desktop/release/OB-Tracker-0.2.0-mac-universal.dmg` (236 MiB, generated
  2026-11-29).
- `hdiutil verify apps/desktop/release/OB-Tracker-0.2.0-mac-universal.dmg` passed.
- SHA-256: `14005333abea8bc2fc853b012d20beae3be3f3c922309b9a95ee34202577f139`.
- The artifact has not been installed or opened. It is unsigned and is not evidence of an upgrade,
  file-association behavior or runtime acceptance.
- Windows NSIS, Linux AppImage and Debian installation/upgrade runs remain pending on those OSes.

## Limitations

The official packaging workflow builds the Windows, macOS and Linux installers on matching GitHub
hosted runners, but it does not install or exercise them. Workflow success alone cannot close 6.2.
Signing and notarization are a separate release readiness concern tracked by 6.3.
