<div align="center">

  <img src="landing/og-image.png" alt="POS / retail — Every sale. Every item. In control." width="100%" />

  # POS & Inventory Management System

  **Every sale. Every item. In control.**

  A local-first retail point of sale and inventory management system for Windows, with a separately maintained MySQL web edition.

  [![Windows](https://img.shields.io/badge/Windows-10%20%2F%2011-0078D4?style=flat-square&logo=windows)](https://github.com/minhajsiam006/POS/releases)
  [![Electron](https://img.shields.io/badge/Electron-Desktop-47848F?style=flat-square&logo=electron&logoColor=white)](https://www.electronjs.org/)
  [![Node.js](https://img.shields.io/badge/Node.js-Backend-339933?style=flat-square&logo=nodedotjs&logoColor=white)](https://nodejs.org/)
  [![SQLite](https://img.shields.io/badge/SQLite-Local%20Database-003B57?style=flat-square&logo=sqlite&logoColor=white)](https://www.sqlite.org/)
  [![MySQL](https://img.shields.io/badge/MySQL-Web%20Edition-4479A1?style=flat-square&logo=mysql&logoColor=white)](https://www.mysql.com/)
  [![Tailwind CSS](https://img.shields.io/badge/Tailwind%20CSS-UI-06B6D4?style=flat-square&logo=tailwindcss&logoColor=white)](https://tailwindcss.com/)

  [![Visit website](https://img.shields.io/badge/VISIT_WEBSITE-164B39?style=for-the-badge&logo=netlify&logoColor=white)](https://pos-ib3m.netlify.app/)
  [![Download Windows build](https://img.shields.io/badge/WINDOWS_RELEASES-0078D4?style=for-the-badge&logo=windows&logoColor=white)](https://github.com/minhajsiam006/POS/releases)
  [![Installation guide](https://img.shields.io/badge/INSTALLATION_GUIDE-333333?style=for-the-badge&logo=readthedocs&logoColor=white)](POS-Windows-Installation-Guide-EN.pdf)

  [Overview](#overview) · [Features](#features) · [Installation](#windows-installation) · [Development](#development) · [Architecture](#architecture) · [Developer](#developer)

</div>

---

## Overview

POS is designed for independent retail stores, with a particular focus on clothing and variant-based inventory. It brings product management, barcode workflows, checkout, stock movements, expense tracking and sales reporting into one application.

| Windows Desktop Edition | Web Edition |
| :--- | :--- |
| Electron + Express | Node.js + Express |
| Embedded SQLite database | MySQL 8 / InnoDB |
| Local data and installed Windows printers | Hosted or locally managed server |
| Packaged x64 installer | Browser-based application |
| Internet-independent architecture | Server and database connectivity required |

> [!IMPORTANT]
> **Desktop release status:** The Windows edition is under release validation. A packaged installer was successfully generated and installed in the reported development environment. Printer enumeration was intermittent, and physical printer/scanner testing, a clean Windows install, network-disabled operation, final upgrade/uninstall behavior and migration from a real isolated MySQL instance were not fully verified in the last detailed report. Review the current [release notes](docs/release-notes.md) before relying on it for live business records.

## Features

| Feature | Description |
| :--- | :--- |
| **Point of Sale** | Barcode-assisted checkout, cart management, discounts, tax settings, payment records and receipt reprinting. |
| **Product & Inventory** | Product categories, SKUs, barcodes, clothing sizes and colors, stock quantities, reorder levels and movement history. |
| **Transactional Stock Control** | Inventory deductions, adjustments and sale voiding linked to database transactions. |
| **Barcode & Label Printing** | JsBarcode-based EAN-13 and CODE128 generation, label layouts and support for Windows-installed printers. |
| **Thermal Receipts** | Receipt layouts for 58mm and 80mm paper, native desktop print integration and printer selection. |
| **Expenses & Reports** | Expense categorization, sales summaries, gross profit, financial reporting and top-product insights. |
| **Authentication & Permissions** | JWT-based authentication, hashed passwords and administrator, cashier and stock manager roles. |
| **Backup & Restore** | Local database backups, retention management, integrity validation and a safety backup before restore. |
| **Local-first Desktop** | Embedded SQLite data storage, first-run setup and a standalone Windows runtime. |

Hardware compatibility varies by device and driver. Verify actual printing and scanning with sample transactions before daily use.

## Product Website

[**pos-ib3m.netlify.app**](https://pos-ib3m.netlify.app/) is the public product landing page. It provides an animated product overview, feature walkthrough and access to the Windows distribution information.

The landing page is a standalone static site in the `landing/` directory. It is separate from the operational POS application and does not expose its database or business records.

## Windows Installation

### System requirements

- Windows 10 or Windows 11, 64-bit (target platform).
- An appropriate Windows driver for your receipt or label printer, if printing is required.
- A USB keyboard-emulation barcode scanner (optional).

No separate Node.js or MySQL server should be needed for the packaged desktop edition.

### Install

1. Open [GitHub Releases](https://github.com/minhajsiam006/POS/releases) and obtain the available Windows installer, `POS-Setup-x64.exe`.
2. Read the corresponding release notes and verify that the download came from a trusted source.
3. Run the installer and follow the installation wizard.
4. Launch POS and complete first-run setup to configure your shop and administrator account.
5. Connect the printers and scanner, configure the settings, and verify a test checkout, backup and restore.

> [!NOTE]
> The previously reported installer was unsigned. Windows may display a security warning. Verify the source and the release's SHA-256 checksum before running it. Never disable Windows security protections to install software.

**Illustrated instructions:** [Windows Installation Guide (PDF)](POS-Windows-Installation-Guide-EN.pdf)

**Detailed acceptance testing:** [Windows installation and hardware guide](docs/windows-installation.md)

## Architecture

The application uses a shared web interface and business logic, with database-specific paths for desktop and web operation.

```mermaid
flowchart TD
    A[Retail user] --> B[POS interface]
    B --> C[Express API and business services]
    C --> D{Application edition}
    D -->|Desktop| E[SQLite local database]
    D -->|Web| F[MySQL database]
    E --> G[Local backup and restore]
    B --> H[Barcode scanner and printing]
    I[Static landing page] --> J[Windows release distribution]
```

### Technology stack

| Layer | Technology |
| :--- | :--- |
| Desktop runtime | Electron |
| Application server | Node.js, Express |
| Desktop storage | SQLite |
| Web storage | MySQL 8 (InnoDB), mysql2 |
| Frontend | HTML, Vanilla JavaScript, Tailwind CSS |
| Authentication | JWT, bcryptjs |
| Barcode generation | JsBarcode |
| Installer | electron-builder, NSIS |
| Landing page | HTML, CSS, JavaScript, Netlify |

## Project Structure

```text
POS/
├── database/           # Database schema and migration files
├── deploy/             # Web server deployment and backup resources
├── desktop/            # Electron desktop integration
├── docs/               # Migration checklist, release notes and installation
├── landing/            # Product landing page and social preview image
│   ├── index.html
│   └── og-image.png
├── public/             # POS frontend, styles, JavaScript and receipt views
├── server/             # Express API, business logic and database access
├── src/styles/         # Tailwind CSS source
├── test/               # Automated tests
├── .env.example        # Environment variable template
├── ecosystem.config.js # PM2 configuration for the web edition
├── package.json
├── package-lock.json
├── tailwind.config.js
└── README.md
```

## Development

The commands below refer to the desktop development branch shown in the repository. Use an isolated test database, and do not run tests or imports against production data.

### Clone the repository

```bash
git clone -b desktop-offline https://github.com/minhajsiam006/POS.git
cd POS
npm ci
```

Use a supported Node.js runtime: Node.js 22 or later for the desktop development tooling, and MySQL 8 plus the supported Node.js version for the web edition. Check `package.json` for the current dependency and engine requirements.

### Windows Desktop Edition

On a Windows development machine:

```bash
# Launch the desktop application in development mode
npm run desktop:dev

# Verify the packaged application startup and local workflows
npm run desktop:smoke

# Build the unpacked Windows application
npm run desktop:build

# Build the Windows x64 NSIS installer
npm run desktop:dist
```

Expected installer output:

```text
dist/POS-Setup-x64.exe
```

Run the automated test suite and frontend build:

```bash
npm test
npm run build
```

Electron and the system Node.js runtime may require different SQLite native-module ABIs. Follow the repository's current desktop development instructions; if the Electron native binary has been prepared, the documented `npm run desktop:restore-native` command restores the Node-compatible binary before Node-based testing.

### MySQL Web Edition

The original MySQL web path remains available. To run it locally, install Node.js and MySQL and create an isolated database and authorized user.

```bash
npm ci
npm run build
```

Copy `.env.example` to `.env` and supply your local database credentials, a unique high-entropy JWT secret, and the required shop and initial administrator settings.

On Windows PowerShell:

```powershell
Copy-Item .env.example .env
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

Initialize the new database and start the application:

```bash
npm run db:init
npm run dev
```

Open the port reported by the server (the default web configuration has used `http://localhost:3000`).

For production web hosting, configure a secure MySQL connection, environment secrets, HTTPS, process management and database backups. The `deploy/` directory and `ecosystem.config.js` contain deployment resources; adapt them to your environment. Do not commit real `.env` files or credentials.

### MySQL-to-SQLite Import

The desktop branch includes a guarded, read-only-source importer. Use it against a test source first and follow the migration documentation. Never overwrite an existing business database or use the importer against production data until source/target validation and recovery plans are complete.

See [desktop migration checklist](docs/desktop-migration.md).

## Landing Page Deployment

The product website is a static landing page hosted on Netlify from this same repository.

| Netlify setting | Value |
| :--- | :--- |
| Production branch | `desktop-offline` (or the branch containing the current landing page) |
| Base directory | `landing` |
| Build command | Leave empty |
| Publish directory | `.` |

Keep the website's Open Graph image and absolute metadata URLs correct for the public domain. The installer itself should be published as a release asset; configure the landing page's installer URL to point to the intended version.

Netlify updates the **landing page** when the connected branch receives changes. Desktop software updates require a newly built, verified installer and a release; Git pushes alone do not update an installed Windows app.

## Data & Security

- Keep application data and backups outside the installation directory.
- Store backup copies on a separate protected drive and periodically test restoration.
- Each offline PC has its own database; separate installations do not automatically synchronize.
- Use unique administrator passwords and role-based access.
- Do not commit database files, customer records, passwords, API keys or other secrets.
- Verify stock movements and financial totals after imports, restores or upgrades.

## Documentation

| Resource | Purpose |
| :--- | :--- |
| [Windows installation guide (PDF)](POS-Windows-Installation-Guide-EN.pdf) | Illustrated end-user installation walkthrough |
| [Windows installation and acceptance](docs/windows-installation.md) | Environment setup, hardware tests and operational checks |
| [Desktop migration checklist](docs/desktop-migration.md) | Migration progress, verification and remaining blockers |
| [Release notes](docs/release-notes.md) | Build details, known limitations and release status |
| [GitHub Releases](https://github.com/minhajsiam006/POS/releases) | Published installer assets and version history |
| [GitHub Issues](https://github.com/minhajsiam006/POS/issues) | Bug reporting and improvement suggestions |

## Feedback & Support

When reporting an issue, include the application version, Windows version, steps to reproduce and any relevant error message. Remove passwords, tokens and private business data from screenshots and logs.

[Create an issue](https://github.com/minhajsiam006/POS/issues/new)

## Developer

<div align="center">

### Designed & Developed by

**Minhajur Rahman Siam**

[![GitHub](https://img.shields.io/badge/GitHub-@minhajsiam006-181717?style=for-the-badge&logo=github&logoColor=white)](https://github.com/minhajsiam006)

© 2026 Minhajur Rahman Siam.

</div>

> Licensing: Consult any license or distribution terms included in the repository. Public visibility by itself does not grant permission to redistribute or reuse the software.

---

<div align="center">

**POS / retail** · [Product Website](https://pos-ib3m.netlify.app/) · [Releases](https://github.com/minhajsiam006/POS/releases)

</div>
