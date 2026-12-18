# Windows Desktop Migration Plan

## Current audit

- The application has an Express 5 API and serves its existing static HTML/JavaScript interface from `public/`.
- Database access is directly embedded in route handlers through `mysql2/promise`; there is no repository/data-access abstraction. Checkout, voiding, and stock adjustment depend on MySQL transactions and `SELECT ... FOR UPDATE`.
- MySQL-specific operations include `NOW()`, `CURDATE()`, date arithmetic and formatting, `INSERT IGNORE`, array expansion for `IN (?)`, and MySQL bulk `VALUES ?` inserts. Reports also depend on MySQL date expressions.
- Prices are currently MySQL `DECIMAL(12,2)` but are read as JavaScript numbers. Checkout arithmetic uses integer cents in memory; several reports and inventory-value expressions still aggregate decimal values in SQL.
- The existing schema covers users/roles, categories, single-SKU products, sales/line items, stock movements, and expenses. It does not contain clothing size/color variants or persistent shop/printer settings.
- Barcode generation/scanning and invoice/label layouts already exist. JsBarcode is served from installed local dependencies and the frontend HTML/JavaScript does not reference remote CDN or font URLs.
- Desktop authentication uses bcryptjs and JWT with role checks and token-version invalidation. Electron creates the JWT secret and protects it with Windows `safeStorage`; web-edition configuration remains environment-based.
- The MySQL web edition uses browser printing. The desktop branch now adds printer enumeration, separate invoice/label printer settings, native Electron print actions, and a test-print page; physical-device output remains unverified.
- Browser `localStorage` currently holds authentication state, the in-progress cart, and print preferences. It is not the authoritative store for completed business records.
- The automated Node test suite covers SQLite setup/migrations, API setup/auth/RBAC, catalog and commerce workflows, exact-money reports, MySQL importer behavior with a mock source, backup integrity/restore rollback, printer option authorization, and desktop persistence. Installed-app smoke runs additionally exercise first-run, restart/login, local backup, and the startup recovery marker.

## Implementation checklist

### Phase 1 — SQLite foundation (complete)

- [x] Add a versioned SQLite schema that preserves the currently represented entities and relationships.
- [x] Store monetary amounts as integer minor units; preserve percentage inputs using documented scaled integers.
- [x] Enable foreign keys, WAL, full synchronous durability, and a busy timeout.
- [x] Add repeatable migrations and database integrity/transaction tests.
- [x] Keep SQLite initialization isolated; the existing MySQL startup/API path remains the default.
- [x] Verify `better-sqlite3@12.11.1` declares support for Node 20, 22, 23, 24, 25, and 26; installation and test execution passed on Node 22.20.0.

Verification run for this phase:

- `npm install` — completed; npm reported 0 vulnerabilities.
- `npm test` — 2 tests passed.
- `npm run build` — passed; Browserslist emitted an outdated `caniuse-lite` advisory.
- `git diff --check` — passed; Git emitted only line-ending normalization warnings for the JSON files.

Changed files: `package.json`, `package-lock.json`, `database/migrations/sqlite/001_initial.sql`, `server/database/sqlite.js`, `test/sqlite-database.test.js`, `README.md`, and this document.

### Phase 2 — SQLite API and transaction parity (in progress)

- [ ] Introduce shared database interfaces/repositories to avoid parallel business logic while retaining MySQL web mode.
- [x] Add a complete SQLite-specific desktop API route set for authentication, setup, settings reads, users, categories, products, stock, sales, expenses, and reports.
- [x] Keep the original MySQL server and route set unchanged.
- [x] Preserve role checks for catalog, inventory, sales, expense, report, and user-management operations in the SQLite desktop API.
- [x] Implement the isolated SQLite commerce service for exact-cent checkout, stock adjustments, sale voiding, and stock restoration as atomic transactions.
- [x] Add focused tests for transaction rollback, duplicate product cart lines, amount rounding, stock movements, and one-time voiding.
- [x] Connect catalog, checkout, stock adjustment, sale history, invoice retrieval, and sale voiding to authenticated SQLite HTTP routes.
- [x] Add isolated API integration coverage for first-run, RBAC, product CRUD/lookup, checkout, stock updates, and sale void.
- [x] Implement a separate SQLite desktop Express app factory with loopback host/origin checks, health, local static assets, setup status, authentication, password changes, and settings reads.
- [x] Port expense, reports, and user-management endpoints.
- [ ] Expand contract tests to every edge case and full parity response shape; hardware and UI workflows remain unverified.

### Phase 3 — Data migration (implementation complete; live-source validation pending)

- [x] Build an opt-in MySQL-to-SQLite importer with source/destination validation, exact monetary conversion, ID preservation, and rollback-safe reporting.
- [x] Import all currently represented business tables in foreign-key order, preserve IDs and timestamps, validate record counts, integer-cent totals, and SQLite integrity.
- [x] Prevent repeat import of a source fingerprint and reject a non-empty destination; import changes are transactional and failed imports roll back.
- [x] Add an explicit CLI requiring a destination path and `--confirm-read-only-source`; source connection uses a read-only transaction and never writes to MySQL.
- [x] Add mock-source tests for successful import, exact financial totals, duplicate prevention, and rollback.
- [ ] Validate against an isolated real MySQL fixture and verify migrated report parity. No MySQL server or authorized staging database was available; no existing database was accessed.

Verification run for this phase:

- `npm test` — 9 tests passed, including mocked import success, exact cent totals, duplicate prevention, and rollback.
- `npm run db:migrate:mysql -- --help` — passed; usage is displayed without connecting to a database.
- `npm run build` — passed; Browserslist emitted an outdated `caniuse-lite` advisory.
- `git diff --check` — passed.

CLI source connection settings use `MYSQL_HOST`, `MYSQL_PORT`, `MYSQL_USER`, `MYSQL_PASSWORD`, and `MYSQL_DATABASE`. Optional shop settings use `SHOP_*`, `CURRENCY_SYMBOL`, `CURRENCY_CODE`, `DEFAULT_TAX_RATE`, `RECEIPT_WIDTH`, and `RECEIPT_FOOTER`. Run only against an isolated source and a new destination, for example:

```powershell
$env:MYSQL_HOST = "127.0.0.1"
$env:MYSQL_USER = "read_only_migration_user"
$env:MYSQL_PASSWORD = "<secret>"
$env:MYSQL_DATABASE = "pos_staging"
npm run db:migrate:mysql -- --to "C:\POS\migration-test.sqlite" --confirm-read-only-source
```

Changed files: `database/migrations/sqlite/004_import_runs.sql`, `server/database/mysql-to-sqlite.js`, `server/scripts/migrate-mysql-to-sqlite.js`, `test/mysql-to-sqlite.test.js`, and `test/sqlite-database.test.js`.

Verification run for the current API slice:

- `npm test` — 9 tests passed (SQLite initialization/migration, importer, commerce transactions, setup/auth HTTP behavior, product/category CRUD, lookup and cashier cost-price hiding, checkout, sale void, stock adjustment/history, expense listing/creation, report endpoints, user creation/self-protection, host/origin validation).
- `npm run build` — passed; Browserslist emitted an outdated `caniuse-lite` advisory.
- `git diff --check` — passed.

Changed files: `server/database/sqlite-admin-routes.js`, `server/database/sqlite-report-routes.js`, `server/desktop-app.js`, `test/desktop-app.test.js`, and the implementation checklist.

The desktop app factory is not yet selected by an Electron runtime. The desktop route code currently has separate SQLite and MySQL implementations; shared data-access abstraction and comprehensive contract parity tests remain outstanding.

### Phase 4 — Electron and first-run (runtime implemented)

- [x] Add an Electron main process and narrow preload API with context isolation, sandboxing, disabled renderer Node integration, restricted navigation, and single-instance enforcement.
- [x] Start Express on loopback with an ephemeral port, validate host/origin, await health readiness, and stop it cleanly.
- [x] Store the SQLite file, settings, uploads, logs, and backups directories under `%APPDATA%\POS`; protect the generated JWT secret with Windows `safeStorage` and persist window bounds outside the install directory.
- [x] Add first-run shop/admin setup with no default production credentials and persist initial settings in SQLite.
- [x] Add administrator-only shop/receipt settings updates and a local Settings page.
- [x] Add native menus, window state, startup error dialogs, and graceful backend/database shutdown.
- [x] Add isolated API and real Electron window/preload smoke tests.

### Phase 5 — Offline desktop services (in progress)

- [x] Bundle the existing frontend assets and verify packaged CSS and barcode JavaScript through the local API; network-adapter-disabled testing remains outstanding.
- [x] Add consistent SQLite online backups containing database, settings, and uploads; exclude the encrypted application JWT secret.
- [x] Add current-user Windows ACLs, SHA-256 manifests, database integrity/schema verification, and compatibility checks before restore.
- [x] Add admin-gated manual backup and restore IPC, native folder selection, confirmation, pre-restore safety backup, transactional replacement/rollback, and startup recovery markers.
- [x] Add daily backup scheduling with startup checks, configurable destination, and configurable retention (default 30 days).
- [x] Add a Settings UI for shop/receipt settings and backup controls.
- [x] Test backup snapshot verification, modified-file rejection, path traversal rejection, retention, restore round-trip, secret preservation, settings API validation, and packaged Electron backup IPC.
- [x] Add native installed-printer enumeration, separate saved invoice/label destinations, native print preview/dialog, silent invoice reprint, test-print page, receipt/label media sizing, and custom label dimensions.
- [x] Add focused tests for printer/role selection, unavailable devices, dimensions, and Electron print option shapes.
- [ ] Validate physical printer output, driver media sizes, USB HID scanner behavior, and silent-print handling on retail hardware.
- [x] Simulate interrupted restore startup using an isolated installed-app profile; verify safety-snapshot recovery, marker/staging cleanup, preserved business data, and SQLite integrity.
- [x] Force a staged restore replacement failure and verify rollback restores the active database, settings, and uploads.
- [ ] Exercise the complete interactive restore UI, external-drive restore, automatic daily schedule, and retention against real user backup directories.
- [ ] Address product variants only if added as an explicitly scoped feature; the current web schema has no size/color model.

### Phase 6 — Windows distribution and release verification (installer generated; release verification in progress)

- [x] Configure electron-builder and NSIS for Windows x64, icon, product/application ID, shortcuts, configurable installation path, and data-preserving uninstall.
- [x] Select Electron 42.11.18 because `better-sqlite3@12.11.1` publishes the matching Windows x64 Electron ABI 146 binary; verify and package that prebuilt binary without requiring Visual Studio on the build host.
- [x] Build the unpacked Windows x64 application and execute the isolated Electron window/preload smoke test.
- [x] Generate the final `dist/POS-Setup-x64.exe` with electron-builder and NSIS after fixing packaged printer enumeration; build-time smoke test launches the packaged app and checks first-run, offline login, authenticated printer enumeration, backup IPC, secure preload, and the external-request blocker.
- [x] Install the final installer to a separate isolated directory and run three smoke repetitions with the child `PATH` restricted to `System32`; first-run, login, backup, and the external-request check passed in all three.
- [ ] Resolve intermittent printer-list IPC delivery in the installed application. The Windows query returned four printers in each repetition, but only one renderer response arrived; two smoke runs timed out.
- [x] Install the 1.0.0 installer on the current Windows host into an isolated location; launch the packaged app with its process `PATH` restricted to `System32`; verify first-run, restart/login, and local backup.
- [x] Upgrade the isolated install from 1.0.0 to 1.0.1; verify the SQLite file is unchanged before launch, then launch and confirm sign-in/data persistence.
- [x] Uninstall and reinstall 1.0.1; verify the isolated database hash survives both operations and the app can still start.
- [ ] Repeat upgrade, uninstall, and reinstall using the final rebuilt installer bytes. The earlier lifecycle checks used the prior 1.0.1 build; the final build received a fresh isolated install and packaged smoke test.
- [ ] Repeat install/update/uninstall on a clean Windows 10/11 machine without Node.js, MySQL, or internet access. This host had Node.js installed; MySQL and Docker were unavailable.
- [x] Run automated API workflows for setup, RBAC, product/category CRUD, checkout/stock deduction, transaction rollback, sale void/stock restoration, expenses, reports, and importer rollback.
- [x] Document that physical printer/scanner acceptance and the SmartScreen prompt were not verified; record the final installer as unsigned.
- [x] Run the full automated suite after final changes (`npm test`: 22/22 passed) and review production and build-time dependency advisories.
- [x] In Electron smoke mode, block all HTTP/HTTPS/WebSocket requests except the app's loopback origin; no external requests were observed during setup, login, printer enumeration, or backup.
- [ ] Disable network adapters and verify the full interactive application with all adapters offline. This was not attempted on the shared validation host.

The desktop developer workflow targets Node.js 22.12+ (the Electron package requirement); the existing web edition continues to declare Node.js 20+ support. The Electron native-module rebuild script downloads the release-published Electron ABI binary, and `npm run desktop:restore-native` restores the Node.js ABI for running the existing Node test suite.

Verification run for the final Electron/runtime and packaging milestone:

- `npm test` — 22 tests passed after final changes, including backup/restore rollback, desktop backend persistence, mocked MySQL import, exact-money commerce, transaction rollback, and printer discovery timeout handling.
- `npm run build` — passed. Tailwind emitted the existing outdated `caniuse-lite` advisory.
- `npm run desktop:smoke` — passed with Electron 42.11.18 and `better-sqlite3` ABI 146; verified first-run setup, offline login, printer enumeration IPC, authenticated backup IPC, secure preload, and encrypted-secret handling.
- `npm run desktop:dist` — passed after final printer discovery changes; electron-builder launched the packaged app and verified setup, login, printer enumeration, backup, and no external network requests.
- Final installer: `dist/POS-Setup-x64.exe`, 115,254,659 bytes; SHA-256 `8D2F9ED3FEE9E9CBD0A9299ADF66AA20C2AB4BB266D7077D9C176F24EA9437A2`. The final artifact was installed to a separate isolated directory (NSIS exit code 0) and its installed executable ran three smoke repetitions with its child `PATH` restricted to `System32`. Setup, login, backup, and the external-request check passed in all three; printer-list IPC returned once and timed out twice.
- `npm audit --omit=dev` — 0 production dependency vulnerabilities. Full `npm audit` reports 13 build-tool dependency advisories (12 moderate, 1 high); the available forced fix downgrades `electron-builder` to 24.13.3, so no incompatible major downgrade was applied. Build-chain risk remains.
- `Get-AuthenticodeSignature dist\POS-Setup-x64.exe` — `NotSigned`; no signing certificate or publisher identity was available.
- `git diff --check` — passed.

The generated installer is unsigned (`Get-AuthenticodeSignature` previously reported `NotSigned`); no publisher identity or signing certificate was provided. The local smoke test is not a clean-machine installation/update/uninstall test. Windows `safeStorage` protects the generated JWT secret at rest. Manual/daily backup and restore, printer enumeration/printing, and editable shop settings are implemented, but interactive restore recovery, physical printer/scanner behavior, real MySQL fixture migration, and clean-machine update/uninstall remain unverified.

Earlier release lifecycle validation on the current Windows host:

- NSIS install, upgrade from 1.0.0 to 1.0.1, uninstall, and reinstall were performed in a unique temporary install/profile. The application executable launched after each install and its restricted child `PATH` contained only `System32`; no Node.js or MySQL executable was available to the app.
- The installed app completed first-run setup, subsequent authentication, and local backup creation. A seeded isolated business-category record and the encrypted-secret file remained after upgrade/uninstall/reinstall.
- A simulated interrupted restore on the installed 1.0.1 app recovered its pre-restore safety backup at startup; the interrupted record and marker were removed and `PRAGMA integrity_check` returned `ok`.
- This is not a clean OS test or a test with Windows network adapters disabled. MySQL client/server and Docker were unavailable, so only the importer mock-source suite was run.
- These lifecycle checks predate the final printer discovery implementation. The final rebuilt installer was separately installed and smoke-launched, but its upgrade/uninstall sequence has not been repeated.
- The final installed app's Windows CIM printer query returned four devices in all three repetitions, but only one result reached the renderer. The other two exceeded the smoke IPC deadline. Native printer enumeration is therefore not verified as reliable in the packaged UI.

## Compatibility and safety decisions

- The current MySQL web edition remains the default. The SQLite schema and API are used only by the separate Electron desktop runtime.
- No existing MySQL database is automatically imported, reset, or deleted. Import must be an explicit user-triggered operation.
- SQLite stores currency in integer minor units. Percentage values use integer hundredths of a percentage point so a value such as `7.25%` is represented exactly; route conversion and rounding policy must be migrated and tested before enabling SQLite checkout.
- Installer generation and a fresh isolated installation are verified, but production readiness, full network-disabled operation, a real MySQL-source migration, clean-machine lifecycle behavior, and hardware support are not claimed until the remaining checklist items have been implemented and verified.
