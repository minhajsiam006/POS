# Windows Desktop Installation

## Status

This is a development-preview build, not a production-ready POS release. Automated API tests cover setup/auth/RBAC, catalog and POS transactions, stock restoration, expenses, reports, importer rollback, backup integrity, restore rollback, printer-option validation, and settings authorization. On the current Windows host, the NSIS installer was installed, upgraded from 1.0.0 to 1.0.1, uninstalled, and reinstalled in an isolated temporary profile. The installed app passed first-run/restart smoke runs, a simulated startup-recovery case, and an external-request-blocked smoke run. This host is not a clean Windows image, and its network adapters were not disabled. Physical printer/scanner output and real MySQL migration are unverified. Do not use this preview as the sole system for real business records.

The final x64 installer is `dist/POS-Setup-x64.exe` (version 1.0.1, 115,254,659 bytes, SHA-256 `8D2F9ED3FEE9E9CBD0A9299ADF66AA20C2AB4BB266D7077D9C176F24EA9437A2`). It was freshly installed to an isolated directory and the installed executable completed three smoke repetitions with its child `PATH` restricted to `System32`. Setup, login, backup, and the external-request checks passed in all three; printer-list IPC timed out in two. This is not a clean-Windows-image test. The installer is unsigned. Windows SmartScreen may warn that the publisher is unknown; do not bypass the warning unless you trust the origin and have independently verified the installer. Production distribution should use a verified publisher identity and an Authenticode code-signing certificate.

## Requirements

- Windows 10 or 11, x64.
- No separately installed Node.js, MySQL, or browser is needed by the packaged app.
- Installation was tested on the current Windows host; a clean Windows 10/11 machine was unavailable.
- The packaged app was launched with its process `PATH` restricted to `System32`, so the test did not require Node.js or MySQL executables. This does not substitute for a clean-machine test.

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

The installer is configured not to remove `%APPDATA%\POS` during uninstall or updates. In an isolated test profile, the SQLite file's hash was unchanged across a 1.0.0-to-1.0.1 upgrade, uninstall, and reinstall; the app subsequently launched and authenticated using the retained profile. This does not guarantee behavior for every Windows profile, security policy, or external drive. Back up important files before changing or uninstalling a preview build.

## Settings and backups

Sign in as an administrator and open **Settings** to update shop/receipt details, create a manual backup, choose a backup folder, configure automatic daily backups and retention, or restore a verified backup. Daily backup is enabled by default and stores one backup per local calendar day in `%APPDATA%\POS\backups`; the default retention is 30 days. The app checks for a missed daily backup at startup and while running.

Backups use SQLite's online backup API and include the database, `settings.json`, and uploaded files. The generated JWT secret is intentionally excluded and remains on the current installation during restore. Windows backup directories have an ACL granting access to the current user; choose an NTFS destination. FAT/exFAT or other destinations that cannot apply Windows ACLs are unsupported and backup creation will report an error. Restore asks for confirmation, creates a safety backup, validates schema compatibility and integrity, and attempts recovery if replacement or restart fails. Service tests cover successful restore and failed-replacement rollback. An installed-app test simulated an interrupted restore marker and verified startup recovery and SQLite integrity. The interactive restore dialog, power-loss timing, external-drive restore, automatic daily scheduling, and retention across real user backups still need field validation. Keep independent copies of critical backups.

The printer controls query Windows-installed printers through a bounded, isolated Windows PowerShell process and save separate invoice/label printer names. In final installed-app testing, the OS query returned four devices consistently, but renderer IPC delivered the list only once in three runs; printer settings must therefore be considered unreliable in this build. Invoice reprints and barcode labels use Electron's native print API and the existing 58mm/80mm receipt and label presets. Manual printing opens the native print dialog; automatic reprints request silent printing. Printer driver behavior, media calibration, test prints, and physical scanner/printer hardware are unverified. Use the manual acceptance checklist below before connecting a store's operational printers or scanners.

## Manual acceptance testing: printers, scanners, and offline operation

Perform these checks on a non-production test database with a spare printer/scanner. Record Windows version, printer make/model and driver version, selected paper/label size, test date, and any calibration changes. Do not create real customer sales during acceptance testing.

### Printer setup and receipt output

1. Install the manufacturer's current Windows driver and verify that Windows can print its own test page.
2. Open **Settings** as an administrator. Confirm both devices appear in the printer list; assign separate invoice and barcode printers, save, close/reopen Settings, and confirm the selections persist.
3. Print the application test receipt and a test label. Confirm that print errors are surfaced and do not alter any sale or stock record.
4. Configure the driver for 58 mm paper, preview and print a known test sale, then repeat at 80 mm. Check store name/address, item names, quantities, totals, tax/discount, tender/change, footer, margins, clipping, and cutter behavior.
5. Reprint the same invoice from Sales. Confirm the original sale ID, payment, and stock movement counts are unchanged; printing/reprinting must not submit checkout again.
6. If silent printing is enabled for invoice reprints, verify the destination printer and paper size before testing. Confirm one physical receipt per request and record the driver-reported errors.

### Barcode label output and scanner input

1. Print one label each using the configured roll dimensions (50x25 mm, 40x30 mm, and 58x40 mm where supported) and an A4 sheet layout. Compare printed dimensions with the driver media and confirm barcodes are not clipped or scaled.
2. Scan each printed barcode into the test POS. Confirm the intended SKU/product is selected exactly once. Repeat with the scanner input focused and unfocused, rapid consecutive scans, and a manual search.
3. Verify that ordinary typing in product, quantity, and customer fields is not captured as a scanner event. If the device supports a suffix, configure Enter and confirm a scan does not submit the whole sale unexpectedly.
4. Complete one test checkout by scanner, verify exact stock reduction and sale totals, then reprint and void it. Verify stock is restored once and the movement ledger has the matching reversal.

### Offline acceptance

The automated smoke test blocks all external HTTP/HTTPS/WebSocket requests and observed no external requests during setup, login, printer enumeration, or backup. This does not prove behavior with Windows adapters disabled. On a dedicated test machine, disconnect/disable all network adapters, launch/restart the app, complete login and the workflow above, create/verify a backup, and confirm local fonts, barcode assets, CSS, and printing still work. Re-enable networking after testing and record the exact steps/results.

### Release and dependency limitations

`npm audit --omit=dev` reported zero production dependency vulnerabilities. Full `npm audit` reported 13 development/build-tool advisories (12 moderate, 1 high) in Electron packaging dependencies. `npm audit fix` offered no compatible fix; forcing it would downgrade `electron-builder` from 26.18.0 to 24.13.3. Keep release builds on a trusted isolated build host and reassess these advisories when upstream releases compatible fixes. The MySQL importer has mock-source coverage; no local MySQL server, container runtime, or clean Windows VM was available for real-source migration testing.

## Building from source

See the [desktop development commands in the README](../README.md#windows-desktop-development). Desktop development uses Node.js 22.12+; the existing MySQL web edition continues to support its declared Node.js 20+ requirement.
