"use strict";

const { onCall } = require("firebase-functions/v2/https");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { runtimeOptions } = require("../config");
const { onAuthorisedCall, cleanString, getClientIp, isoNow } = require("../utilities/http");
const { writeAudit } = require("../audit");
const {
  amountUnits, dateOnly, enumValue, requiredString, optionalString
} = require("../utilities/validation");
const { dateKey } = require("../reports/dashboard");
const {
  ACCOUNT_TYPES, normalBalanceFor, normaliseJournalLines, reversalLines,
  trialBalance, buildFinancialStatements, buildCashbook, reconciliationVariance, toUnits
} = require("./ledger");
const { writeJournalInTx } = require("./posting");
const { reserveNumbers } = require("../utilities/numbering");

const db = getFirestore();
const ACCOUNT_STATUSES = ["active", "inactive"];
const PERIOD_STATUSES = ["open", "closed"];
const MAX_LINES = 2000;

const DEFAULT_CHART = [
  { code: "1000", name: "Cash on Hand", type: "asset", description: "Till and office cash floating funds" },
  { code: "1010", name: "Bank Accounts", type: "asset", description: "Bank current and savings accounts" },
  { code: "1020", name: "Mobile Money Accounts", type: "asset", description: "Mobile money merchant and agent wallets" },
  { code: "1100", name: "Loans Receivable", type: "asset", description: "Principal outstanding on disbursed loans" },
  { code: "1110", name: "Interest Receivable", type: "asset", description: "Accrued interest not yet collected" },
  { code: "1200", name: "Savings Advances / Other Receivables", type: "asset", description: "Staff advances and other receivables" },
  { code: "1500", name: "Fixed Assets", type: "asset", description: "Property, equipment and furniture" },
  { code: "2000", name: "Customer Savings Payable", type: "liability", description: "Individual customer savings balances" },
  { code: "2100", name: "Group Savings Payable", type: "liability", description: "Solidarity group savings balances" },
  { code: "2200", name: "Accrued Liabilities", type: "liability", description: "Unpaid expenses and obligations" },
  { code: "3000", name: "Organisation Capital", type: "equity", description: "Owner capital contributions" },
  { code: "3100", name: "Retained Earnings", type: "equity", description: "Accumulated prior-period results" },
  { code: "4000", name: "Loan Interest Income", type: "income", description: "Interest earned on loan portfolios" },
  { code: "4010", name: "Loan Processing Fees", type: "income", description: "Fees charged on loan approval" },
  { code: "4100", name: "Other Operating Income", type: "income", description: "Other legitimate operating income" },
  { code: "5000", name: "Staff Salaries & Allowances", type: "expense", description: "Employee compensation" },
  { code: "5010", name: "Transport & Fuel", type: "expense", description: "Field travel and transport costs" },
  { code: "5020", name: "Utilities & Rent", type: "expense", description: "Power, water, internet and office rent" },
  { code: "5030", name: "Loan Losses & Write-offs", type: "expense", description: "Approved loan impairment and write-offs" },
  { code: "5090", name: "General Administration", type: "expense", description: "Other operating expenses" }
];

function isoOf(value) {
  if (!value) return null;
  return value.toDate ? value.toDate().toISOString() : (value instanceof Date ? value.toISOString() : value);
}
function dateToday() { return dateKey(new Date()); }
function requiredId(data, field) { return cleanString(data[field] || "", 150, field); }

function publicAccount(doc) {
  const v = doc.data();
  return {
    accountId: doc.id, code: v.code || "", name: v.name || "", type: v.type || "asset",
    normalBalance: v.normalBalance || normalBalanceFor(v.type || "asset"),
    description: v.description || "", system: v.system === true, status: v.status || "active",
    createdBy: v.createdBy || "", createdAt: isoOf(v.createdAt), updatedAt: isoOf(v.updatedAt)
  };
}
function publicPeriod(doc) {
  const v = doc.data();
  return {
    periodId: doc.id, name: v.name || "", startDate: v.startDate || "", endDate: v.endDate || "",
    status: v.status || "open", closedReason: v.closedReason || "",
    closedBy: v.closedBy || "", closedAt: isoOf(v.closedAt),
    createdBy: v.createdBy || "", createdAt: isoOf(v.createdAt)
  };
}
function publicEntry(doc) {
  const v = doc.data();
  return {
    journalEntryId: doc.id, reference: v.reference || "", postingDate: v.postingDate || "",
    description: v.description || "", type: v.type || "journal",
    reversalOf: v.reversalOf || "", reversalReason: v.reversalReason || "",
    relatedType: v.relatedType || "", relatedId: v.relatedId || "",
    debitUnits: v.debitUnits || 0, creditUnits: v.creditUnits || 0,
    currency: "UGX", status: v.status || "posted", idempotencyKey: v.idempotencyKey || "",
    createdBy: v.createdBy || "", createdAt: isoOf(v.createdAt), postedAt: isoOf(v.postedAt), postedDate: v.postedDate || ""
  };
}
function publicLine(doc) {
  const v = doc.data();
  return {
    journalLineId: doc.id, journalEntryId: v.journalEntryId || "", lineNumber: v.lineNumber || 0,
    accountId: v.accountId, debitUnits: v.debitUnits || 0, creditUnits: v.creditUnits || 0,
    memo: v.memo || "", postingDate: v.postingDate || "", type: v.type || "journal",
    status: v.status || "posted", relatedType: v.relatedType || "", relatedId: v.relatedId || "",
    createdBy: v.createdBy || "", createdAt: isoOf(v.createdAt)
  };
}
function publicCashAccount(doc) {
  const v = doc.data();
  return {
    cashAccountId: doc.id, name: v.name || "", branchId: v.branchId || "",
    currency: "UGX", openingBalanceUnits: v.openingBalanceUnits || 0,
    status: v.status || "active", createdBy: v.createdBy || "", createdAt: isoOf(v.createdAt)
  };
}
function publicBankAccount(doc) {
  const v = doc.data();
  return {
    bankAccountId: doc.id, accountName: v.accountName || "", institution: v.institution || "",
    accountNumber: v.accountNumber || "", channelType: v.channelType || "bank",
    currency: "UGX", openingBalanceUnits: v.openingBalanceUnits || 0,
    status: v.status || "active", createdBy: v.createdBy || "", createdAt: isoOf(v.createdAt)
  };
}
function publicTransaction(doc) {
  const v = doc.data();
  return {
    transactionId: doc.id, reference: v.reference || "", journalEntryId: v.journalEntryId || "",
    accountId: v.accountId || "", direction: v.direction || "debit", amountUnits: v.amountUnits || 0,
    postingDate: v.postingDate || "", postedDate: v.postedDate || "", description: v.description || "",
    type: v.type || "journal", relatedType: v.relatedType || "", relatedId: v.relatedId || "",
    reversalOf: v.reversalOf || "", currency: "UGX", status: v.status || "posted",
    createdBy: v.createdBy || "", postedAt: isoOf(v.postedAt)
  };
}

async function loadAccounts() {
  const snap = await db.collection("chart_of_accounts").orderBy("code").limit(500).get();
  return snap.docs.map(publicAccount);
}
async function loadPostedLines({ from = "", to = "" } = {}) {
  let q = db.collection("journal_lines").where("status", "==", "posted").orderBy("postingDate");
  if (from) q = q.startAt(from);
  const snap = await q.limit(MAX_LINES).get();
  const docs = from ? snap.docs : snap.docs;
  return { lines: docs.map(publicLine), truncated: snap.docs.length >= MAX_LINES };
}
async function loadPostedLinesUpTo(to) {
  let q = db.collection("journal_lines").where("status", "==", "posted").orderBy("postingDate");
  if (to) q = q.endAt(to);
  const snap = await q.limit(MAX_LINES).get();
  return { lines: snap.docs.map(publicLine), truncated: snap.docs.length >= MAX_LINES };
}

/** Enforce an open accounting period when periods have been configured. */
async function assertOpenPeriod(tx, postingDate) {
  const snap = await tx.get(db.collection("accounting_periods").limit(100));
  const periods = snap.docs.map(publicPeriod);
  if (!periods.length) return;
  const covering = periods.find(p => p.startDate <= postingDate && p.endDate >= postingDate);
  if (!covering || covering.status !== "open") {
    throw new Error("failed-precondition: No open accounting period covers this posting date.");
  }
}

/* -------------------------------------------------------------------------- */
/* Chart of accounts                                                           */
/* -------------------------------------------------------------------------- */

const seedChartOfAccounts = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const result = await db.runTransaction(async tx => {
    const existing = await tx.get(db.collection("chart_of_accounts").limit(1));
    if (!existing.empty) return { seeded: 0, alreadyConfigured: true };
    const now = FieldValue.serverTimestamp();
    for (const item of DEFAULT_CHART) {
      tx.set(db.collection("chart_of_accounts").doc(item.code), {
        code: item.code, name: item.name, type: item.type,
        normalBalance: normalBalanceFor(item.type), description: item.description,
        system: true, status: "active", createdBy: context.uid, createdAt: now, updatedAt: now
      });
    }
    return { seeded: DEFAULT_CHART.length, alreadyConfigured: false };
  });
  await writeAudit({
    uid: context.uid, username: context.email, action: "chart_of_accounts_seeded",
    module: "accounting", newValue: result, ip: getClientIp(request)
  });
  return { ok: true, ...result };
}, { permission: "change_settings" }));

const createAccount = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const code = requiredString(data.code, "Account code", 30);
  const name = requiredString(data.name, "Account name", 200);
  const type = enumValue(data.type, ACCOUNT_TYPES, "Account type", true);
  const description = optionalString(data.description, "Description", 500);
  if (!/^[A-Za-z0-9-]+$/.test(code)) throw new Error("invalid-argument: Account code may contain letters, digits and hyphens only.");
  const docId = code;
  const account = await db.runTransaction(async tx => {
    const existing = await tx.get(db.collection("chart_of_accounts").doc(docId));
    if (existing.exists) throw new Error("already-exists: An account with this code already exists.");
    const payload = {
      code, name, type, normalBalance: normalBalanceFor(type), description,
      system: false, status: "active", createdBy: context.uid,
      createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp()
    };
    tx.set(db.collection("chart_of_accounts").doc(docId), payload);
    return { accountId: docId, ...payload };
  });
  await writeAudit({
    uid: context.uid, username: context.email, action: "account_created",
    module: "accounting", recordId: docId, newValue: account, ip: getClientIp(request)
  });
  return { ok: true, accountId: docId };
}, { permission: "change_settings" }));

const updateAccount = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const accountId = requiredId(data, "accountId");
  const patch = {};
  if (data.name !== undefined) patch.name = requiredString(data.name, "Account name", 200);
  if (data.description !== undefined) patch.description = optionalString(data.description, "Description", 500);
  if (data.status !== undefined) patch.status = enumValue(data.status, ACCOUNT_STATUSES, "Account status", true);
  if (!Object.keys(patch).length) throw new Error("invalid-argument: No fields to update.");
  const before = await db.runTransaction(async tx => {
    const doc = await tx.get(db.collection("chart_of_accounts").doc(accountId));
    if (!doc.exists) throw new Error("not-found: Account not found.");
    const prev = publicAccount(doc);
    if (patch.status === "inactive") {
      const lines = await tx.get(db.collection("journal_lines").where("accountId", "==", accountId).limit(MAX_LINES));
      if (!lines.empty) throw new Error("failed-precondition: Accounts with posted journal lines cannot be deactivated.");
    }
    tx.update(doc.ref, { ...patch, updatedBy: context.uid, updatedAt: FieldValue.serverTimestamp() });
    return prev;
  });
  await writeAudit({
    uid: context.uid, username: context.email, action: "account_updated", module: "accounting",
    recordId: accountId, previousValue: before, newValue: patch, ip: getClientIp(request)
  });
  return { ok: true, accountId };
}, { permission: "change_settings" }));

const listChartOfAccounts = onCall(runtimeOptions, onAuthorisedCall(async () => {
  return { items: await loadAccounts(), generatedAt: isoNow() };
}, { permission: "view_records" }));

/* -------------------------------------------------------------------------- */
/* Accounting periods, cash and bank accounts                                  */
/* -------------------------------------------------------------------------- */

const createAccountingPeriod = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const name = requiredString(data.name, "Period name", 120);
  const startDate = dateOnly(data.startDate || "", "Start date", true);
  const endDate = dateOnly(data.endDate || "", "End date", true);
  if (endDate < startDate) throw new Error("invalid-argument: End date cannot precede start date.");
  const periodId = await db.runTransaction(async tx => {
    const snap = await tx.get(db.collection("accounting_periods").limit(100));
    for (const d of snap.docs) {
      const p = d.data();
      if (p.status !== "open") continue;
      if (startDate <= p.endDate && endDate >= p.startDate) {
        throw new Error("already-exists: Period overlaps an existing open accounting period.");
      }
    }
    const ref = db.collection("accounting_periods").doc();
    tx.set(ref, {
      name, startDate, endDate, status: "open", closedReason: "", closedBy: "", closedAt: null,
      createdBy: context.uid, createdAt: FieldValue.serverTimestamp()
    });
    return ref.id;
  });
  await writeAudit({
    uid: context.uid, username: context.email, action: "accounting_period_created",
    module: "accounting", recordId: periodId, newValue: { name, startDate, endDate }, ip: getClientIp(request)
  });
  return { ok: true, periodId };
}, { permission: "change_settings" }));

const closeAccountingPeriod = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const periodId = requiredId(data, "periodId");
  const reason = requiredString(data.reason, "Closure reason", 500);
  if (!periodId) throw new Error("invalid-argument: periodId is required.");
  const ref = db.collection("accounting_periods").doc(periodId);
  const doc = await ref.get();
  if (!doc.exists) throw new Error("not-found: Accounting period not found.");
  if (doc.data().status === "closed") throw new Error("failed-precondition: Period is already closed.");
  await ref.update({
    status: "closed", closedReason: reason, closedBy: context.uid,
    closedAt: FieldValue.serverTimestamp()
  });
  await writeAudit({
    uid: context.uid, username: context.email, action: "accounting_period_closed", module: "accounting",
    recordId: periodId, previousValue: { status: "open" }, newValue: { status: "closed", reason },
    ip: getClientIp(request), severity: "warning"
  });
  return { ok: true, periodId };
}, { permission: "change_settings" }));

const listAccountingPeriods = onCall(runtimeOptions, onAuthorisedCall(async () => {
  const snap = await db.collection("accounting_periods").limit(100).get();
  return { items: snap.docs.map(publicPeriod), generatedAt: isoNow() };
}, { permission: "view_records" }));

const createCashAccount = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const name = requiredString(data.name, "Cash account name", 120);
  const branchId = optionalString(data.branchId, "Branch", 100);
  const openingBalanceUnits = data.openingBalanceUnits !== undefined
    ? amountUnits(data.openingBalanceUnits, "Opening balance", { allowZero: true }) : 0;
  const ref = db.collection("cash_accounts").doc();
  await ref.set({
    name, branchId, currency: "UGX", openingBalanceUnits, status: "active",
    createdBy: context.uid, createdAt: FieldValue.serverTimestamp()
  });
  await writeAudit({
    uid: context.uid, username: context.email, action: "cash_account_created",
    module: "accounting", recordId: ref.id, newValue: { name, branchId, openingBalanceUnits },
    ip: getClientIp(request)
  });
  return { ok: true, cashAccountId: ref.id };
}, { permission: "change_settings" }));

const createBankAccount = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const accountName = requiredString(data.accountName, "Account name", 150);
  const institution = requiredString(data.institution, "Institution", 150);
  const accountNumber = requiredString(data.accountNumber, "Account number", 60);
  const channelType = enumValue(data.channelType, ["bank", "mobile_money"], "Channel type") || "bank";
  const openingBalanceUnits = data.openingBalanceUnits !== undefined
    ? amountUnits(data.openingBalanceUnits, "Opening balance", { allowZero: true }) : 0;
  const ref = db.collection("bank_accounts").doc();
  await ref.set({
    accountName, institution, accountNumber, channelType, currency: "UGX",
    openingBalanceUnits, status: "active", createdBy: context.uid,
    createdAt: FieldValue.serverTimestamp()
  });
  await writeAudit({
    uid: context.uid, username: context.email, action: "bank_account_created", module: "accounting",
    recordId: ref.id, newValue: { accountName, institution, channelType, openingBalanceUnits },
    ip: getClientIp(request)
  });
  return { ok: true, bankAccountId: ref.id };
}, { permission: "change_settings" }));

const listCashAndBankAccounts = onCall(runtimeOptions, onAuthorisedCall(async () => {
  const [cash, bank] = await Promise.all([
    db.collection("cash_accounts").orderBy("name").limit(100).get(),
    db.collection("bank_accounts").orderBy("accountName").limit(100).get()
  ]);
  return {
    cashAccounts: cash.docs.map(publicCashAccount),
    bankAccounts: bank.docs.map(publicBankAccount),
    generatedAt: isoNow()
  };
}, { permission: "view_records" }));

/* -------------------------------------------------------------------------- */
/* Double-entry posting & reversal                                              */
/* -------------------------------------------------------------------------- */

const postJournalEntry = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const postingDate = dateOnly(data.postingDate || "", "Posting date") || dateToday();
  const description = requiredString(data.description, "Journal description", 500);
  const relatedType = optionalString(data.relatedType, "Related type", 60);
  const relatedId = optionalString(data.relatedId, "Related ID", 150);
  const idempotencyKey = optionalString(data.idempotencyKey, "Idempotency key", 120);
  const type = enumValue(data.type, ["journal", "adjustment", "expense"], "Entry type") || "journal";
  // Validate line arithmetic before opening the transaction.
  normaliseJournalLines(data.lines);
  const accountIds = [...new Set((data.lines || []).map(l => cleanString(l.accountId || "", 60, "accountId")))];

  const result = await db.runTransaction(async tx => {
    if (idempotencyKey) {
      const dup = await tx.get(db.collection("journal_entries").where("idempotencyKey", "==", idempotencyKey).limit(1));
      if (!dup.empty) return { duplicate: true, ...publicEntry(dup.docs[0]) };
    }
    const [periods, accountDocs] = await Promise.all([
      tx.get(db.collection("accounting_periods").limit(100)),
      Promise.all(accountIds.map(id => tx.get(db.collection("chart_of_accounts").doc(id))))
    ]);
    const periodList = periods.docs.map(publicPeriod);
    if (periodList.length) {
      const covering = periodList.find(p => p.startDate <= postingDate && p.endDate >= postingDate);
      if (!covering || covering.status !== "open") {
        throw new Error("failed-precondition: No open accounting period covers this posting date.");
      }
    }
    for (const d of accountDocs) {
      if (!d.exists || d.data().status !== "active") throw new Error("failed-precondition: All journal accounts must exist and be active.");
    }
    return {
      duplicate: false,
      ...await writeJournalInTx(tx, {
        lines: data.lines, postingDate, description, type,
        relatedType, relatedId, idempotencyKey, context
      })
    };
  });
  if (!result.duplicate) {
    await writeAudit({
      uid: context.uid, username: context.email, action: "journal_posted", module: "accounting",
      recordId: result.journalEntryId, newValue: {
        description, postingDate, debitUnits: result.debitUnits, creditUnits: result.creditUnits
      }, ip: getClientIp(request)
    });
  }
  return { ok: true, ...result };
}, { permission: "approve_transactions" }));

const reverseJournalEntry = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const journalEntryId = requiredId(data, "journalEntryId");
  const reason = requiredString(data.reason, "Reversal reason", 500);
  if (!journalEntryId) throw new Error("invalid-argument: journalEntryId is required.");
  const result = await db.runTransaction(async tx => {
    const [entryDoc, linesSnap, priorSnap, periods] = await Promise.all([
      tx.get(db.collection("journal_entries").doc(journalEntryId)),
      tx.get(db.collection("journal_lines").where("journalEntryId", "==", journalEntryId).limit(50)),
      tx.get(db.collection("journal_entries").where("reversalOf", "==", journalEntryId).limit(1)),
      tx.get(db.collection("accounting_periods").limit(100))
    ]);
    if (!entryDoc.exists) throw new Error("not-found: Journal entry not found.");
    if (!priorSnap.empty) return { duplicate: true, reversalEntryId: priorSnap.docs[0].id };
    const orig = publicEntry(entryDoc);
    if (orig.status !== "posted" || orig.type === "reversal") {
      throw new Error("failed-precondition: Only a posted non-reversal journal can be reversed.");
    }
    const periodList = periods.docs.map(publicPeriod);
    if (periodList.length) {
      const covering = periodList.find(p => p.startDate <= dateToday() && p.endDate >= dateToday());
      if (!covering || covering.status !== "open") {
        throw new Error("failed-precondition: No open accounting period for the reversal date.");
      }
    }
    const lines = linesSnap.docs.map(publicLine);
    const posted = await writeJournalInTx(tx, {
      lines: reversalLines(lines), postingDate: dateToday(),
      description: `Reversal of ${orig.reference}: ${reason}`,
      type: "reversal", reversalOf: journalEntryId, reversalReason: reason,
      relatedType: orig.relatedType, relatedId: orig.relatedId, context
    });
    return { duplicate: false, reversalEntryId: posted.journalEntryId, reference: posted.reference, debitUnits: posted.debitUnits };
  });
  if (!result.duplicate) {
    await writeAudit({
      uid: context.uid, username: context.email, action: "journal_reversed", module: "accounting",
      recordId: journalEntryId, newValue: { ...result, reason }, ip: getClientIp(request), severity: "warning"
    });
  }
  return { ok: true, ...result };
}, { permission: "reverse_transactions" }));

const getJournalEntry = onCall(runtimeOptions, onAuthorisedCall(async (data, context) => {
  const journalEntryId = requiredId(data, "journalEntryId");
  if (!journalEntryId) throw new Error("invalid-argument: journalEntryId is required.");
  const [entryDoc, linesSnap] = await Promise.all([
    db.collection("journal_entries").doc(journalEntryId).get(),
    db.collection("journal_lines").where("journalEntryId", "==", journalEntryId).orderBy("lineNumber").limit(50).get()
  ]);
  if (!entryDoc.exists) throw new Error("not-found: Journal entry not found.");
  return { entry: publicEntry(entryDoc), lines: linesSnap.docs.map(publicLine), generatedAt: isoNow() };
}, { permission: "view_records" }));

const searchJournalEntries = onCall(runtimeOptions, onAuthorisedCall(async (data, context) => {
  const from = dateOnly(data.from || "", "From date");
  const to = dateOnly(data.to || "", "To date");
  const type = enumValue(data.type, ["journal", "reversal", "expense", "adjustment"], "Entry type");
  const pageSize = Math.min(50, Math.max(1, Math.round(Number(data.pageSize) || 20)));
  let q = db.collection("journal_entries").orderBy("postedAt", "desc");
  if (type) q = q.where("type", "==", type);
  if (from) q = q.where("postingDate", ">=", from);
  if (to) q = q.where("postingDate", "<=", to);
  const cursor = cleanString(data.cursor || "", 150, "cursor");
  if (cursor) {
    const snap = await db.collection("journal_entries").doc(cursor).get();
    if (snap.exists) q = q.startAfter(snap);
  }
  const raw = await q.limit(pageSize + 1).get();
  const docs = raw.docs.slice(0, pageSize);
  return {
    items: docs.map(publicEntry), hasMore: raw.docs.length > pageSize,
    nextCursor: raw.docs.length > pageSize ? docs[docs.length - 1].id : "",
    generatedAt: isoNow()
  };
}, { permission: "view_records" }));

/* -------------------------------------------------------------------------- */
/* General ledger, trial balance and financial statements                      */
/* -------------------------------------------------------------------------- */

const getGeneralLedger = onCall(runtimeOptions, onAuthorisedCall(async (data, context) => {
  const accountId = requiredId(data, "accountId");
  const from = dateOnly(data.from || "", "From date");
  const to = dateOnly(data.to || "", "To date");
  if (!accountId) throw new Error("invalid-argument: accountId is required.");
  const accountDoc = await db.collection("chart_of_accounts").doc(accountId).get();
  if (!accountDoc.exists) throw new Error("not-found: Account not found.");
  const account = publicAccount(accountDoc);
  const snap = await db.collection("journal_lines")
    .where("accountId", "==", accountId).where("status", "==", "posted")
    .orderBy("postingDate").limit(MAX_LINES).get();
  const all = snap.docs.map(publicLine);
  // General ledger running balance is expressed in the account's normal-balance convention.
  const sign = account.normalBalance === "debit" ? 1 : -1;
  let balance = 0;
  const lines = all.map(l => {
    balance += sign * (l.debitUnits - l.creditUnits);
    return { ...l, balanceUnits: balance };
  });
  const openingBalanceUnits = from
    ? lines.filter(l => l.postingDate < from).reduce((s, l) => s + sign * (l.debitUnits - l.creditUnits), 0)
    : 0;
  const scoped = lines.filter(l => (!from || l.postingDate >= from) && (!to || l.postingDate <= to));
  const closingBalanceUnits = scoped.length ? scoped[scoped.length - 1].balanceUnits : openingBalanceUnits;
  return {
    account, from, to, openingBalanceUnits, closingBalanceUnits,
    rows: scoped, truncated: snap.docs.length >= MAX_LINES, generatedAt: isoNow()
  };
}, { permission: "view_records" }));

const getTrialBalance = onCall(runtimeOptions, onAuthorisedCall(async (data, context) => {
  const asOfDate = dateOnly(data.asOfDate || "", "As-of date") || dateToday();
  const [accounts, { lines, truncated }] = await Promise.all([loadAccounts(), loadPostedLinesUpTo(asOfDate)]);
  const tb = trialBalance(accounts, lines, asOfDate);
  return { asOfDate, ...tb, truncated, generatedAt: isoNow() };
}, { permission: "view_records" }));

const getFinancialStatements = onCall(runtimeOptions, onAuthorisedCall(async (data, context) => {
  const from = dateOnly(data.from || "", "From date");
  const to = dateOnly(data.to || "", "To date") || dateToday();
  const [accounts, { lines, truncated }] = await Promise.all([loadAccounts(), loadPostedLinesUpTo(to)]);
  const statements = buildFinancialStatements(accounts, lines, { from, to });
  return { ...statements, truncated, generatedAt: isoNow() };
}, { permission: "view_financial_reports" }));

const getCashbook = onCall(runtimeOptions, onAuthorisedCall(async (data, context) => {
  const from = dateOnly(data.from || "", "From date");
  const to = dateOnly(data.to || "", "To date");
  const accountId = cleanString(data.accountId || "", 150, "accountId");
  const [cashAccounts, bankAccounts] = await Promise.all([
    db.collection("cash_accounts").limit(100).get(),
    db.collection("bank_accounts").limit(100).get()
  ]);
  const accounts = [
    ...cashAccounts.docs.map(d => ({ accountId: d.id, ...publicCashAccount(d) })),
    ...bankAccounts.docs.map(d => ({ accountId: d.id, ...publicBankAccount(d) }))
  ].filter(a => !accountId || a.accountId === accountId);
  if (accountId && !accounts.length) throw new Error("not-found: Cash or bank account not found.");
  const results = await Promise.all(accounts.map(async a => {
    let q = db.collection("transactions").where("accountId", "==", a.accountId)
      .where("status", "==", "posted").orderBy("postedDate");
    if (from) q = q.startAt(from);
    const snap = await q.limit(MAX_LINES).get();
    return buildCashbook(a, snap.docs.map(publicTransaction), { from, to });
  }));
  return { books: results, from, to, generatedAt: isoNow() };
}, { permission: "view_records" }));

/* -------------------------------------------------------------------------- */
/* Expense vouchers and bank reconciliation                                    */
/* -------------------------------------------------------------------------- */

function publicExpense(doc) {
  const v = doc.data();
  return {
    expenseId: doc.id, reference: v.reference || "", expenseDate: v.expenseDate || "",
    payee: v.payee || "", description: v.description || "", notes: v.notes || "",
    categoryAccountId: v.categoryAccountId || "", paymentAccountId: v.paymentAccountId || "",
    amountUnits: v.amountUnits || 0, paymentMethod: v.paymentMethod || "",
    documentId: v.documentId || "", journalEntryId: v.journalEntryId || "",
    idempotencyKey: v.idempotencyKey || "", status: v.status || "posted",
    createdBy: v.createdBy || "", createdAt: isoOf(v.createdAt), postedDate: v.postedDate || ""
  };
}

function publicReconciliation(doc) {
  const v = doc.data();
  return {
    reconciliationId: doc.id, bankAccountId: v.bankAccountId || "",
    accountName: v.accountName || "", statementDate: v.statementDate || "",
    openingBalanceUnits: v.openingBalanceUnits || 0,
    inflowUnits: v.inflowUnits || 0, outflowUnits: v.outflowUnits || 0,
    bookBalanceUnits: v.bookBalanceUnits || 0,
    statementClosingBalanceUnits: v.statementClosingBalanceUnits || 0,
    adjustmentsUnits: v.adjustmentsUnits || 0, differenceUnits: v.differenceUnits || 0,
    status: v.status || "variance", notes: v.notes || "",
    createdBy: v.createdBy || "", createdAt: isoOf(v.createdAt)
  };
}

const recordExpense = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const expenseDate = dateOnly(data.expenseDate || "", "Expense date") || dateToday();
  const payee = requiredString(data.payee, "Payee", 200);
  const description = requiredString(data.description, "Expense description", 500);
  const categoryAccountId = requiredId(data, "categoryAccountId");
  const paymentAccountId = requiredId(data, "paymentAccountId");
  const amountUnits = amountUnits(data.amountUnits, "Expense amount");
  const paymentMethod = enumValue(data.paymentMethod, ["cash", "bank_transfer", "mobile_money", "cheque", "other"], "Payment method") || "cash";
  const notes = optionalString(data.notes, "Notes", 1000);
  const documentId = optionalString(data.documentId, "Receipt document ID", 150);
  const idempotencyKey = optionalString(data.idempotencyKey, "Idempotency key", 120);
  if (!categoryAccountId || !paymentAccountId) {
    throw new Error("invalid-argument: categoryAccountId and paymentAccountId are required.");
  }

  const result = await db.runTransaction(async tx => {
    if (idempotencyKey) {
      const dup = await tx.get(db.collection("expenses").where("idempotencyKey", "==", idempotencyKey).limit(1));
      if (!dup.empty) return { duplicate: true, expense: publicExpense(dup.docs[0]) };
    }
    const [catDoc, payDoc, periods] = await Promise.all([
      tx.get(db.collection("chart_of_accounts").doc(categoryAccountId)),
      tx.get(db.collection("chart_of_accounts").doc(paymentAccountId)),
      tx.get(db.collection("accounting_periods").limit(100))
    ]);
    if (!catDoc.exists || catDoc.data().type !== "expense" || catDoc.data().status !== "active") {
      throw new Error("invalid-argument: categoryAccountId must be an active expense account.");
    }
    if (!payDoc.exists || payDoc.data().type !== "asset" || payDoc.data().status !== "active") {
      throw new Error("invalid-argument: paymentAccountId must be an active asset (cash/bank) account.");
    }
    const periodList = periods.docs.map(publicPeriod);
    if (periodList.length) {
      const covering = periodList.find(p => p.startDate <= expenseDate && p.endDate >= expenseDate);
      if (!covering || covering.status !== "open") {
        throw new Error("failed-precondition: No open accounting period covers this expense date.");
      }
    }
    const [[expenseRef], [journalRef], txnRefs] = await reserveNumbers(tx, [
      { seriesId: "expense", prefix: "EXP", width: 6 },
      { seriesId: "journal_entry", prefix: "JE", width: 6 },
      { seriesId: "transactions", prefix: "TXN", width: 6, count: 2 }
    ]);
    const posted = await writeJournalInTx(tx, {
      lines: [
        { accountId: categoryAccountId, debitUnits: amountUnits, creditUnits: 0, memo: description },
        { accountId: paymentAccountId, debitUnits: 0, creditUnits: amountUnits, memo: `Payment to ${payee}` }
      ],
      postingDate: expenseDate, description: `Expense ${expenseRef}: ${description}`,
      type: "expense", relatedType: "expense", relatedId: expenseRef,
      idempotencyKey, context, reservedRefs: [[journalRef], txnRefs]
    });
    const expenseData = {
      reference: expenseRef, expenseDate, payee, description, notes,
      categoryAccountId, paymentAccountId, amountUnits, paymentMethod, documentId,
      journalEntryId: posted.journalEntryId, idempotencyKey, status: "posted",
      createdBy: context.uid, createdAt: FieldValue.serverTimestamp(), postedDate: expenseDate
    };
    tx.set(db.collection("expenses").doc(expenseRef), expenseData);
    return { duplicate: false, expenseId: expenseRef, ...expenseData };
  });
  if (!result.duplicate) {
    await writeAudit({
      uid: context.uid, username: context.email, action: "expense_posted", module: "accounting",
      recordId: result.expenseId, newValue: {
        reference: result.reference, amountUnits, categoryAccountId, paymentAccountId, payee,
        journalEntryId: result.journalEntryId
      }, ip: getClientIp(request)
    });
  }
  return { ok: true, ...result };
}, { permission: "approve_transactions" }));

const searchExpenses = onCall(runtimeOptions, onAuthorisedCall(async data => {
  const from = dateOnly(data.from || "", "From date");
  const to = dateOnly(data.to || "", "To date");
  const categoryAccountId = cleanString(data.categoryAccountId || "", 60, "categoryAccountId");
  const pageSize = Math.min(50, Math.max(1, Math.round(Number(data.pageSize) || 20)));
  let q = db.collection("expenses").orderBy("expenseDate", "desc");
  if (categoryAccountId) q = q.where("categoryAccountId", "==", categoryAccountId);
  if (from) q = q.where("expenseDate", ">=", from);
  if (to) q = q.where("expenseDate", "<=", to);
  const cursor = cleanString(data.cursor || "", 150, "cursor");
  if (cursor) {
    const snap = await db.collection("expenses").doc(cursor).get();
    if (snap.exists) q = q.startAfter(snap);
  }
  const raw = await q.limit(pageSize + 1).get();
  const docs = raw.docs.slice(0, pageSize);
  return {
    items: docs.map(publicExpense), hasMore: raw.docs.length > pageSize,
    nextCursor: raw.docs.length > pageSize ? docs[docs.length - 1].id : "",
    generatedAt: isoNow()
  };
}, { permission: "view_records" }));

const recordBankReconciliation = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const bankAccountId = requiredId(data, "bankAccountId");
  const statementDate = dateOnly(data.statementDate || "", "Statement date", true);
  const statementClosingBalanceUnits = toUnits(data.statementClosingBalanceUnits, "Statement closing balance");
  const rawAdjust = String(data.adjustmentsUnits == null ? 0 : data.adjustmentsUnits).trim();
  if (!/^-?\\d+$/.test(rawAdjust)) throw new Error("invalid-argument: adjustmentsUnits must be a whole UGX integer.");
  const adjustmentsUnits = Number(rawAdjust);
  const notes = optionalString(data.notes, "Reconciliation notes", 1000);
  if (!bankAccountId) throw new Error("invalid-argument: bankAccountId is required.");
  const [cashDoc, bankDoc] = await Promise.all([
    db.collection("cash_accounts").doc(bankAccountId).get(),
    db.collection("bank_accounts").doc(bankAccountId).get()
  ]);
  const source = cashDoc.exists ? cashDoc : (bankDoc.exists ? bankDoc : null);
  if (!source) throw new Error("not-found: Cash or bank account not found.");
  const account = cashDoc.exists
    ? { accountId: bankAccountId, ...publicCashAccount(source) }
    : { accountId: bankAccountId, ...publicBankAccount(source) };
  const snap = await db.collection("transactions")
    .where("accountId", "==", bankAccountId).where("status", "==", "posted")
    .orderBy("postedDate").endAt(statementDate).limit(MAX_LINES).get();
  const book = buildCashbook(account, snap.docs.map(publicTransaction), { to: statementDate });
  const variance = reconciliationVariance(book.closingBalanceUnits, statementClosingBalanceUnits, adjustmentsUnits);
  const payload = {
    bankAccountId, accountName: account.name || account.accountName || "", statementDate,
    openingBalanceUnits: account.openingBalanceUnits, inflowUnits: book.inflowUnits,
    outflowUnits: book.outflowUnits, bookBalanceUnits: book.closingBalanceUnits,
    statementClosingBalanceUnits, adjustmentsUnits, differenceUnits: variance.differenceUnits,
    status: variance.differenceUnits === 0 ? "reconciled" : "variance",
    notes, createdBy: context.uid, createdAt: FieldValue.serverTimestamp()
  };
  const ref = await db.collection("bank_reconciliations").add(payload);
  await writeAudit({
    uid: context.uid, username: context.email, action: "bank_reconciliation_recorded",
    module: "accounting", recordId: ref.id, newValue: payload, ip: getClientIp(request),
    severity: payload.differenceUnits === 0 ? "info" : "warning"
  });
  return { ok: true, reconciliationId: ref.id, ...payload };
}, { permission: "approve_transactions" }));

const attachExpenseReceipt = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const expenseId = requiredId(data, "expenseId");
  const documentId = requiredId(data, "documentId");
  if (!expenseId || !documentId) throw new Error("invalid-argument: expenseId and documentId are required.");
  const [expenseDoc, docSnap] = await Promise.all([
    db.collection("expenses").doc(expenseId).get(),
    db.collection("documents").doc(documentId).get()
  ]);
  if (!expenseDoc.exists) throw new Error("not-found: Expense voucher not found.");
  if (!docSnap.exists || docSnap.data().kind !== "expense_receipt" || docSnap.data().relatedId !== expenseId) {
    throw new Error("permission-denied: Receipt must be uploaded for this specific expense voucher.");
  }
  await expenseDoc.ref.update({ documentId, updatedBy: context.uid, updatedAt: FieldValue.serverTimestamp() });
  await writeAudit({
    uid: context.uid, username: context.email, action: "expense_receipt_attached",
    module: "accounting", recordId: expenseId, newValue: { documentId }, ip: getClientIp(request)
  });
  return { ok: true, expenseId, documentId };
}, { permission: "approve_transactions" }));

const getBankReconciliations = onCall(runtimeOptions, onAuthorisedCall(async data => {
  const bankAccountId = cleanString(data.bankAccountId || "", 150, "bankAccountId");
  let q = db.collection("bank_reconciliations").orderBy("statementDate", "desc");
  if (bankAccountId) q = q.where("bankAccountId", "==", bankAccountId);
  const snap = await q.limit(100).get();
  return { items: snap.docs.map(publicReconciliation), generatedAt: isoNow() };
}, { permission: "view_records" }));

module.exports = {
  DEFAULT_CHART, seedChartOfAccounts, createAccount, updateAccount, listChartOfAccounts,
  createAccountingPeriod, closeAccountingPeriod, listAccountingPeriods,
  createCashAccount, createBankAccount, listCashAndBankAccounts,
  postJournalEntry, reverseJournalEntry, getJournalEntry, searchJournalEntries,
  getGeneralLedger, getTrialBalance, getFinancialStatements, getCashbook,
  recordExpense, searchExpenses, attachExpenseReceipt,
  recordBankReconciliation, getBankReconciliations,
  publicAccount, publicEntry, publicLine, publicPeriod, loadAccounts, loadPostedLinesUpTo, assertOpenPeriod
};
