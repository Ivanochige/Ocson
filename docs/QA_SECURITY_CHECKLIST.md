# Ocson — Phase 9 Local QA & Security Checklist

Scope: **local static, unit, permission, rules-semantic, transaction-double and browser-shell verification only**. This document does **not** claim Firebase emulator-backed rules tests, live Firebase project verification, or deployment. Those remain blocked on external authorisation (see `docs/PROGRESS.md`).

Date of local run: 25 December 2026.

## Verification commands and results

| Check | Command | Result |
| --- | --- | --- |
| Unit, RBAC, rules-semantic, numbering/journal and callable smoke tests | `node --test tests/*.test.js` | **70 passed, 0 failed, 1 skipped** (emulator suite; emulator unavailable) |
| JavaScript syntax sweep (excluding `node_modules`) | `node --check` across all shipped `.js` | OK |
| Local HTML references | `python scripts/verify_links.py` | All local HTML references resolve |
| Rules structure | `python scripts/verify_rules.py` | `firestore.rules`, `storage.rules` structure OK |
| Cloud Functions module load | `require("./functions/src/index.js")` | 122 callables registered |
| Static browser smoke (desktop viewport) | Local HTTP server + in-app Chromium | 18/18 HTML pages: `document.body` present, title `Ocson`, **0 console errors** |
| GitHub Pages staging simulation | Stage `*.html`, `*.json`, `*.js`, `assets/`, `css/`, `js/` and check relative refs | 69 files staged, 0 missing references |

## Automated QA coverage added in Phase 9

- `tests/phase9.test.js` — role/permission invariants, `hasPermission` active-role checks, callable export surface (only `getPublicOrganisationProfile` public; all other 121 callables wrapped in `onAuthorisedCall`), explicit permission options on sensitive callables, storage ticket rule constraints, no direct client Firestore writes.
- `tests/phase9-qa.test.js` — Firestore/Storage rules semantics (active-user role resolution, custom roles, `customPermissions`, client writes all denied, default-deny fallback), secret/legacy-name/forbidden-backend scans, Ocson currency/timezone/date invariants, PWA offline shell asset completeness, responsive/viewport metadata, bounded report/truncation checks, branding root safety, atomic numbering + balanced journal posting/reversal using in-memory Firestore with read-before-write enforcement, `onAuthorisedCall` auth/active/permission enforcement.
- `tests/phase9-smoke.test.js` — invokes all 122 registered callables with `.run()` against an in-memory Firestore/Storage double (empty data, active Super Administrator context) to detect runtime `ReferenceError` / undefined-property faults; domain validation errors and unconfigured-provider preconditions are expected.

## Security review findings and fixes

1. **Critical runtime bug — branding wiped the document.** `js/branding.js` sets `data-brand-name` on `<html>`, then selected `[data-brand-name]` and wrote `textContent` to every match, including `<html>`, destroying `<head>` and `<body>` on every page. Fixed by excluding `documentElement` from text updates; regression test added in `tests/phase9-qa.test.js`; confirmed fixed in browser across all 18 pages.
2. **Critical runtime bug — journal posting referenced undefined `postedDate`.** `functions/src/accounting/posting.js` wrote shorthand `postedDate` (and `postedDate` in `transactions`) instead of `postingDate`, causing `ReferenceError` on every `writeJournalInTx` call. Fixed to `postedDate: postingDate` in both `journal_entries` and `transactions`; covered by the journal posting test.
3. **Upload completion race.** `completeUpload` previously checked ticket status and later marked it completed outside a transaction, allowing concurrent calls to double-write document metadata. Fixed by transactionally claiming the ticket (`status: "processing"`) before Storage verification; missing objects return the ticket to `pending`; successfully completed tickets are terminal.
4. **Storage rules least privilege.** `storage.rules` previously granted confidential reads based on a hardcoded role list and `userData().permissions`, ignoring custom `roles/{roleId}` documents and `customPermissions`. Updated `hasPermission(permission)` to mirror `firestore.rules` (active user + super_admin + role document permissions + explicit custom permissions).
5. **Direct branding Storage write removed.** `storage.rules` now sets `allow write: if false;` for `organisation-branding/**`; all writes go through server-issued `upload_tickets` (`validTicketWrite`) plus `completeUpload`.
6. **Offline page responsive layout.** `offline.html` gained `./css/responsive.css` for consistent mobile offline messaging.

## Security invariants confirmed locally

- No hardcoded private keys, service-account credentials, API secrets or `OCSON_*_SECRET`/`_KEY`/`_TOKEN` literals in shipped code; `js/firebase-config.js` contains only empty public web config placeholders.
- Only public callable is `getPublicOrganisationProfile`; all other callables require Firebase Auth via `onAuthorisedCall` and an active `users/{uid}` document.
- All Firestore client writes are `allow write: if false;`; unknown paths are default-denied. Confidential Storage writes require exact server-issued tickets (owner, path, type, size, pending status, 10-minute expiry).
- No Google Sheets/Apps Script backend, legacy organisation names, React/Vue/Angular/Next.js, or fabricated dashboard figures.
- UGX whole-shilling representation, `Africa/Kampala`, `DD/MM/YYYY` and official `Ocson` identity are consistent across backend config, manifest and UI.
- Service worker caches only static shell assets (`ocson-shell-v8`); it excludes cross-origin Firebase/API responses and never caches confidential documents or financial data.
- Reports use bounded reads with a `truncated` flag; CSV escapes RFC 4180 delimiters and guards spreadsheet formula injection; PDF table payloads are bounded.

## Still required (cannot be verified locally)

- **Firebase Emulator Suite rules/integration tests**: `tests/emulator.rules.test.js` is provided (skipped locally unless `OCSON_EMULATOR_TESTS=1`) and covers denied client writes, ticket upload constraints, active-role RBAC reads, and concurrent `reserveNumbers` uniqueness. To execute: install `@firebase/rules-unit-testing` + `firebase` (peer), start `firebase emulators:start --only auth,firestore,storage`, set `OCSON_EMULATOR_TESTS=1` plus `FIRESTORE_EMULATOR_HOST`/`FIREBASE_STORAGE_EMULATOR_HOST`, then run `node --test tests/emulator.rules.test.js`. Emulator binaries and that package are not present in this workspace, so these cases have **not** been executed.
- **Live deployment and end-to-end verification** (Auth, Firestore, Functions, Storage, App Check, email provider): requires Firebase project, Blaze plan, public web config, bootstrap secret/service account, App Check site key, email secrets and GitHub credentials.
- **Real mobile/device PWA installation and offline navigation**: desktop static smoke and responsive CSS checks passed, but no physical phone/tablet or installed-PWA test was performed.
- **Manual reviewer sign-off** on organisation branding/logo, accounting chart of accounts and operational-to-ledger integration before enabling automatic journal posting.
