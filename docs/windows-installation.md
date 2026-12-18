# Windows Desktop Installation

## Status

This is a development-preview build, not a production-ready POS release. Electron startup, first-run setup, authenticated backup/printer-enumeration IPC, SQLite snapshot integrity, restore-service behavior, print-option validation, and settings API have automated tests. Physical printer output, the full interactive restore/recovery workflow, clean-machine install/update/uninstall, and complete daily-sales workflows are not verified. Do not use it as the sole system for real business records.

The current x64 installer is generated at `dist/POS-Setup-x64.exe`. It is unsigned. Windows SmartScreen may warn that the publisher is unknown; do not bypass the warning unless you trust the origin and have independently verified the installer. Production distribution should use a verified publisher identity and an Authenticode code-signing certificate.

## Requirements

- Windows 10 or 11, x64.
- No separately installed Node.js, MySQL, or browser is needed by the packaged app.
- The installer has not yet been validated on a clean Windows machine.

## Install and first launch

1. Run `POS-Setup-x64.exe` and choose the per-user installation directory.
2. Launch **POS** from the Start Menu or Desktop shortcut.
3. On first run, create the shop profile and administrator account. Use a unique password; no production credentials are bundled.
4. Sign in with the administrator account created during setup.

## Data location and removal

Application data is kept separately from the installation directory at `%APPDATA%\POS\`:

- `data\pos.sqlite` — business database.
- `backups\` — verified directory backups containing the SQLite database, settings, and uploads.
- `uploads\` — persistent product uploads, included in backups.
- `logs\` — application logs.
- `settings.json` — local window state, backup preferences, destination, and schedule state.
- `jwt-secret.bin` — generated JWT secret encrypted with Windows secure storage.

The installer is configured not to remove `%APPDATA%\POS` during uninstall or updates. This behavior is configured but has not been validated by an actual installer/uninstaller test. Back up important files before changing or uninstalling a preview build.

## Settings and backups

Sign in as an administrator and open **Settings** to update shop/receipt details, create a manual backup, choose a backup folder, configure automatic daily backups and retention, or restore a verified backup. Daily backup is enabled by default and stores one backup per local calendar day in `%APPDATA%\POS\backups`; the default retention is 30 days. The app checks for a missed daily backup at startup and while running.

Backups use SQLite's online backup API and include the database, `settings.json`, and uploaded files. The generated JWT secret is intentionally excluded and remains on the current installation during restore. Windows backup directories have an ACL granting access to the current user; choose an NTFS destination. FAT/exFAT or other destinations that cannot apply Windows ACLs are unsupported and backup creation will report an error. Restore asks for confirmation, creates a safety backup, validates schema compatibility and integrity, and attempts recovery if replacement or restart fails. The restore implementation has service-level tests, but a full interactive restore, power-loss recovery, external-drive restore, and retention over real user backups have not yet been release-tested. Keep independent copies of critical backups.

The printer controls enumerate Windows-installed printers and save separate invoice/label printer names. Invoice reprints and barcode labels use Electron's native print API and the existing 58mm/80mm receipt and label presets. Manual printing opens the native print dialog; automatic reprints request silent printing. Printer driver behavior, media calibration, test prints, and physical scanner/printer hardware are unverified.

## Building from source

See the [desktop development commands in the README](../README.md#windows-desktop-development). Desktop development uses Node.js 22.12+; the existing MySQL web edition continues to support its declared Node.js 20+ requirement.
