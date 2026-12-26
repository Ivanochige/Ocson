# Ocson — Security Model

## Security boundaries

| Layer | Responsibility |
| --- | --- |
| Firebase Authentication | Identity, password reset, activation/deactivation, session tokens |
| Firestore Security Rules | Read gating by server-maintained role/permissions; **all client writes denied** |
| Storage Security Rules | Public-read only for `organisation-branding/`; confidential files require authorised role; client writes allowed only against server-issued `upload_tickets` with exact path/owner/type/size/expiry |
| Cloud Functions | All privileged business logic, authoritative validation, financial postings, RBAC enforcement, audit logging |
| Firebase App Check | Protects backend services from unauthorised clients (site key in frontend; enforcement configured in Console) |
| Secret Manager / Functions env | Email provider credentials, OAuth client secrets, bootstrap secret, Google API credentials |

`js/firebase-config.js` holds only public Web App identifiers and is **not** a security boundary.

## Role-based access control

Six default roles: Super Administrator, Manager, Accountant, Loan Officer, Cashier/Teller, Auditor, plus custom roles defined in `roles/{roleId}`. Permissions are defined in `functions/src/config.js` and mirrored for UI gating in `js/permissions.js`. Every callable uses `onAuthorisedCall` which reads `users/{uid}` (and `roles/{roleId}` for custom roles) on the server and verifies the required permission before executing business logic.

Hiding a button in the frontend is never treated as access control.

## First administrator

No public `registerAdmin` endpoint exists. The first Super Administrator is created by the organisation owner using `scripts/bootstrap-admin.js` with a local service account key outside the repository, or via the one-time secret-gated `bootstrapFirstAdmin` callable. Both paths record a `critical` audit log and close the bootstrap state permanently.

## Audit trail

`audit_logs` is append-only and written through the Admin SDK. Firestore rules deny client writes and restrict reads to `view_audit_logs`. Sensitive actions record actor, module, record ID, previous/new values, reason, IP and timestamp.

## Storage classification

- `organisation-branding/**`: public read (needed on login page), write restricted to Super Administrator with type/size checks.
- `customer-profiles/`, `customer-kyc/`, `staff-profiles/`, `staff-documents/`, `loan-supporting-documents/`, `loan-agreements/`, `savings-documents/`, `receipts/`, `financial-reports/`, `backups/`: confidential; permission-checked reads, no unrestricted client writes. Phase 2 uploads use the three-step ticket flow (`createUploadTicket` → exact-path Storage upload → `completeUpload`), with 5-minute signed URLs via `getDocumentDownloadUrl` and an audit entry for each access.

## Testing to perform before production

- Verify each role can/cannot invoke each callable (permission matrix tests).
- Confirm direct `set()/update()/delete()` from a signed-in client is denied on every financial collection and `audit_logs`.
- Confirm private Storage objects cannot be fetched anonymously or by unauthorised roles.
- Test duplicate/idempotent posting attempts and concurrent balance updates (Phase 3+).
- Test deactivated user session revocation.
- Review Ugandan data protection (NDPA), financial licensing and regulatory requirements with qualified local counsel before handling real customer funds.

## Known limitations

- Emulator-based rules tests and live deployment verification have not yet been run (no Firebase project credentials available at build time).
- Email, Google Docs and App Check enforcement require external authorisation and configuration in later phases.
