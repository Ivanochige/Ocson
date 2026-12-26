# Ocson — Development Progress

## Completed: Phase 1 — Project Foundation

- Empty target directory inspected; legacy sibling `Ocson Store Inc` (Google Sheets/Apps Script) identified and excluded from architecture; only neutral vendored libraries reused.
- Frontend foundation: `index.html`, `login.html`, `dashboard.html`, `offline.html`, `manifest.json`, `service-worker.js`, CSS (themes, main, layout, components, responsive), vendored Firebase 11.6.0 compat SDKs, Chart.js, Lucide, jsPDF, SheetJS, temporary OCSON text PWA icons.
- Firebase foundation: `firebase.json`, `.firebaserc` (placeholder project ID), `firestore.rules`, `storage.rules`, `firestore.indexes.json`, `.gitignore`, `functions/package.json`.
- Auth: Firebase Auth login, password reset, idle (15 min) and absolute (12 h) session expiry, server-backed session/permission loading, secure first-admin bootstrap (local Admin SDK script + secret-gated one-time callable), login audit logging.
- Centralised dynamic branding manager (`js/branding.js`) reading `organisation_profile/public` with live Firestore snapshot updates, CSS variable theming, text identity "OCSON" until official logo uploaded, dynamic PWA manifest metadata.
- Dashboard: 16 KPI cards, 4 charts, filters, recent posted transactions, all derived from real Firestore records via `getDashboardData`; explicit empty state distinguishing no live records.
- Internal notification centre: `getNotifications`, `markNotificationRead`, bell badge and panel.
- Backend foundation: `functions/src/index.js`, `config.js`, `permissions/`, `auth/`, `settings/`, `audit/`, `notifications/`, `reports/dashboard.js`, `utilities/http.js`, `utilities/finance.js`.
- Testing: 8 unit/smoke tests passing (`node --test tests/*.test.js`), local HTML link verification passing, all 24 JS files pass `node --check`, Cloud Functions module loads with 7 registered exports.

## Completed: Phase 2 — Customers, KYC & Secure Document Uploads

- Customer register (`customers.html`, `js/customers.js`): search by name/ID/phone/NIN/email, status/district/officer filters, cursor pagination, registration form, KYC review queue with permission-checked review/remove dialogs.
- Customer profile (`customer-profile.html`, `js/customer-profile.js`, `js/kyc.js`): overview, editable details with audit reason, status change with mandatory reason, profile photograph upload with preview/progress, KYC upload/review, savings/loans/repayments/guarantors/collateral tabs, communication log, audit history, printable statement with date range and CSV export.
- Staff profile & documents (`users.html`, `js/users.js`): self-service profile photograph and confidential ID/supporting document upload, short-lived signed document viewing, removal with audit reason.
- Backend (`functions/src/customers`, `kyc`, `documents`, `utilities/validation.js`, `utilities/numbering.js`, `utilities/documents.js`): 14 new callables (21 total), server-side validation, atomic `CUS#####` numbering, KYC verification workflow, customer communications, audit logging on every creation/update/status/review/upload/removal, short-lived (5 min) signed URLs for confidential files.
- Secure upload architecture: `createUploadTicket` → exact-path Storage upload validated by `storage.rules` (`validTicketWrite(folder, ticketId, fileName)`) → `completeUpload` verifies object existence and writes authoritative Firestore metadata; no client writes to financial or document collections.
- RBAC aligned with custom roles in `roles/{roleId}`; `getMySession` includes a short-lived staff photograph URL; `removeDocument` enforces uploader/privileged permissions and clears derived photo/branding references.
- CSS components for tabs, profiles, detail lists, upload previews, progress bars and printable statements; `service-worker.js` cache updated with GitHub Pages subpath handling.
- Testing: 14 unit/smoke tests passing, all JS files pass `node --check`, HTML link check and rules structure checks pass; Cloud Functions module loads with 21 registered exports.

## Completed: Phase 3 — Savings Management

- Savings UI (`savings.html`, `js/savings.js`): product catalogue with creation/editing, account register with search/filter/pagination, account detail with derived balance and posted transaction history, deposit/withdrawal dialogs, reversals with mandatory reason, interest posting, printable receipts, dated statements with CSV export.
- Backend (`functions/src/savings/index.js`, `functions/src/savings/balance.js`): 12 new callables (33 total), strict whole-UGX amount/rate validation, product limits, atomic account opening + opening deposit, idempotent deposit/withdrawal postings with client-supplied idempotency keys, balance checks, simple interest posting (bounded batch of 100 accounts, 366-day cap), immutable compensating reversals, statements and receipts.
- Integrity: posted `savings_transactions` are never edited; balances are derived from posted entries, with a server-maintained `derivedBalanceUnits` memo updated only inside atomic Firestore transactions and reconciled against posted transactions on reads (with truncation/mismatch flags). All numbering uses single-read-before-write `reserveNumbers` reservations; every posting and reversal writes an audit log.
- Testing: 21 unit/smoke tests passing, all JS files pass `node --check`, HTML link and rules structure checks pass; Cloud Functions module loads with 33 registered exports.

## Completed: Phase 4 — Individual Lending

- Lending UI (`loans.html`, `js/loans.js`, `repayments.html`, `js/repayments.js`): configurable loan products, application register and assessment/approval/rejection/disbursement workflow, loan detail with derived outstanding and arrears, immutable instalment schedule, repayment posting, receipts, reversals, guarantors/collateral management, statements (print/CSV) and printable loan agreements.
- Backend (`functions/src/loans/index.js`, `calculations.js`, `agreement.js`): 22 new callables (55 total), strict UGX integer/rate/term validation, flat and reducing-balance schedules (monthly, biweekly, weekly) with final-instalment rounding absorption, atomic application numbering (`APP#####`) and loan numbering (`LN-YYYY-#####`), disbursement with immutable `loan_schedules`, idempotent repayment allocation (penalties → fees → interest → principal) with isolated overpayments, audited compensating reversals, arrears computation and guarantor/collateral lifecycle.
- Integrity: `loan_schedules` and `loan_repayments` are immutable posted records; outstanding balances and arrears are derived from the plan plus posted repayments/reversals and reconciled against server-only derived memos. Collateral release is blocked while the linked loan has an outstanding balance.
- Google Docs agreements are explicitly gated: `getLoanAgreementData` returns authoritative agreement data for local printing, while `createGoogleDocsLoanAgreement` refuses to create a document until external Google Docs API authorisation and an approved template ID are configured. No document is fabricated.
- Testing: 28 unit/smoke tests passing, all JS files pass `node --check`, HTML link and rules structure checks pass; Cloud Functions module loads with 55 registered exports.

## Completed: Phase 5 — Group Lending

- Group lending UI (`group-lending.html`, `js/group-lending.js`): group register with filters/pagination, group detail with derived savings/outstanding/arrears, membership management, meeting attendance/minutes, member-scoped savings deposits and withdrawals with audited reversals, group loan application assessment/approval/rejection/disbursement, per-member allocations with links to individual loan accounts, and printable/CSV group statements.
- Backend (`functions/src/group-lending/index.js`, `allocations.js`): 18 new callables (73 total), atomic `GRP#####`, `GM######`, `GST######`, `GAPP#####` numbering, proportional largest-remainder member allocation so integer UGX shares always sum exactly, immutable group savings postings with signed `deltaUnits` and idempotency keys, and atomic disbursement into one immutable member loan (`LN-YYYY-#####`) + schedule + `group_loan_allocations` record per approved member.
- Integrity: groups cannot be deactivated/dissolved while they have active loans or savings; members cannot be removed while they have an outstanding group loan; group loan approval requires prior assessment and exact-sum member allocations; disbursement re-validates active group/customer membership. Derived memos are reconciled against immutable postings on reads with explicit truncation/mismatch flags.
- Testing: 34 unit/smoke tests passing, all JS files pass `node --check`, HTML link and rules structure checks pass; Cloud Functions module loads with 73 registered exports.

## Completed: Phase 6 — Accounting

- Accounting UI (`accounting.html`, `expenses.html`, `transactions.html`, `reconciliation.html`, `js/accounting.js`): financial statements (income statement and balance-sheet check), trial balance, chart of accounts, balanced journal posting with live debit/credit check and detail view, audited journal reversal, general ledger with running normal-balance balances, cash/bank/MoMo accounts and cashbook, expense vouchers with optional confidential receipt upload, bank reconciliation, and accounting period management. Focused navigation pages reuse the same module with a view-specific initial tab.
- Backend (`functions/src/accounting/index.js`, `ledger.js`, `posting.js`): 23 new callables (96 total), default 20-account chart seeded once, strict whole-UGX balanced double-entry enforcement, atomic sequential `JE-YYYY-######`, `TXN-YYYY-######` and `EXP-YYYY-######` references, immutable journal lines and central `transactions` register, exact compensating reversals, period locking, derived statements/trial balance/cashbook from posted lines only, and explicit reconciliation variance recording.
- Integrity: unbalanced journals are rejected; posting into a closed or uncovered accounting period is blocked; accounts with posted lines cannot be deactivated; reversals are new balancing journals with mandatory reasons; reconciliation never edits posted transactions. `expense-receipts` is a confidential upload folder bound to a specific expense voucher with ticket-validated Storage writes. Financial statements derive exclusively from posted journals — no fabricated figures.
- Operational integration note: savings, loan and group postings currently live in their own immutable registers; transferring them into the double-entry ledger is a controlled migration/integration step to be verified against an Firebase emulator before enabling automatic journal creation from those events.
- Testing: 42 unit/smoke tests passing, all JS files pass `node --check`, HTML link and rules structure checks pass; Cloud Functions module loads with 96 registered exports.

## Completed: Phase 7 — Reports, Exports & Transactional Email

- Reporting UI (`reports.html`, `js/reports.js`): loan portfolio, savings, arrears ageing buckets, groups, cashflow, journals, custom server exports, Chart.js visualisations, print sheet and jsPDF/CSV downloads. Bounded read notices are shown whenever server aggregation hits its cap.
- Backend (`functions/src/reports/index.js`, `analytics.js`, `notifications/email.js`): 11 new callables (107 total) with `view_financial_reports` enforcement on all report/export functions. CSV output uses RFC 4180 escaping with spreadsheet formula-injection guards; PDF payloads are bounded and generated client-side with jsPDF.
- Email: audited `email_notifications` queue with `queueCustomerEmail`, `getEmailQueue`, `sendQueuedEmails`, and `getEmailProviderStatus`. Provider credentials are read only from Cloud Functions secrets (`OCSON_EMAIL_API_KEY`, `OCSON_EMAIL_FROM`, `OCSON_EMAIL_ENDPOINT`); nothing is marked `sent` unless the provider returns 2xx. Without credentials messages remain `pending_provider`.
- Testing: 48 unit/smoke tests passing, all JS files pass `node --check`, HTML link and rules structure checks pass; Cloud Functions module loads with 107 registered exports.

## Completed: Phase 8 — System Settings, Branding & Role Administration

- Settings UI (`settings.html`, `roles.html`, `js/settings.js`): dynamic organisation branding (display name, tagline, primary/secondary/accent colours and official logo upload/revert), general settings, branch registry, read-only atomic numbering overview, audit trail viewer, staff user role/activation controls, and custom role management. `users.html` remains the staff self-service profile and confidential document page.
- Backend (`functions/src/settings/admin.js`): 15 new callables (122 total) enforcing `change_settings`, `manage_users`, `manage_branches` or `view_audit_logs` server-side. Logo changes go exclusively through `organisation-branding` upload tickets; currency, timezone and date format are fixed invariants. Custom roles cannot grant `manage_users` or `change_settings`; the last active Super Administrator cannot be demoted or deactivated. User role and activation changes update Firestore and Firebase Auth custom claims together. All mutations are appended to `audit_logs`.
- Testing: 52 unit/smoke tests passing, all JS files pass `node --check`, HTML link and rules structure checks pass; Cloud Functions module loads with 122 registered exports.

## Completed: Phase 9 — Local QA, Security Review & Hardening

- Automated local QA expanded to **70 passing tests** (`tests/phase9.test.js`, `tests/phase9-qa.test.js`, `tests/phase9-smoke.test.js`) covering RBAC/permission invariants, callable auth surface, Firestore/Storage rules semantics, secret/legacy-name scans, PWA shell completeness, responsive metadata, bounded reports, atomic numbering and balanced journal/reversal flows, and a smoke invocation of all 122 callables against an in-memory Firestore/Storage double.
- Security and runtime fixes: prevented `js/branding.js` from writing brand text to `<html>` (which wiped the document), fixed `postedDate` `ReferenceError` in `functions/src/accounting/posting.js`, made `completeUpload` claim tickets transactionally to prevent duplicate metadata writes, aligned `storage.rules` confidential reads with custom roles/`customPermissions`, removed direct client writes to `organisation-branding`, and added responsive CSS to `offline.html`.
- Browser shell smoke verified all 18 HTML pages on a local HTTP server (desktop viewport): body present, `Ocson` title, zero console errors. See `docs/QA_SECURITY_CHECKLIST.md` for full results and remaining emulator/live gaps.
- Emulator-backed rules/concurrency test scaffolding added in `tests/emulator.rules.test.js` (Firestore/Storage rules RBAC, ticket constraints, concurrent numbering); it is skipped by default locally and **not executed** because the Firebase CLI/emulator and `@firebase/rules-unit-testing` are not available in this workspace. Physical device PWA checks also remain outstanding.

## Completed: Phase 10 (scaffolding only — not deployed)
- Added `.github/workflows/deploy-pages.yml`: stages only the public static shell (`*.html`, `*.json`, `*.js`, `assets/`, `css/`, `js/`), refuses placeholder Firebase web config, runs `scripts/verify_links.py` and `scripts/verify_rules.py`, then deploys via `actions/deploy-pages@v4`. Verified staging locally: 69 files staged, zero missing relative HTML references.
- Added owner-run read-only backup utility `scripts/backup-firestore.js` (per-collection NDJSON, Storage metadata listing, SHA-256 manifest, refuses backup paths inside the repository).
- Added `docs/OPERATIONS_RUNBOOK.md` covering staff/RBAC lifecycle, daily/weekly/monthly checks, backup/restore policy, secret rotation, change control and incident response; updated `docs/DEPLOYMENT.md` and `README.md`.

## Still outstanding in Phase 10 (blocked on external authorisation)
- Firebase project creation, public web config, `.firebaserc` project ID, Blaze billing/budget alerts, service account bootstrap, App Check site key, email provider secrets, Google Docs authorisation/template IDs, official logo upload, and GitHub repository/pages activation.
- Emulator-backed Firestore/Storage rules and concurrency/idempotency tests, live end-to-end verification, physical-device PWA testing, and deployment itself. **No deployment has been performed or claimed.**

## External authorisation required from the organisation

1. Firebase project creation, Blaze billing plan and budget alerts.
2. Service account key for first-administrator bootstrap (kept locally, never committed).
3. Firebase App Check site key (reCAPTCHA Enterprise/v3).
4. Transactional email provider credentials (e.g. SendGrid/Postmark or Gmail API OAuth) — stored in Cloud Functions secrets.
5. Google Docs API OAuth / service account authorisation and approved loan agreement template IDs (Phase 4).
6. Official OCSON logo file (uploaded in System Settings; not invented or generated).

## Known limitations

- No Firebase project has been configured or deployed; the frontend currently displays a setup banner until `js/firebase-config.js` is completed.
- Cloud Functions cannot be executed locally without Firebase project configuration/emulator credentials; only syntax, module loading and pure calculation tests were executed.
- Dashboard aggregations use bounded reads with an explicit `truncated` flag; later phases will add pre-aggregated server-side ledgers for large datasets.
