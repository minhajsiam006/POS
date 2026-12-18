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
- `npm run build` succeeds. The new automated suite currently covers SQLite schema setup, path handling, foreign keys, exact integer money storage, integrity checks, migration repeatability, and transaction rollback. API feature and Electron tests do not exist yet.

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
- [ ] Exercise the complete interactive restore/recovery workflow, simulated process interruption, external-drive restore, automatic daily schedule, and retention against real user backup directories.
- [ ] Address product variants only if added as an explicitly scoped feature; the current web schema has no size/color model.

### Phase 6 — Windows distribution and release verification (installer generated; release verification in progress)

- [x] Configure electron-builder and NSIS for Windows x64, icon, product/application ID, shortcuts, configurable installation path, and data-preserving uninstall.
- [x] Select Electron 42.11.18 because `better-sqlite3@12.11.1` publishes the matching Windows x64 Electron ABI 146 binary; verify and package that prebuilt binary without requiring Visual Studio on the build host.
- [x] Build the unpacked Windows x64 application and execute the isolated Electron window/preload smoke test.
- [x] Generate `dist/POS-Setup-x64.exe` with electron-builder and NSIS; build-time smoke test launches the packaged app, checks the isolated first-run API, local CSS/barcode resources, and secure preload.
- [ ] Install/uninstall/update on a clean Windows 10/11 machine without Node.js, MySQL, or internet access and verify user-data retention.
- [ ] Run API/desktop workflows for setup, RBAC, CRUD, stock, checkout/rollback/void, reports, restart persistence, backup/restore, printing, and migration.
- [ ] Mark physical printer/scanner and unsigned-installer SmartScreen behavior according to tests actually performed.

The desktop developer workflow targets Node.js 22.12+ (the Electron package requirement); the existing web edition continues to declare Node.js 20+ support. The Electron native-module rebuild script downloads the release-published Electron ABI binary, and `npm run desktop:restore-native` restores the Node.js ABI for running the existing Node test suite.

Verification run for the Electron/runtime and packaging milestone:

- `npm test` — 19 tests passed, including backup/restore round-trip, retention, shop settings/RBAC, print-option authorization, database migrations, importer, and commerce transactions.
- `npm run build` — passed. Tailwind emitted only its existing outdated `caniuse-lite` advisory.
- `npm run desktop:smoke` — passed with Electron 42.11.18 and `better-sqlite3` ABI 146; verified first-run setup, local settings/printer-test assets, authenticated backup IPC, printer-enumeration IPC, secure preload, and persisted encrypted-secret handling.
- `npm run desktop:dist` — passed; generated `dist/POS-Setup-x64.exe` (115,252,665 bytes; SHA-256 `72E971733CDA1295B1BABD9FB3386EA2CBFB1A017EA52C3592F31CC8A3C93388`). Electron-builder smoke-launched the packaged app.
- `npm run build` — passed; Browserslist emitted an outdated `caniuse-lite` advisory.
- `npm audit --omit=dev` — 0 production dependency vulnerabilities. Full development dependency audit reports 13 advisories in build tooling (12 moderate, 1 high); these are not in the production dependency set.
- `git diff --check` — passed.

The generated installer is unsigned (`Get-AuthenticodeSignature` previously reported `NotSigned`); no publisher identity or signing certificate was provided. The local smoke test is not a clean-machine installation/update/uninstall test. Windows `safeStorage` protects the generated JWT secret at rest. Manual/daily backup and restore, printer enumeration/printing, and editable shop settings are implemented, but interactive restore recovery, physical printer/scanner behavior, real MySQL fixture migration, and clean-machine update/uninstall remain unverified.

## Compatibility and safety decisions

- The current MySQL web edition remains the default. The SQLite schema and API are used only by the separate Electron desktop runtime.
- No existing MySQL database is automatically imported, reset, or deleted. Import must be an explicit user-triggered operation.
- SQLite stores currency in integer minor units. Percentage values use integer hundredths of a percentage point so a value such as `7.25%` is represented exactly; route conversion and rounding policy must be migrated and tested before enabling SQLite checkout.
- Installer generation is verified, but production readiness, network-disabled operation, and hardware support are not claimed until their remaining checklist items have been implemented and verified.
