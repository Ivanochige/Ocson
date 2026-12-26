# Ocson

**Ocson** is a responsive, auditable financial management application for microfinance and financial services institutions, built on Firebase and hosted on GitHub Pages.

- Currency: **UGX** (integer whole-shilling representation)
- Time zone: **Africa/Kampala** · Date format: **DD/MM/YYYY**
- Frontend: HTML5, CSS3, vanilla JavaScript ES6+, Firebase JS SDK, Chart.js, jsPDF, PWA
- Backend: Firebase Cloud Functions (2nd gen) — sole authority for privileged business operations
- Database: **Firebase Firestore only** (no Google Sheets, no Apps Script database/backend)
- Auth: Firebase Authentication · Files: Firebase Cloud Storage

Until the official OCSON logo is uploaded in System Settings, a clean text-based **OCSON** identity is displayed. No replacement logo is invented.

## Current status

**Phases 1–9 (Foundation through Local QA & Security Hardening) implemented and locally verified: 70 passing tests (plus 1 emulator suite skipped locally), 122 Cloud Functions callables, 18 HTML pages with zero browser console errors on local smoke.** Phase 10 deployment scaffolding (GitHub Pages workflow, backup utility and operations runbook) is prepared but **not deployed** — no Firebase project, credentials or live deployment have been configured or verified. See `docs/PROGRESS.md` and `docs/QA_SECURITY_CHECKLIST.md`.

## Quick local preview

```powershell
python -m http.server 8790 --bind 127.0.0.1
```

Open <http://127.0.0.1:8790/login.html>. Without Firebase configuration, a clear setup banner is shown; no demonstration or fabricated financial figures are displayed.

## First-time setup (summary)

1. Create a Firebase project with Authentication (Email/Password), Firestore, Storage, Cloud Functions (Blaze plan typically required), and App Check.
2. Fill in the **public** web config in `js/firebase-config.js` and set `.firebaserc` project ID.
3. Deploy rules, indexes and functions: `firebase deploy --only firestore:rules,firestore:indexes,storage,functions`
4. Run the secure first-administrator bootstrap script (see `docs/INSTALLATION.md`).
5. Deploy the frontend to GitHub Pages (see `docs/DEPLOYMENT.md`).

## Tests

```powershell
node --test tests/*.test.js
python scripts/verify_links.py
```

## Documentation

- `docs/INSTALLATION.md` — Firebase setup, first admin, local emulator
- `docs/DEPLOYMENT.md` — GitHub Pages and Firebase deployments, billing
- `docs/DATABASE_SCHEMA.md` — Firestore collections and integrity model
- `docs/API_DOCUMENTATION.md` — Cloud Functions callable API
- `docs/SECURITY.md` — rules, RBAC, secrets, audit trail
- `docs/QA_SECURITY_CHECKLIST.md` — local QA results and remaining verification gaps
- `docs/OPERATIONS_RUNBOOK.md` — backups, restore policy, secret rotation, change control
- `docs/PROGRESS.md` — completed and outstanding phases
