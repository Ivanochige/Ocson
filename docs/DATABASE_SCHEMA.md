# Ocson — Firestore Database Schema

Firestore is the **sole primary application database**. Google Sheets and Apps Script are not used.

## Conventions

- Every record has a unique document ID and `createdAt`, `updatedAt`, `createdBy`, `updatedBy` fields.
- All monetary fields use `...Units` suffix and integer **UGX whole shillings** (`amountUnits`, `principalOutstandingUnits`, `debitUnits`, `creditUnits`).
- Timestamps use Firestore `serverTimestamp()` for authoritative posting times; `dateKey` (`YYYY-MM-DD` in Africa/Kampala) supports bounded day queries.
- Posted financial records are **immutable**: corrections are made through reversal entries, never silent edits.
- Financial balances are derived from posted transactions and double-entry journal lines, never from a client-editable balance field.
- Client writes to all financial collections are denied by `firestore.rules`; only Cloud Functions (Admin SDK) write.

## Collection map (Phase 1 foundation + target schema)

| # | Collection | Purpose | Status |
| --- | --- | --- | --- |
| 1 | `users` | Staff accounts, role, active flag, server permissions | Foundation |
| 2 | `roles` | Default and custom role definitions (system roles seeded at bootstrap) | Foundation |
| 3 | `permissions` | Permission catalogue | Foundation |
| 4 | `customers` | Customer master records | Phase 2 |
| 5 | `customer_kyc` | Customer KYC documents & verification status | Phase 2 |
| 6 | `staff_documents` | Staff IDs and confidential documents | Phase 2 |
| 7 | `groups` | Borrowing/savings groups | Phase 5 |
| 8 | `group_members` | Group membership and roles | Phase 5 |
| 9 | `loan_products` | Configurable loan product terms | Phase 4 |
| 10 | `savings_products` | Configurable savings products | Phase 3 |
| 11 | `savings_accounts` | Savings account master (derived balance server-side) | Phase 3 |
| 12 | `savings_transactions` | Posted deposits, withdrawals, interest, fees | Phase 3 |
| 13 | `loan_applications` | Applications & assessment workflow | Phase 4 |
| 14 | `loans` | Disbursed loan accounts and derived outstanding amounts | Phase 4 |
| 15 | `loan_schedules` | Instalment schedules | Phase 4 |
| 16 | `loan_repayments` | Posted repayments with allocation breakdown | Phase 4 |
| 17 | `group_loan_allocations` | Member-level contractual obligations | Phase 5 |
| 18 | `guarantors` | Guarantor records | Phase 4 |
| 19 | `collateral` | Collateral and valuation/release workflow | Phase 4 |
| 20 | `chart_of_accounts` | Configurable chart of accounts | Phase 6 |
| 21 | `journal_entries` | Immutable balanced journal headers | Phase 6 |
| 22 | `journal_lines` | Debit/credit lines (`debitUnits`, `creditUnits`) | Phase 6 |
| 23 | `cash_accounts` | Cash tills / float accounts | Phase 6 |
| 24 | `bank_accounts` | Bank and Mobile Money account configuration | Phase 6 |
| 25 | `expenses` | Expense requests, approvals, payments | Phase 6 |
| 26 | `transactions` | Central payment/transaction register | Phase 6 |
| 27 | `reconciliations` | Cash/bank/MoMo reconciliation records | Phase 6 |
| 28 | `documents` | File metadata and Storage references | Phase 2 |
| 29 | `email_notifications` | Outbound customer email log & delivery status | Phase 7 |
| 30 | `notifications` | Internal role/user notification centre | Foundation |
| 31 | `audit_logs` | Append-only audit trail (client writes denied) | Foundation |
| 32 | `system_settings` | System configuration (`general`, `bootstrap`, numbering, email) | Foundation |
| 33 | `organisation_profile` | `public` branding doc + full organisation profile | Foundation |
| 34 | `branches` | Branch/location records | Phase 8 |
| 35 | `numbering_series` | Atomic sequential number counters | Phase 2 |
| 36 | `accounting_periods` | Open/closed posting periods | Phase 6 |
| 37 | `upload_tickets` | Short-lived server-issued Storage write tickets | Phase 2 |
| 38 | `customer_communications` | Audited customer call/SMS/email/meeting log | Phase 2 |
| 39 | `group_meetings` | Group meeting minutes, attendance and collections | Phase 5 |
| 40 | `group_savings_transactions` | Immutable member/group savings postings and reversals | Phase 5 |
| 41 | `group_loan_applications` | Group loan assessment, approval and allocation plan | Phase 5 |
| 42 | `bank_reconciliations` | Authoritative cash/bank/MoMo reconciliation variance records | Phase 6 |

## Key documents

### `users/{uid}`

```json
{
  "uid": "auth-uid",
  "email": "staff@organisation.org",
  "firstName": "", "lastName": "",
  "role": "super_admin",
  "active": true,
  "customPermissions": false,
  "permissions": [],
  "branchId": null,
  "createdAt": "serverTimestamp",
  "updatedAt": "serverTimestamp",
  "createdBy": "bootstrap"
}
```

### `organisation_profile/public` (safe public branding)

```json
{
  "displayName": "OCSON",
  "tagline": "",
  "logoPath": "organisation-branding/logo.png",
  "logoUrl": "",
  "darkLogoUrl": "",
  "primaryColor": "#0f3d3e",
  "secondaryColor": "#1f7a5c",
  "accentColor": "#d4a24c",
  "currency": "UGX",
  "timezone": "Africa/Kampala",
  "dateFormat": "DD/MM/YYYY"
}
```

### `notifications/{id}`

```json
{
  "title": "", "message": "", "icon": "bell", "link": "",
  "visibleTo": ["uid1", "uid2"],
  "visibleToRoles": ["manager"],
  "readBy": [],
  "createdAt": "serverTimestamp"
}
```

### `audit_logs/{autoId}`

```json
{
  "uid": "", "username": "", "action": "", "module": "",
  "recordId": "", "previousValue": null, "newValue": null,
  "reason": "", "ip": "", "severity": "info",
  "createdAt": "serverTimestamp", "createdAtIso": "ISO-8601", "dateKey": "YYYY-MM-DD"
}
```

### `customers/{customerId}` (Phase 2)

```json
{
  "firstName": "", "middleName": "", "lastName": "",
  "gender": "", "dateOfBirth": "YYYY-MM-DD", "nationality": "Ugandan",
  "nin": "", "passportNumber": "", "phone": "+2567XXXXXXXX",
  "alternativePhone": "", "email": "", "residentialAddress": "", "district": "",
  "occupation": "", "employerOrBusiness": "", "nextOfKin": "", "nextOfKinContact": "",
  "status": "active", "assignedOfficerId": "", "branchId": "",
  "profilePhotoPath": "", "profilePhotoUpdatedAt": null,
  "createdBy": "uid", "updatedBy": "uid",
  "createdAt": "serverTimestamp", "updatedAt": "serverTimestamp"
}
```

- Document ID is the sequential customer number `CUS#####` allocated atomically via `numbering_series/customer`.
- Status values: `active`, `inactive`, `suspended`, `archived`; changes require an audit reason.

### `customer_kyc/{autoId}` and `staff_documents/{autoId}` (Phase 2)

```json
{
  "documentId": "autoId", "customerId": "CUS00001",
  "documentCategory": "national_id", "fileName": "id.jpg",
  "contentType": "image/jpeg", "sizeBytes": 12345,
  "storagePath": "customer-kyc/{ticketId}/id.jpg",
  "accessClassification": "confidential", "status": "active",
  "expiryDate": "", "verificationStatus": "pending",
  "verificationNotes": "", "verifiedBy": "", "verifiedAt": null,
  "uploadedBy": "uid", "uploadedAt": "serverTimestamp"
}
```

- `staff_documents` uses `staffUid` instead of `customerId`; both are read-only to clients and managed only through Cloud Functions.
- KYC verification statuses: `pending`, `submitted`, `under_review`, `verified`, `rejected`, `expired`.

### `documents/{autoId}` (Phase 2 — authoritative file metadata)

```json
{
  "id": "autoId", "kind": "customer_kyc", "relatedType": "customer",
  "relatedId": "CUS00001", "fileName": "id.jpg", "contentType": "image/jpeg",
  "sizeBytes": 12345, "storagePath": "customer-kyc/{ticketId}/id.jpg",
  "accessClassification": "confidential", "status": "active",
  "uploadedBy": "uid", "uploadedAt": "serverTimestamp",
  "removedBy": "", "removedAt": null, "removalReason": ""
}
```

- Confidential files are never given public download URLs; clients request 5-minute signed URLs via `getDocumentDownloadUrl`, which writes a `document_accessed` audit entry.
- Removal archives metadata (`status: "removed"`), deletes the Storage object, clears derived photo/branding references and preserves the audit trail.

### `upload_tickets/{autoId}` (Phase 2 — short-lived write authorisation)

```json
{
  "folder": "customer-kyc", "relatedId": "CUS00001",
  "fileName": "id.jpg", "contentType": "image/jpeg", "size": 12345,
  "purpose": "kyc", "storagePath": "customer-kyc/{ticketId}/id.jpg",
  "maxBytes": 3145728, "allowedTypes": ["image/jpeg"],
  "uploadedBy": "uid", "status": "pending",
  "expiresAt": "serverTimestamp(+10 min)", "createdAt": "serverTimestamp"
}
```

- Client reads/writes are denied in `firestore.rules`; `storage.rules` reads this ticket to authorise the single exact-path upload.

### `numbering_series/{key}` (Phase 2)

```json
{ "prefix": "CUS", "padding": 5, "lastNumber": 1 }
```

- Incremented inside a Firestore `runTransaction` so concurrent registrations never reuse a customer number.

### `savings_products/{autoId}` and `savings_accounts/{accountId}` (Phase 3)

```json
// savings_products
{
  "code": "REG", "name": "Regular Savings", "description": "", "currency": "UGX",
  "minOpeningBalanceUnits": 0, "minDepositUnits": 1000, "maxDepositUnits": 0,
  "interestRateAnnualBps": 500, "interestPostingFrequency": "monthly",
  "allowWithdrawal": true, "status": "active",
  "createdBy": "uid", "updatedBy": "uid", "createdAt": "serverTimestamp", "updatedAt": "serverTimestamp"
}

// savings_accounts (id = SAV-YYYY-00001)
{
  "accountId": "SAV-2026-00001", "customerId": "CUS00001", "productId": "productId",
  "branchId": "", "notes": "", "status": "active",
  "derivedBalanceUnits": 50000, "lastInterestPostedDate": "2026-01-01",
  "createdBy": "uid", "updatedBy": "uid", "createdAt": "serverTimestamp", "updatedAt": "serverTimestamp"
}
```

- `derivedBalanceUnits` is a **server-only memo** written exclusively inside atomic Cloud Functions transactions alongside each immutable `savings_transactions` posting; it is never client-editable and is reconciled against posted transactions on account/statement reads.

### `savings_transactions/{autoId}` (Phase 3 — immutable postings)

```json
{
  "transactionId": "autoId", "accountId": "SAV-2026-00001",
  "customerId": "CUS00001", "productId": "productId",
  "type": "deposit", "amountUnits": 50000, "paymentMethod": "cash",
  "reference": "DEP-2026-000001", "notes": "",
  "postedAt": "serverTimestamp", "postedAtIso": "ISO-8601",
  "postedDate": "YYYY-MM-DD", "valueDate": "YYYY-MM-DD",
  "reversalOf": "", "reversalReason": "", "idempotencyKey": "",
  "status": "posted", "createdBy": "uid"
}
```

- Types: `deposit`, `interest` (credit); `withdrawal`, `fee` (debit).
- Posted entries are never updated or deleted. Reversals create a new compensating entry with `reversalOf` pointing at the original `transactionId`, plus a `warning`-severity audit entry. Duplicate reversal attempts are rejected.
- `idempotencyKey` (client-supplied) prevents duplicate deposits/withdrawals on retries.

### `loan_products/{autoId}` (Phase 4)

```json
{
  "code": "BUS", "name": "Business Loan", "description": "", "currency": "UGX",
  "minPrincipalUnits": 10000, "maxPrincipalUnits": 10000000,
  "minTermMonths": 1, "maxTermMonths": 48, "interestRateAnnualBps": 1800,
  "interestMethod": "reducing_balance", "repaymentFrequency": "monthly",
  "processingFeeBps": 0, "processingFeeFlatUnits": 0,
  "requireGuarantor": true, "requireCollateral": false, "status": "active",
  "createdBy": "uid", "updatedBy": "uid", "createdAt": "serverTimestamp", "updatedAt": "serverTimestamp"
}
```

### `loan_applications/{applicationId}` (Phase 4)

Document ID is `APP#####` allocated atomically. Status workflow: `submitted` → `assessed` → `approved` → `disbursed` (or `rejected`). Contains `assessment` (risk rating, notes, recommendations), `approval` (approved principal/term/rate, processing fee, frozen schedule totals) and `pricingPreview` (indicative only).

### `loans/{loanId}` (Phase 4)

```json
{
  "loanId": "LN-2026-00001", "applicationId": "APP00001",
  "customerId": "CUS00001", "productId": "autoId", "branchId": "",
  "principalUnits": 1200000, "interestRateAnnualBps": 1800,
  "interestMethod": "reducing_balance", "termMonths": 12, "repaymentFrequency": "monthly",
  "processingFeeUnits": 20000, "scheduledPrincipalUnits": 1200000,
  "scheduledInterestUnits": 216000, "scheduledFeesUnits": 20000,
  "scheduledTotalUnits": 1436000, "penaltiesUnits": 0,
  "derivedOutstandingUnits": 1436000, "derivedArrearsUnits": 0, "derivedOverpaymentUnits": 0,
  "status": "active", "disbursementDate": "YYYY-MM-DD", "paymentMethod": "cash",
  "createdBy": "uid", "updatedBy": "uid", "createdAt": "serverTimestamp", "updatedAt": "serverTimestamp"
}
```

- `derived*` fields are server-only memos atomically updated with each posted repayment or reversal and reconciled against immutable `loan_schedules` + `loan_repayments` on reads.

### `loan_schedules/{loanId}-{nnn}` (Phase 4 — immutable plan)

```json
{
  "instalmentNumber": 1, "loanId": "LN-2026-00001", "dueDate": "YYYY-MM-DD",
  "openingPrincipal": 1200000, "principalDue": 100000, "interestDue": 18000,
  "fees": 0, "totalDue": 118000, "status": "scheduled",
  "createdBy": "uid", "createdAt": "serverTimestamp"
}
```

- Written once at disbursement. Final instalment absorbs integer rounding; total `principalDue` equals the disbursed principal exactly.

### `loan_repayments/{autoId}` (Phase 4 — immutable postings)

```json
{
  "repaymentId": "autoId", "reference": "RPY-2026-000001",
  "loanId": "LN-2026-00001", "customerId": "CUS00001",
  "type": "payment", "amountUnits": 150000,
  "allocations": { "penalties": 0, "fees": 0, "interest": 18000, "principal": 132000 },
  "overpaymentUnits": 0,
  "appliedToInstalments": [{ "instalmentNumber": 1, "principal": 132000, "interest": 18000, "fees": 0 }],
  "paymentMethod": "cash", "postedAt": "serverTimestamp", "postedAtIso": "ISO-8601",
  "postedDate": "YYYY-MM-DD", "reversalOf": "", "reversalReason": "",
  "idempotencyKey": "", "status": "posted", "createdBy": "uid"
}
```

- Priority: penalties → fees → interest → principal. Overpayments are isolated, not silently applied.
- Reversals are new `type: "reversal"` entries mirroring the original allocation with `reversalOf` and a mandatory audit reason; no posted entry is ever edited or deleted.

### `guarantors/{autoId}` and `collateral/{autoId}` (Phase 4)

- `guarantors`: `fullName`, `phone`, `nationalId`, `relationship`, `address`, `incomeUnits`, `commitmentUnits`, linked by `customerId`/`applicationId`/`loanId`.
- `collateral`: `collateralType`, `description`, `serialNumber`, `valuationUnits`, `valuationDate`, `location`, `status` (`held`/`released`), `releasedReason`, `releasedBy`, `releasedAt`. Release is rejected while the linked loan has an outstanding balance.

### `groups/{groupId}` and `group_members/{groupId}-{customerId}` (Phase 5)

```json
{
  "groupId": "GRP00001", "name": "Kampala Solidarity Group", "code": "KSG",
  "description": "", "meetingFrequency": "weekly", "district": "Kampala", "branchId": "",
  "chairpersonCustomerId": "CUS00001", "treasurerCustomerId": "CUS00002",
  "secretaryCustomerId": "CUS00003", "registrationDate": "YYYY-MM-DD",
  "minMembers": 5, "maxMembers": 30, "status": "active",
  "derivedMemberCount": 5, "derivedSavingsBalanceUnits": 250000,
  "derivedOutstandingUnits": 0, "derivedArrearsUnits": 0,
  "createdBy": "uid", "updatedBy": "uid", "createdAt": "serverTimestamp", "updatedAt": "serverTimestamp"
}
```

- `group_members` documents use deterministic ID `{groupId}-{customerId}` to prevent duplicate active membership. Removal sets `status: "inactive"` with a mandatory audited `removedReason`; history is never deleted.
- Group status cannot change away from `active` while active loans, allocations or a positive group savings balance exist; members cannot be removed while they hold an outstanding group loan allocation.

### `group_savings_transactions/{autoId}` (Phase 5 — immutable postings)

```json
{
  "reference": "GST000001", "groupId": "GRP00001", "customerId": "CUS00001",
  "type": "deposit", "amountUnits": 50000, "deltaUnits": 50000,
  "paymentMethod": "cash", "notes": "", "postedAt": "serverTimestamp",
  "postedDate": "YYYY-MM-DD", "reversalOf": "", "reversalReason": "",
  "idempotencyKey": "", "status": "posted", "createdBy": "uid"
}
```

- `type`: `deposit`, `withdrawal`, `reversal`. `deltaUnits` is the authoritative signed balance effect, so reversals of withdrawals correctly restore funds. Reversals are new compensating postings with `reversalOf` and a mandatory reason; no posting is edited.

### `group_meetings/{meetingId}` and `group_loan_applications/{applicationId}` (Phase 5)

- `group_meetings` (`GM######`): `groupId`, `meetingDate`, `attendance` (active member customer IDs), `minutes`, `resolutions`, `savingsCollectedUnits`, `loansRepaidUnits`, `recordedBy`, `createdAt`.
- `group_loan_applications` (`GAPP#####`): status `submitted` → `assessed` → `approved` → `disbursed` (or `rejected`), `requestedAllocations`, `assessment`, `approval` (frozen principal/fee per member, rate, schedule totals), `pricingPreview`, `loanIds`.

### `group_loan_allocations/{loanId}` (Phase 5 — member obligations)

```json
{
  "groupId": "GRP00001", "groupApplicationId": "GAPP00001", "loanId": "LN-2026-00001",
  "customerId": "CUS00001", "principalUnits": 600000, "processingFeeUnits": 10000,
  "scheduledTotalUnits": 708000, "derivedOutstandingUnits": 708000,
  "derivedArrearsUnits": 0, "status": "active", "createdBy": "uid", "createdAt": "serverTimestamp"
}
```

- Disbursement atomically creates one `loans/{loanId}` plus immutable `loan_schedules` per member, reusing Phase 4 repayment posting and reversal logic. Group-level reports derive outstanding and arrears from the live `loans` derived memos rather than the frozen allocation snapshot.

### `chart_of_accounts/{code}`, `journal_entries/{journalEntryId}`, `journal_lines/{journalLineId}` (Phase 6)

```json
{
  "reference": "JE-2026-000001", "postingDate": "YYYY-MM-DD", "postedDate": "YYYY-MM-DD",
  "description": "...", "type": "journal", "reversalOf": "", "reversalReason": "",
  "relatedType": "", "relatedId": "", "idempotencyKey": "",
  "debitUnits": 100000, "creditUnits": 100000, "currency": "UGX", "status": "posted",
  "createdBy": "uid", "createdAt": "serverTimestamp", "postedAt": "serverTimestamp"
}
```

- `chart_of_accounts` uses the account `code` as its document ID with `type` in `asset | liability | equity | income | expense`, `normalBalance` derived server-side (`debit` for asset/expense, `credit` otherwise), and `system: true` for the seeded default chart.
- `journal_lines` store `{ journalEntryId, lineNumber, accountId, debitUnits, creditUnits, memo, postingDate, type, status }`. Each `journal_entries` document carries equal `debitUnits` and `creditUnits`; unbalanced submissions are rejected atomically.
- Reversals create a new `type: "reversal"` journal with swapped debit/credit lines, `reversalOf` and a mandatory audited `reversalReason`. Original entries are never edited or deleted.
- `transactions/{TXN-YYYY-######}` is the central register mirroring each posted journal line, with `accountId`, `direction` (`debit` = cash inflow for asset accounts, `credit` = outflow), `amountUnits`, `postedDate` and `journalEntryId`.

### `expenses/{EXP-YYYY-######}`, `cash_accounts`, `bank_accounts` and `bank_reconciliations` (Phase 6)

- `expenses` records `expenseDate`, `payee`, `description`, `categoryAccountId` (active expense account), `paymentAccountId` (active asset account), `amountUnits`, `paymentMethod`, `documentId` (confidential `expense-receipts` upload), `journalEntryId`, `idempotencyKey`, `status: "posted"`.
- `bank_reconciliations` records `bankAccountId`, `statementDate`, `openingBalanceUnits`, `inflowUnits`, `outflowUnits`, `bookBalanceUnits`, `statementClosingBalanceUnits`, `adjustmentsUnits`, `differenceUnits`, `status` (`reconciled` when difference is zero, otherwise `variance`), and `notes`. Book balances derive from posted `transactions`; reconciliation never edits posted records.

### `organisation_profile/public`, `system_settings/general`, `roles/{roleId}`, `branches/{code}` (Phase 8)

- `organisation_profile/public` is public-read for dynamic branding: `displayName`, `tagline`, `primaryColor`, `secondaryColor`, `accentColor`, `logoPath`, `darkLogoPath`, `logoUrl`, `darkLogoUrl`, `currency: "UGX"`, `timezone: "Africa/Kampala"`, `dateFormat: "DD/MM/YYYY"`. Until an official logo is uploaded by an authorised administrator, the OCSON text identity is displayed.
- `roles/{roleId}` stores `{ id, label, permissions: [...], system: boolean }`. Six default roles are seeded by first-admin bootstrap and cannot be modified; custom roles cannot grant `manage_users` or `change_settings`. Firestore rules resolve `hasPermission()` from the caller's role document, so role changes take effect immediately.
- `users/{uid}` and Firebase Auth custom claims are kept in sync for `role`, `active` and `branchId`. `branches/{code}` holds branch registry metadata. `numbering_series/{seriesId-year}` holds atomic sequence counters and is read-only in the UI. `audit_logs` is append-only and denied to all client writes.

## Transaction integrity rules for upcoming phases

- Use Firestore `runTransaction` for atomic balance checks, numbering increments and linked posting writes within Firestore transaction limits.
- Every financial posting carries a unique `reference` and an idempotency key stored under `numbering_series` or a dedicated `idempotency_keys` collection.
- Journal postings must satisfy `sum(debitUnits) === sum(creditUnits)` before commit.
- Operations exceeding transaction limits use a server-side state machine with explicit pending/posted/failed states and recovery handling; unrelated operations are never claimed to be atomic.
