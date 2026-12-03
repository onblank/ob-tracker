# Native build assets

`tray-icon.png` uses the OB-Tracker timepiece mark in the onBlank palette for Windows and Linux.
macOS uses transparent monochrome `tray-icon-template.png` and `tray-icon-template@2x.png`
assets as a native menu-bar template image. Regenerate those two files with
`pnpm --filter @obt/desktop generate:tray-template`; Electron marks the image as a template on
macOS so the system controls its appearance in light and dark menu bars.

`icon.png`, `icon.ico` and `icon.icns` remain placeholders using the onBlank palette. Replace them
with approved OB-Tracker artwork before an official branded release while keeping the same filenames
and required platform formats. `electron-builder.yml` already points to these paths.
