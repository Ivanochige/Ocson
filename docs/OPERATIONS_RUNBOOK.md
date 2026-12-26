# Ocson — Operations, Backup & Administration Runbook

This runbook covers owner/admin operations **after** the Firebase project and GitHub Pages deployment have been authorised and completed. No deployment has been performed in this workspace yet.

## 1. Roles and access control

- Default roles are defined in `functions/src/config.js` and seeded once by `scripts/bootstrap-admin.js`: `super_admin`, `admin`, `accountant`, `loan_officer`, `savings_officer`, `viewer`. Custom roles are stored in `roles/{roleId}` and can carry permissions, but **cannot** grant `manage_users` or `change_settings`.
- All privileged operations run through Firebase Cloud Functions with server-side permission checks (`onAuthorisedCall`) and an active `users/{uid}` document. Client writes to Firestore are universally denied by `firestore.rules`.
- The last active Super Administrator cannot be demoted or deactivated.
- User role/activation changes atomically update Firestore and Firebase Auth custom claims. Staff must sign out and back in (or refresh the session) for UI gating to reflect new claims.

## 2. Daily / weekly / monthly checks

| Cadence | Check | Where |
| --- | --- | --- |
| Daily | Review failed/suspicious sign-ins and critical `audit_logs` entries | Settings → Audit Trail; Firebase Auth |
| Daily | Confirm no unexpected `pending_provider` email backlog | `getEmailQueue` / Settings |
| Weekly | Review `email_notifications`, storage ticket usage, and document removals | Settings → Audit Trail |
| Weekly | Reconcile cash/bank/MoMo accounts and record variances (never edit posted transactions) | Reconciliation page |
| Monthly | Export reports, review `truncated` notices on bounded report reads | Reports page |
| Monthly | Verify Cloud Billing spend against budget alerts; review Functions `maxInstances` and App Check metrics | Google Cloud Billing / Firebase Console |

## 3. Backup procedure (owner only)

1. Keep a service account key **outside** the repository and set `GOOGLE_APPLICATION_CREDENTIALS` to its path. Use a least-privilege account with Firestore read and Storage read access.
2. Set `OCSON_BACKUP_DIR` to an encrypted, access-controlled directory **outside** the Ocson project folder (the script refuses paths inside the repository).
3. Run:

```powershell
$env:GOOGLE_APPLICATION_CREDENTIALS = "C:\secure\ocson-sa.json"
$env:OCSON_BACKUP_DIR = "C:\secure\ocson-backups"
node scripts/backup-firestore.js
```

4. The script writes `ocson-backup-<UTC timestamp>/` containing one NDJSON file per Firestore collection, `storage-metadata.ndjson` (Storage object listing), and `manifest.json` with SHA-256 checksums. It performs **read-only** operations.
5. Copy the backup to offline/encrypted long-term storage and verify the SHA-256 checksums in `manifest.json`. Store the service account key and backups under separate access controls.

**Confidentiality:** backups contain customer KYC data, staff documents, audit logs and financial records. Never commit or upload backup files to GitHub or a public bucket.

## 4. Restore policy

- Firestore/Storage backups are **not** auto-restored. Any restore requires written owner approval, a documented incident reason, and an audit-log entry.
- Restore into a **new, isolated** Firebase project or collection namespace first, verify document counts/checksums against `manifest.json`, and validate derived balances/statements against immutable posted records before switching traffic.
- Never overwrite immutable posted financial records (`savings_transactions`, `loan_repayments`, `loan_schedules`, `journal_lines`, `transactions`) with edited copies. Corrections must be posted as audited compensating reversals.
- Firebase Auth users and custom claims are not included in the Firestore NDJSON backup; maintain a separate owner-controlled recovery process for the first Super Administrator (see `docs/INSTALLATION.md`, Section 5).

## 5. Secrets and rotation

| Secret | Location | Rotation |
| --- | --- | --- |
| `OCSON_BOOTSTRAP_SECRET` | Cloud Functions secret (optional one-time bootstrap) | Remove after first-admin bootstrap |
| `OCSON_EMAIL_API_KEY`, `OCSON_EMAIL_FROM`, `OCSON_EMAIL_ENDPOINT` | Cloud Functions secrets | Rotate with email provider; re-deploy functions after `firebase functions:secrets:set` |
| Google Docs OAuth credentials / template IDs | Owner-controlled, not in repository | Rotate per Google Cloud policy |
| App Check site key | `js/firebase-config.js` (public site key only) | Rotate in Firebase Console + reCAPTCHA |
| Service account key | Outside repository | Rotate per Google Cloud policy; revoke old key |

Never place private keys, tokens or passwords in `js/firebase-config.js`, GitHub repository variables for public builds, or committed `.env` files. `.gitignore` blocks common credential filenames.

## 6. Change control

- **Frontend changes:** verify locally (`node --test tests/*.test.js`, `python scripts/verify_links.py`), then push to the GitHub Pages branch; GitHub Actions stages only the public static shell.
- **Backend/rules changes:** review RBAC implications and run local QA (`node --test tests/*.test.js`, `python scripts/verify_rules.py`; emulator tests when available), then deploy with `firebase deploy --only firestore:rules,firestore:indexes,storage,functions`.
- **Automatic operational-to-ledger journal posting** is deliberately disabled until verified against the Firebase Emulator Suite and signed off by the organisation's accountant.
- **Branding/logo:** upload official assets only through System Settings (server-issued `organisation-branding` tickets). Do not modify source files to change branding.

## 7. Incident response quick steps

1. Suspend a compromised staff account via Settings → Staff Users (deactivation updates Firestore, Auth claims and active-role checks immediately).
2. Review recent `audit_logs` for that UID and for `super_admin_bootstrap`, role changes, document removals and reversals.
3. Never delete posted financial records. Reverse with a compensating entry carrying a mandatory reason.
4. Preserve an immediate read-only backup with `scripts/backup-firestore.js` before any remediation touching data.
