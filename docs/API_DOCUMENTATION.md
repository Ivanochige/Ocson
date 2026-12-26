# Ocson — Cloud Functions API

All privileged calls use Firebase Functions v2 HTTPS **callable** functions (`firebase.functions().httpsCallable(name)`). Requests carry a Firebase Auth ID token automatically. Functions validate authentication, read `users/{uid}` for authoritative permissions, sanitise inputs, and return structured data. Errors use Firebase Functions error codes (`unauthenticated`, `permission-denied`, `invalid-argument`, `failed-precondition`, `internal`).

## Implemented in Phase 1

| Function | Auth | Permission | Input | Output |
| --- | --- | --- | --- | --- |
| `getPublicOrganisationProfile` | No | — | — | `{ profile, generatedAt }` — safe branding fields only |
| `bootstrapFirstAdmin` | Yes | One-time secret | `{ bootstrapSecret }` | `{ ok, role }` — fails if already completed |
| `getMySession` | Yes | Active user | — | `{ uid, role, permissions, custom, active, branchId, user, generatedAt }` — `user.profilePhotoUrl` is a 5-minute signed URL |
| `recordLoginActivity` | Yes | Active user | `{ event }` | `{ ok }` — writes authentication audit log |
| `getDashboardData` | Yes | `view_records` | `{ from?, to?, branchId?, productId?, transactionType?, accountStatus? }` | `{ generatedAt, hasLiveRecords, truncated, kpis, series, recentTransactions }` |
| `getNotifications` | Yes | Active user | `{ limit? }` | `{ items: [...] }` scoped to `visibleTo` containing caller UID |
| `markNotificationRead` | Yes | Recipient / role | `{ notificationId }` | `{ ok }` |

## Dashboard calculation notes

- `currency`: UGX, integer whole shillings (`...Units`).
- `outstandingPortfolio`: sum of `principalOutstandingUnits` on active/disbursed loans.
- `par`: `(outstanding principal of loans in arrears >30 days or status in_arrears / total outstanding principal) * 100` (PAR 30).
- `totalSavings`: net of posted `savings_transactions` (`deposit`/`withdrawal`/`interest`/`fee`) grouped by `savingsAccountId`.
- `totalCash`, `totalBank`, `totalIncome`, `totalExpenses`: derived from posted `journal_lines` joined to `chart_of_accounts` categories/subtypes.
- All aggregations use bounded reads (`MAX_ITEMS = 2000` per collection). If any bound is reached, `truncated: true` and a `truncationNotice` are returned so figures are never silently incomplete. Detailed reports will use pre-aggregated server-side ledgers in later phases.
- `hasLiveRecords: false` means no operational records exist; the UI displays an empty state rather than zeroed "live" figures.

## Implemented in Phase 2

| Function | Auth | Permission | Input | Output |
| --- | --- | --- | --- | --- |
| `createCustomer` | Yes | `create_records` | Validated customer fields (`firstName`, `lastName`, `phone` required; `nin`/`passportNumber`, `dateOfBirth`, `gender`, `email`, etc.) | `{ customerId, ok }` — atomic `CUS#####` allocation + audit |
| `updateCustomer` | Yes | `edit_records` | `{ customerId, ...fields, reason? }` (partial allowed) | `{ ok, customerId }` — previous/new values audited |
| `changeCustomerStatus` | Yes | `edit_records` | `{ customerId, status, reason }` | `{ ok, customerId, status }` — reason mandatory, audited |
| `searchCustomers` | Yes | `view_records` | `{ query?, status?, district?, assignedOfficerId?, cursor?, pageSize? }` | `{ items, hasMore, nextCursor, generatedAt }` — short-lived photo URLs |
| `getCustomerProfile` | Yes | `view_records` | `{ customerId }` | `{ customer, kyc, documents, savingsAccounts, savingsTransactions, loans, loanApplications, repayments, guarantors, collateral, communications, audit, generatedAt }` |
| `getCustomerStatement` | Yes | `view_records` | `{ customerId, from?, to? }` (`YYYY-MM-DD`) | `{ customer, branding, from, to, generatedAt, openingBalance, closingBalance, rows }` — posted transactions only |
| `getKycQueue` | Yes | `view_records` | `{ status?, limit? }` | `{ items, generatedAt }` |
| `reviewKycDocument` | Yes | `edit_records` | `{ documentId, verificationStatus, notes? }` | `{ ok, documentId, verificationStatus }` — audited |
| `recordCustomerCommunication` | Yes | `create_records` | `{ customerId, channel, subject, message }` | `{ ok, communicationId }` — audited |
| `createUploadTicket` | Yes | Folder-specific (`create_records`/`edit_records`/`change_settings` or self for staff folders; `access_confidential_documents` for confidential folders) | `{ folder, relatedId, fileName, contentType, size, purpose? }` | `{ ticketId, uploadPath, expiresInSeconds }` — 10-minute ticket |
| `completeUpload` | Yes | Ticket owner | `{ ticketId, documentCategory?, expiryDate? }` | `{ ok, recordId, storagePath, generatedAt }` — verifies object, writes metadata + audit |
| `getDocumentDownloadUrl` | Yes | `access_confidential_documents` or uploader | `{ documentId }` | `{ url, expiresInSeconds: 300, fileName, contentType }` — access audited |
| `getStaffDocuments` | Yes | Own record, `manage_users` or `access_confidential_documents` | `{ staffUid? }` | `{ staffUid, profilePhotoUrl, documents, generatedAt }` |
| `removeDocument` | Yes | Uploader, `archive_records` or `access_confidential_documents` | `{ documentId, reason }` | `{ ok }` — deletes Storage object, archives metadata, clears derived photo/branding path, audited |

### Secure upload sequence

1. Client validates file locally (JPG/PNG/WebP ≤ 3 MB, PDF ≤ 5 MB), compresses images and shows preview/progress.
2. `createUploadTicket` runs server RBAC, checks the related record exists and writes an `upload_tickets` document with exact path, owner, `maxBytes`, `allowedTypes` and 10-minute expiry.
3. Client uploads directly to `ticket.uploadPath` with `contentType`; `storage.rules` `validTicketWrite(folder, ticketId, fileName)` verifies ticket ownership, status, expiry, exact file name, size cap and content type.
4. `completeUpload` confirms the object exists in Storage, writes the authoritative Firestore metadata (`documents` + module-specific record) and an audit log entry, then marks the ticket `completed`.

## Implemented in Phase 3

All amounts are integer whole UGX; references are allocated atomically via `numbering_series`. Posted savings transactions are immutable; corrections use `reverseSavingsTransaction`.

| Function | Auth | Permission | Input | Output |
| --- | --- | --- | --- | --- |
| `createSavingsProduct` | Yes | `change_settings` | `{ code, name, description?, minOpeningBalanceUnits?, minDepositUnits?, maxDepositUnits?, interestRateAnnualBps?, interestPostingFrequency?, allowWithdrawal?, status? }` | `{ productId, ok }` |
| `updateSavingsProduct` | Yes | `change_settings` | `{ productId, ...fields }` | `{ ok, productId }` |
| `listSavingsProducts` | Yes | `view_records` | — | `{ items, generatedAt }` |
| `openSavingsAccount` | Yes | `create_records` | `{ customerId, productId, openingDepositUnits?, paymentMethod?, notes?, branchId? }` | `{ ok, accountId, openingTransaction }` — atomic account + opening deposit |
| `recordSavingsDeposit` | Yes | `create_records` | `{ accountId, amountUnits, paymentMethod?, notes?, idempotencyKey? }` | `{ ok, duplicate, transaction, balanceUnits }` |
| `recordSavingsWithdrawal` | Yes | `process_savings_withdrawals` | `{ accountId, amountUnits, paymentMethod?, notes?, idempotencyKey? }` | `{ ok, duplicate, transaction, balanceUnits }` — balance check |
| `postSavingsInterest` | Yes | `approve_transactions` | `{ accountId?, asOfDate?, rateOverrideBps?, notes? }` | `{ ok, results, postedCount, generatedAt }` — bounded batch of 100 active accounts |
| `reverseSavingsTransaction` | Yes | `reverse_transactions` | `{ transactionId, reason }` | `{ ok, reversal, balanceUnits }` — compensating posted entry |
| `getSavingsAccount` | Yes | `view_records` | `{ accountId }` | `{ account, customer, product, transactions, statement, computed, truncated, mismatch, generatedAt }` |
| `searchSavingsAccounts` | Yes | `view_records` | `{ query?, status?, customerId?, productId?, cursor?, pageSize? }` | `{ items, hasMore, nextCursor, generatedAt }` |
| `getSavingsStatement` | Yes | `view_records` | `{ accountId, from?, to? }` | `{ account, customer, product, branding, from, to, openingBalanceUnits, closingBalanceUnits, rows, truncated, mismatch, generatedAt }` |
| `getSavingsReceipt` | Yes | `view_records` | `{ transactionId }` | `{ transaction, account, customer, branding, generatedAt }` |

- Interest: `round(balanceUnits * annualRateBps * days / (10000 * 365))`, 100 bps = 1% p.a., days since last interest posting capped at 366.
- `derivedBalanceUnits` on `savings_accounts` is a server-only memo updated atomically with each posting; `getSavingsAccount`/`getSavingsStatement` derive balances from posted `savings_transactions` (bounded at 500 with `truncated` flag) and report any mismatch.

## Implemented in Phase 4

All amounts are integer whole UGX. Applications use `APP#####`; loans use `LN-YYYY-#####`; repayments use `RPY-YYYY-######`; reversals use `REV-YYYY-######`. Application assessment → approval → disbursement is enforced server-side. Schedules and repayment postings are immutable; corrections use compensating reversal entries.

| Function | Auth | Permission | Input | Output |
| --- | --- | --- | --- | --- |
| `createLoanProduct` | Yes | `change_settings` | `{ code, name, description?, minPrincipalUnits?, maxPrincipalUnits?, minTermMonths?, maxTermMonths?, interestRateAnnualBps?, interestMethod?, repaymentFrequency?, processingFeeBps?, processingFeeFlatUnits?, requireGuarantor?, requireCollateral?, status? }` | `{ productId, ok }` |
| `updateLoanProduct` | Yes | `change_settings` | `{ productId, ...fields }` | `{ ok, productId }` |
| `listLoanProducts` | Yes | `view_records` | — | `{ items, generatedAt }` |
| `createLoanApplication` | Yes | `create_records` | `{ customerId, productId, requestedPrincipalUnits, termMonths, purpose, notes?, branchId? }` | `{ ok, applicationId, preview }` — indicative schedule preview |
| `assessLoanApplication` | Yes | `approve_transactions` | `{ applicationId, riskRating, assessmentNotes, recommendedPrincipalUnits?, recommendedTermMonths? }` | `{ ok, applicationId, assessment }` |
| `approveLoanApplication` | Yes | `approve_transactions` | `{ applicationId, approvedPrincipalUnits, approvedTermMonths, interestRateAnnualBps?, approvalNotes? }` | `{ ok, applicationId, approval }` |
| `rejectLoanApplication` | Yes | `approve_transactions` | `{ applicationId, reason }` | `{ ok, applicationId }` |
| `searchLoanApplications` | Yes | `view_records` | `{ status?, customerId?, cursor?, pageSize? }` | `{ items, hasMore, nextCursor, generatedAt }` |
| `addGuarantor` | Yes | `create_records` | `{ customerId? / applicationId? / loanId?, fullName, phone?, nationalId?, relationship?, address?, incomeUnits?, commitmentUnits? }` | `{ ok, guarantorId }` |
| `addCollateral` | Yes | `create_records` | `{ customerId? / applicationId? / loanId?, collateralType, description, valuationUnits, serialNumber?, valuationDate?, location? }` | `{ ok, collateralId }` |
| `releaseCollateral` | Yes | `approve_transactions` | `{ collateralId, reason }` | `{ ok, collateralId }` — blocked if linked loan has outstanding |
| `getLoanCollateralAndGuarantors` | Yes | `view_records` | `{ loanId }` | `{ guarantors, collateral, generatedAt }` |
| `disburseLoan` | Yes | `disburse_loans` | `{ applicationId, paymentMethod?, disbursementDate?, notes?, idempotencyKey? }` | `{ ok, loanId, instalmentCount, totals, duplicate }` — atomic loan + immutable schedule |
| `recordLoanRepayment` | Yes | `receive_repayments` | `{ loanId, amountUnits, paymentMethod?, notes?, idempotencyKey? }` | `{ ok, duplicate, repayment, totalOutstanding, totalPaid, overpaymentUnits }` |
| `reverseLoanRepayment` | Yes | `reverse_transactions` | `{ repaymentId, reason }` | `{ ok, reversal, totalOutstanding }` — compensating posted entry |
| `getLoan` | Yes | `view_records` | `{ loanId }` | `{ loan, customer, product, application, schedule, repayments, position, arrears, guarantors, collateral, truncated, mismatch, generatedAt }` |
| `searchLoans` | Yes | `view_records` | `{ query?, status?, customerId?, productId?, arrearsOnly?, cursor?, pageSize? }` | `{ items, hasMore, nextCursor, generatedAt }` |
| `getLoanStatement` | Yes | `view_records` | `{ loanId, from?, to? }` | `{ loan, customer, product, branding, from, to, rows, outstandingUnits, arrears, generatedAt }` |
| `getLoanRepaymentReceipt` | Yes | `view_records` | `{ repaymentId }` | `{ repayment, loan, customer, branding, generatedAt }` |
| `searchLoanRepayments` | Yes | `view_records` | `{ loanId?, type?, limit 100 }` | `{ items, truncated, generatedAt }` |
| `getLoanAgreementData` | Yes | `view_records` | `{ loanId }` | `{ agreement, generatedAt }` — authoritative printable agreement payload + Google Docs config status |
| `createGoogleDocsLoanAgreement` | Yes | `approve_transactions` | `{ loanId }` | Refuses with `failed-precondition` until Google Docs API authorisation and template ID are configured |

- Repayment allocation priority: penalties → fees → interest → principal. Amounts exceeding total outstanding are stored as isolated `overpaymentUnits`, never silently applied.
- Arrears are derived from past-due instalments with outstanding balances; `derivedArrearsUnits` on `loans` is a server-only memo refreshed at posting/reversal time.

## Implemented in Phase 5

Group references: `GRP#####` (groups), `GM######` (meetings), `GST######` (savings postings), `GAPP#####` (group loan applications). Group disbursement reuses the `LN-YYYY-#####` series and creates one immutable individual loan per approved member allocation. All member allocations use largest-remainder integer UGX apportionment so totals always match exactly.

| Function | Auth | Permission | Input | Output |
| --- | --- | --- | --- | --- |
| `createGroup` | Yes | `create_records` | `{ name, code?, description?, meetingFrequency?, district?, branchId?, registrationDate?, minMembers?, maxMembers?, chairpersonCustomerId?, treasurerCustomerId?, secretaryCustomerId? }` | `{ ok, groupId }` |
| `updateGroup` | Yes | `edit_records` | `{ groupId, ...fields, status? }` | `{ ok, groupId }` — deactivation blocked with active loans/savings |
| `searchGroups` | Yes | `view_records` | `{ query?, status?, district?, startAfter?, pageSize? }` | `{ items, hasMore, nextCursor, generatedAt }` |
| `addGroupMember` | Yes | `create_records` | `{ groupId, customerId, role?, joinedDate? }` | `{ ok, memberId, reactivated }` |
| `removeGroupMember` | Yes | `edit_records` | `{ groupId, customerId, reason }` | `{ ok, groupId, customerId }` — blocked with outstanding group loan |
| `recordGroupMeeting` | Yes | `create_records` | `{ groupId, meetingDate, minutes, resolutions?, attendance?, savingsCollectedUnits?, loansRepaidUnits? }` | `{ ok, meetingId }` |
| `recordGroupSavingsDeposit` | Yes | `receive_repayments` | `{ groupId, customerId?, amountUnits, paymentMethod?, notes?, idempotencyKey? }` | `{ ok, duplicate, contribution, groupBalanceUnits }` |
| `recordGroupSavingsWithdrawal` | Yes | `process_savings_withdrawals` | `{ groupId, customerId?, amountUnits, paymentMethod?, notes, idempotencyKey? }` | `{ ok, duplicate, contribution, groupBalanceUnits }` — balance-checked |
| `reverseGroupSavingsContribution` | Yes | `reverse_transactions` | `{ contributionId, reason }` | `{ ok, duplicate, contribution }` — compensating signed posting |
| `createGroupLoanApplication` | Yes | `create_records` | `{ groupId, productId, requestedPrincipalUnits, termMonths, purpose, notes?, requestedAllocations? }` | `{ ok, applicationId, preview }` — requires ≥2 active members |
| `assessGroupLoanApplication` | Yes | `approve_transactions` | `{ applicationId, riskRating, assessmentNotes, recommendedPrincipalUnits?, recommendedTermMonths? }` | `{ ok, applicationId, status }` |
| `approveGroupLoanApplication` | Yes | `approve_transactions` | `{ applicationId, approvedPrincipalUnits, approvedTermMonths, interestRateAnnualBps?, allocations?, approvalNotes? }` | `{ ok, applicationId, approval }` — freezes per-member principal and fee shares |
| `rejectGroupLoanApplication` | Yes | `approve_transactions` | `{ applicationId, reason }` | `{ ok, applicationId }` |
| `searchGroupLoanApplications` | Yes | `view_records` | `{ status?, groupId?, cursor?, pageSize? }` | `{ items, hasMore, nextCursor, generatedAt }` |
| `disburseGroupLoan` | Yes | `disburse_loans` | `{ applicationId, paymentMethod?, disbursementDate?, notes?, idempotencyKey? }` | `{ ok, duplicate, loanIds, allocationCount, totalPrincipal, totalScheduled, allocations }` |
| `getGroup` | Yes | `view_records` | `{ groupId }` | `{ group, members, meetings, contributions, applications, allocations, loanPosition, savingsBalanceUnits, truncated, mismatch, generatedAt }` |
| `getGroupLoanAllocations` | Yes | `view_records` | `{ groupId?, loanId? }` | `{ items, totals, truncated, generatedAt }` |
| `getGroupStatement` | Yes | `view_records` | `{ groupId, from?, to? }` | `{ group, branding, from, to, rows, savingsBalanceUnits, loanPosition, generatedAt }` |

## Implemented in Phase 6

All journal amounts are integer UGX whole shillings. Journal references `JE-YYYY-######`, transaction register references `TXN-YYYY-######`, expense references `EXP-YYYY-######`. Every journal must balance (equal debit and credit totals); posted entries are immutable and corrected only by compensating reversal journals.

| Function | Auth | Permission | Input | Output |
| --- | --- | --- | --- | --- |
| `seedChartOfAccounts` | Yes | `change_settings` | `{}` | `{ ok, seeded, alreadyConfigured }` — seeds once only |
| `createAccount` | Yes | `change_settings` | `{ code, name, type, description? }` | `{ ok, accountId }` |
| `updateAccount` | Yes | `change_settings` | `{ accountId, name?, description?, status? }` | `{ ok, accountId }` — no deactivation with posted lines |
| `listChartOfAccounts` | Yes | `view_records` | `{}` | `{ items, generatedAt }` |
| `createAccountingPeriod` | Yes | `change_settings` | `{ name, startDate, endDate }` | `{ ok, periodId }` — rejects overlapping open periods |
| `closeAccountingPeriod` | Yes | `change_settings` | `{ periodId, reason }` | `{ ok, periodId }` |
| `listAccountingPeriods` | Yes | `view_records` | `{}` | `{ items, generatedAt }` |
| `createCashAccount` | Yes | `change_settings` | `{ name, branchId?, openingBalanceUnits? }` | `{ ok, cashAccountId }` |
| `createBankAccount` | Yes | `change_settings` | `{ accountName, institution, accountNumber, channelType?, openingBalanceUnits? }` | `{ ok, bankAccountId }` |
| `listCashAndBankAccounts` | Yes | `view_records` | `{}` | `{ cashAccounts, bankAccounts, generatedAt }` |
| `postJournalEntry` | Yes | `approve_transactions` | `{ postingDate?, description, type?, lines: [{ accountId, debitUnits, creditUnits, memo? }], idempotencyKey? }` | `{ ok, duplicate?, journalEntryId, reference, debitUnits, creditUnits, lines? }` |
| `reverseJournalEntry` | Yes | `reverse_transactions` | `{ journalEntryId, reason }` | `{ ok, duplicate?, reversalEntryId, reference, debitUnits }` |
| `getJournalEntry` | Yes | `view_records` | `{ journalEntryId }` | `{ entry, lines, generatedAt }` |
| `searchJournalEntries` | Yes | `view_records` | `{ from?, to?, type?, cursor?, pageSize? }` | `{ items, hasMore, nextCursor, generatedAt }` |
| `getGeneralLedger` | Yes | `view_records` | `{ accountId, from?, to? }` | `{ account, from, to, openingBalanceUnits, closingBalanceUnits, rows, truncated, generatedAt }` |
| `getTrialBalance` | Yes | `view_records` | `{ asOfDate? }` | `{ asOfDate, rows, totalDebitUnits, totalCreditUnits, balanced, truncated, generatedAt }` |
| `getFinancialStatements` | Yes | `view_financial_reports` | `{ from?, to? }` | `{ from, to, incomeStatement, balanceSheet, truncated, generatedAt }` |
| `getCashbook` | Yes | `view_records` | `{ accountId?, from?, to? }` | `{ books, from, to, generatedAt }` |
| `recordExpense` | Yes | `approve_transactions` | `{ expenseDate?, payee, description, categoryAccountId, paymentAccountId, amountUnits, paymentMethod?, notes?, documentId?, idempotencyKey? }` | `{ ok, duplicate?, expenseId, reference, journalEntryId }` |
| `searchExpenses` | Yes | `view_records` | `{ from?, to?, categoryAccountId?, cursor?, pageSize? }` | `{ items, hasMore, nextCursor, generatedAt }` |
| `attachExpenseReceipt` | Yes | `approve_transactions` | `{ expenseId, documentId }` | `{ ok, expenseId, documentId }` — receipt must be uploaded for this voucher |
| `recordBankReconciliation` | Yes | `approve_transactions` | `{ bankAccountId, statementDate, statementClosingBalanceUnits, adjustmentsUnits?, notes? }` | `{ ok, reconciliationId, bookBalanceUnits, differenceUnits, status }` |
| `getBankReconciliations` | Yes | `view_records` | `{ bankAccountId? }` | `{ items, generatedAt }` |

`createUploadTicket` now also accepts `folder: "expense-receipts"` (requires `approve_transactions` and `access_confidential_documents`), with `relatedId` set to the created expense voucher ID.

## Implemented in Phase 7

All report and export callables require `view_financial_reports`. Reads are bounded (`MAX_ITEMS = 2000`); a `truncated` flag is returned instead of silently omitting records.

| Function | Auth | Permission | Input | Output |
| --- | --- | --- | --- | --- |
| `getPortfolioReport` | Yes | `view_financial_reports` | `{ from?, to?, branchId?, assignedOfficerId? }` | `{ from, to, columns, rows, summary, truncated, generatedAt }` |
| `getSavingsReport` | Yes | `view_financial_reports` | `{ from?, to?, productId? }` | `{ from, to, columns, rows, summary, truncated, generatedAt }` |
| `getArrearsReport` | Yes | `view_financial_reports` | `{ asOfDate? }` | `{ asOfDate, agingBuckets, columns, rows, summary, truncated, generatedAt }` |
| `getGroupReport` | Yes | `view_financial_reports` | `{}` | `{ columns, rows, summary, truncated, generatedAt }` |
| `getCashflowReport` | Yes | `view_financial_reports` | `{ from?, to?, accountId? }` | `{ from, to, columns, rows, summary, truncated, generatedAt }` |
| `getJournalReport` | Yes | `view_financial_reports` | `{ from?, to? }` | `{ from, to, columns, rows, summary, truncated, generatedAt }` |
| `exportReport` | Yes | `view_financial_reports` | `{ reportType, format: "csv" \| "pdf-data", filters? }` | `{ ok, fileName, contentType, content?, pdfData?, summary, truncated, generatedAt }` — `reportType` also accepts `trial_balance` |

Email callables:

| Function | Auth | Permission | Input | Output |
| --- | --- | --- | --- | --- |
| `getEmailProviderStatus` | Yes | `view_records` | `{}` | `{ configured, provider, fromAddress, generatedAt }` — never exposes secrets |
| `queueCustomerEmail` | Yes | `create_records` | `{ customerId, subject, body, category? }` | `{ ok, emailId, status, providerConfigured }` — `pending_provider` when unconfigured |
| `getEmailQueue` | Yes | `view_records` | `{ status? }` | `{ items, configured, provider, fromAddress, generatedAt }` |
| `sendQueuedEmails` | Yes | `manage_users` | `{ limit? }` | `{ ok, attempted, sent, failed, generatedAt }` — requires `OCSON_EMAIL_API_KEY`, `OCSON_EMAIL_FROM`, `OCSON_EMAIL_ENDPOINT` secrets |

## Implemented in Phase 8

| Function | Auth | Permission | Input | Output |
| --- | --- | --- | --- | --- |
| `getSystemSettings` | Yes | `change_settings` | `{}` | `{ profile, general, roles, permissions, branches, numberingSeries, generatedAt }` |
| `updateOrganisationBranding` | Yes | `change_settings` | `{ displayName?, tagline?, primaryColor?, secondaryColor?, accentColor? }` | `{ ok, profile }` — hex colours only |
| `clearOrganisationLogo` | Yes | `change_settings` | `{}` | `{ ok, profile }` — reverts to OCSON text identity |
| `updateSystemSettings` | Yes | `change_settings` | `{ defaultBranchId?, supportEmail?, supportPhone?, defaultTheme?, sessionTimeoutMinutes? }` | `{ ok, general }` — currency/timezone/date format are immutable |
| `createCustomRole` | Yes | `manage_users` | `{ roleId, label, permissions }` | `{ ok, role }` — cannot grant `manage_users` or `change_settings` |
| `updateCustomRole` | Yes | `manage_users` | `{ roleId, label?, permissions? }` | `{ ok, role }` — default roles immutable |
| `deleteCustomRole` | Yes | `manage_users` | `{ roleId }` | `{ ok, roleId }` — blocked while assigned |
| `listUsers` | Yes | `manage_users` | `{ limit? }` | `{ items, truncated, generatedAt }` |
| `updateUserRole` | Yes | `manage_users` | `{ uid, role }` | `{ ok, uid, role }` — updates Auth claims + Firestore |
| `setUserActive` | Yes | `manage_users` | `{ uid, active }` | `{ ok, uid, active }` — protects last active Super Admin |
| `getBranches` | Yes | `view_records` | `{}` | `{ items, generatedAt }` |
| `createBranch` | Yes | `manage_branches` | `{ code, name, district?, phone? }` | `{ ok, branchId }` |
| `updateBranch` | Yes | `manage_branches` | `{ code, name?, district?, phone?, status? }` | `{ ok, branchId }` |
| `getNumberingSeries` | Yes | `view_records` | `{}` | `{ items, note, generatedAt }` — read-only |
| `getAuditLogs` | Yes | `view_audit_logs` | `{ action?, module?, severity?, uid?, from?, to?, limit? }` | `{ items, generatedAt }` |

Official logo uploads use `createUploadTicket` with `folder: "organisation-branding"`, `relatedId: "public"`, and `purpose: "logo"` or `"darkLogo"`, followed by `completeUpload`. Logos are public-read for login and branding resolution; all other uploaded files are confidential and served via short-lived signed URLs.

## Planned functions (later phases)

Operational-to-ledger automatic posting integration (to be verified against the Firebase emulator before enabling).
