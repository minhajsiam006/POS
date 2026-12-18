# POS Windows Desktop Preview — 1.0.1

## Release status

This is a Windows x64 development-preview build, not a production-ready release. The final installer was generated and installed successfully on the current Windows host, but clean-machine, disconnected-adapter, live MySQL migration, and physical hardware acceptance tests remain outstanding.

## Installer

- File: `dist/POS-Setup-x64.exe`
- Size: 115,254,659 bytes
- SHA-256: `8D2F9ED3FEE9E9CBD0A9299ADF66AA20C2AB4BB266D7077D9C176F24EA9437A2`
- Installer format: NSIS, Windows x64
- Signature: unsigned (`NotSigned`)

## Changes and fixes validated for this build

- Bounded Windows printer discovery by running the CIM query in a child process with a timeout, avoiding a possible Electron main-process stall during driver/spooler enumeration.
- Preserved native print submission, authenticated printer list IPC, distinct invoice/label printer configuration, and explicit printer error reporting.
- Retained the existing SQLite, setup/login, backup, restore, and POS implementations.

## Verification results

| Check | Result |
|---|---|
| `npm test` | Passed: 22 tests, 0 failures |
| `npm run build` | Passed; Tailwind reported outdated `caniuse-lite` data |
| `npm run desktop:smoke` | Passed: first-run, offline login, printer enumeration, backup IPC, secure preload, and no external HTTP/HTTPS/WebSocket requests observed |
| `npm run desktop:dist` | Passed; generated the installer and ran the packaged-app smoke test |
| Final installer fresh install | Passed on this Windows host; NSIS silent installer exit code 0 |
| Installed executable smoke | Three repetitions with child `PATH` restricted to `System32`; setup, login, backup, and external-request checks passed in all. Printer-list IPC returned once and timed out twice, although the OS query returned four devices each time. |
| Backup/restore | Automated snapshot, integrity, restore, rollback, and startup recovery tests passed; interrupted restore recovery also passed in an earlier isolated installed-app test |
| Production dependency audit | Passed: `npm audit --omit=dev` reported 0 vulnerabilities |
| Full dependency audit | 13 build-tool advisories remain (12 moderate, 1 high); the offered forced fix downgrades `electron-builder` to 24.13.3 and was not applied |
| Installer signature | Unsigned; no signing certificate or publisher identity was available |
| Prior install/update/uninstall/reinstall | Verified for the earlier 1.0.1 build in an isolated profile; not repeated with the final rebuilt bytes |

The smoke test blocks external requests from the renderer during its exercised workflow. It does not substitute for disabling all network adapters. The installer was launched on a host with Node.js installed, although the installed application smoke subprocess had `PATH` restricted to `System32`; this is not equivalent to testing on a clean Windows image. Printer enumeration IPC is intermittent in the installed app and must be fixed and revalidated before using printer selection.

## Remaining acceptance blockers

- No clean Windows 10/11 VM or machine without development tools was available.
- Windows network adapters were not disabled for a full interactive offline test.
- No MySQL server or container runtime was available for migration against a real isolated MySQL fixture; migration tests use a mock source.
- No physical receipt printer, label printer, or USB HID barcode scanner acceptance test was performed.
- The final rebuilt installer has not yet repeated upgrade, uninstall, and reinstall persistence checks.
- Printer-list IPC did not reliably deliver results to the renderer in the final installed-app repetitions; the printer selection feature is not verified for operational use.
- Build-tool dependency advisories and unsigned-installer SmartScreen warnings remain release risks.

See the [migration checklist](desktop-migration.md) and [Windows installation and manual acceptance guide](windows-installation.md) for the full verification status and hardware test procedure.
