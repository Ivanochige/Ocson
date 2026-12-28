"use strict";

const { onCall } = require("firebase-functions/v2/https");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { runtimeOptions } = require("../config");
const { onAuthorisedCall, cleanString, getClientIp, isoNow } = require("../utilities/http");
const { writeAudit } = require("../audit");
const {
  amountUnits, rateBps, enumValue, dateOnly, requiredString, optionalString
} = require("../utilities/validation");
const { reserveNumbers } = require("../utilities/numbering");
const { dateKey } = require("../reports/dashboard");
const { pickPublic } = require("../settings");
const {
  computeSavingsBalance, interestForPeriod, statementRows, SIGNED_TYPES
} = require("./balance");

const db = getFirestore();
const PAYMENT_METHODS = ["cash", "bank_transfer", "mobile_money", "cheque", "other"];
const PRODUCT_STATUSES = ["active", "inactive"];
const FREQUENCIES = ["monthly", "quarterly", "annual"];
const ACCOUNT_STATUSES = ["active", "dormant", "closed"];
const MAX_TXN_READ = 500;
const MAX_BATCH = 100;

function dateToday() { return dateKey(new Date()); }
function currentIso() { return isoNow(); }

function publicProduct(doc) {
  const v = doc.data();
  return {
    productId: doc.id, code: v.code || "", name: v.name || "", description: v.description || "",
    currency: "UGX", minOpeningBalanceUnits: v.minOpeningBalanceUnits || 0,
    minDepositUnits: v.minDepositUnits || 0, maxDepositUnits: v.maxDepositUnits || 0,
    interestRateAnnualBps: v.interestRateAnnualBps || 0,
    interestPostingFrequency: v.interestPostingFrequency || "monthly",
    allowWithdrawal: v.allowWithdrawal !== false, status: v.status || "active",
    createdAt: v.createdAt ? (v.createdAt.toDate ? v.createdAt.toDate().toISOString() : v.createdAt) : null,
    updatedAt: v.updatedAt ? (v.updatedAt.toDate ? v.updatedAt.toDate().toISOString() : v.updatedAt) : null
  };
}

function publicTransaction(doc) {
  const v = doc.data();
  return {
    transactionId: v.transactionId || doc.id,
    id: v.transactionId || doc.id,
    accountId: v.accountId || "", customerId: v.customerId || "", productId: v.productId || "",
    type: v.type || "", amountUnits: Math.round(Number(v.amountUnits) || 0),
    paymentMethod: v.paymentMethod || "", reference: v.reference || "",
    postedAt: v.postedAt ? (v.postedAt.toDate ? v.postedAt.toDate().toISOString() : v.postedAt) : null,
    postedAtIso: v.postedAtIso || "", postedDate: v.postedDate || "",
    valueDate: v.valueDate || "", notes: v.notes || "",
    reversalOf: v.reversalOf || "", reversalReason: v.reversalReason || "",
    idempotencyKey: v.idempotencyKey || "", status: v.status || "posted",
    createdBy: v.createdBy || ""
  };
}

function publicAccount(doc) {
  const v = doc.data();
  return {
    accountId: doc.id, accountNumber: doc.id,
    customerId: v.customerId || "", productId: v.productId || "",
    status: v.status || "active", branchId: v.branchId || "",
    derivedBalanceUnits: Math.round(Number(v.derivedBalanceUnits) || 0),
    lastInterestPostedDate: v.lastInterestPostedDate || "",
    lastPostedAt: v.lastPostedAt ? (v.lastPostedAt.toDate ? v.lastPostedAt.toDate().toISOString() : v.lastPostedAt) : null,
    notes: v.notes || "",
    createdAt: v.createdAt ? (v.createdAt.toDate ? v.createdAt.toDate().toISOString() : v.createdAt) : null,
    updatedAt: v.updatedAt ? (v.updatedAt.toDate ? v.updatedAt.toDate().toISOString() : v.updatedAt) : null
  };
}

async function readPostedTransactions(accountId) {
  const snap = await db.collection("savings_transactions")
    .where("accountId", "==", accountId)
    .where("status", "==", "posted")
    .orderBy("postedAt", "desc")
    .limit(MAX_TXN_READ + 1)
    .get();
  const truncated = snap.docs.length > MAX_TXN_READ;
  const docs = snap.docs.slice(0, MAX_TXN_READ);
  return { transactions: docs.map(d => publicTransaction(d)), truncated };
}

async function accountSnapshot(accountId) {
  const acc = await db.collection("savings_accounts").doc(accountId).get();
  if (!acc.exists) throw new Error("not-found: Savings account not found.");
  const [customer, product, { transactions, truncated }] = await Promise.all([
    db.collection("customers").doc(acc.data().customerId).get(),
    db.collection("savings_products").doc(acc.data().productId).get(),
    readPostedTransactions(accountId)
  ]);
  const computed = computeSavingsBalance(transactions);
  return {
    account: publicAccount(acc),
    customer: customer.exists ? { customerId: customer.id, fullName: [customer.data().firstName, customer.data().middleName, customer.data().lastName].filter(Boolean).join(" "), phone: customer.data().phone || "" } : null,
    product: product.exists ? publicProduct(product) : null,
    transactions,
    truncated,
    computed,
    mismatch: !truncated && computed.balanceUnits !== publicAccount(acc).derivedBalanceUnits
  };
}

function buildProductFields(data, { partial = false } = {}) {
  const fields = {};
  const check = (key, fn) => {
    if (data[key] !== undefined || !partial) fields[key] = fn(data[key]);
  };
  check("code", v => requiredString(v, "Product code", 20).toUpperCase().replace(/[^A-Z0-9_-]/g, ""));
  check("name", v => requiredString(v, "Product name", 100));
  check("description", v => optionalString(v, "Description", 500));
  check("minOpeningBalanceUnits", v => amountUnits(v == null || v === "" ? 0 : v, "Minimum opening balance", { allowZero: true }));
  check("minDepositUnits", v => amountUnits(v == null || v === "" ? 0 : v, "Minimum deposit", { allowZero: true }));
  check("maxDepositUnits", v => amountUnits(v == null || v === "" ? 0 : v, "Maximum deposit", { allowZero: true }));
  check("interestRateAnnualBps", v => rateBps(v == null || v === "" ? 0 : v, "Annual interest rate"));
  check("interestPostingFrequency", v => enumValue(v, FREQUENCIES, "Interest posting frequency") || "monthly");
  check("status", v => enumValue(v, PRODUCT_STATUSES, "Product status") || "active");
  if (data.allowWithdrawal !== undefined || !partial) fields.allowWithdrawal = data.allowWithdrawal !== false;
  if (fields.maxDepositUnits && fields.minDepositUnits && fields.maxDepositUnits < fields.minDepositUnits) {
    throw new Error("invalid-argument: Maximum deposit cannot be below minimum deposit.");
  }
  return fields;
}

/** Create a savings product with configurable limits and interest rate. */
const createSavingsProduct = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const fields = buildProductFields(data);
  const snap = await db.collection("savings_products").where("code", "==", fields.code).limit(1).get();
  if (!snap.empty) throw new Error("already-exists: A savings product with this code already exists.");
  const ref = db.collection("savings_products").doc();
  const now = FieldValue.serverTimestamp();
  await ref.set({ ...fields, currency: "UGX", createdBy: context.uid, updatedBy: context.uid, createdAt: now, updatedAt: now });
  await writeAudit({
    uid: context.uid, username: context.email, action: "savings_product_created",
    module: "savings", recordId: ref.id, newValue: fields, ip: getClientIp(request)
  });
  return { productId: ref.id, ok: true };
}, { permission: "change_settings" }));

const updateSavingsProduct = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const productId = cleanString(data.productId || "", 100, "productId");
  if (!productId) throw new Error("invalid-argument: productId is required.");
  const ref = db.collection("savings_products").doc(productId);
  const doc = await ref.get();
  if (!doc.exists) throw new Error("not-found: Savings product not found.");
  const patch = buildProductFields(data, { partial: true });
  if (!Object.keys(patch).length) throw new Error("invalid-argument: No valid fields to update.");
  await ref.update({ ...patch, updatedBy: context.uid, updatedAt: FieldValue.serverTimestamp() });
  await writeAudit({
    uid: context.uid, username: context.email, action: "savings_product_updated",
    module: "savings", recordId: productId, previousValue: publicProduct(doc), newValue: patch,
    ip: getClientIp(request)
  });
  return { ok: true, productId };
}, { permission: "change_settings" }));

const listSavingsProducts = onCall(runtimeOptions, onAuthorisedCall(async () => {
  const snap = await db.collection("savings_products").orderBy("name").limit(100).get();
  return { items: snap.docs.map(publicProduct), generatedAt: isoNow() };
}, { permission: "view_records" }));

/** Helper: inside a Firestore transaction, write one immutable posted savings transaction.
 * All reads (including idempotency and numbering reservation) must be done by the caller first. */
function writePostedTransaction(tx, {
  accountRef, account, type, amount, paymentMethod = "", notes = "",
  reference, idempotencyKey = "", context, reversalOf = "", reversalReason = ""
}) {
  if (!SIGNED_TYPES[type]) throw new Error("invalid-argument: Invalid savings transaction type.");
  if (!reference) throw new Error("internal: Reference must be reserved before writing.");
  const txnRef = db.collection("savings_transactions").doc();
  const nowIso = currentIso();
  const postedDate = dateToday();
  tx.set(txnRef, {
    transactionId: txnRef.id,
    accountId: accountRef.id,
    customerId: account.customerId,
    productId: account.productId,
    type,
    amountUnits: amount,
    paymentMethod,
    reference,
    notes,
    postedAt: FieldValue.serverTimestamp(),
    postedAtIso: nowIso,
    postedDate,
    valueDate: postedDate,
    reversalOf,
    reversalReason,
    idempotencyKey,
    status: "posted",
    createdBy: context.uid
  });
  const delta = SIGNED_TYPES[type] * amount;
  tx.update(accountRef, {
    derivedBalanceUnits: (Math.round(Number(account.derivedBalanceUnits) || 0) + delta),
    lastPostedAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
    updatedBy: context.uid
  });
  return {
    transaction: { transactionId: txnRef.id, reference, type, amountUnits: amount, postedAt: nowIso, postedDate, reversalOf }
  };
}

async function findIdempotentTransaction(tx, key) {
  if (!key) return null;
  const snap = await tx.get(db.collection("savings_transactions").where("idempotencyKey", "==", key).limit(1));
  return snap.empty ? null : publicTransaction(snap.docs[0]);
}

/** Open a savings account and optionally post the opening deposit atomically. */
const openSavingsAccount = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const customerId = cleanString(data.customerId || "", 100, "customerId");
  const productId = cleanString(data.productId || "", 100, "productId");
  const openingDepositUnits = amountUnits(data.openingDepositUnits == null || data.openingDepositUnits === "" ? 0 : data.openingDepositUnits, "Opening deposit", { allowZero: true });
  const branchId = optionalString(data.branchId, "Branch", 100);
  const notes = optionalString(data.notes, "Notes", 500);
  if (!customerId || !productId) throw new Error("invalid-argument: customerId and productId are required.");

  const result = await db.runTransaction(async tx => {
    const [customer, product] = await Promise.all([
      tx.get(db.collection("customers").doc(customerId)),
      tx.get(db.collection("savings_products").doc(productId))
    ]);
    if (!customer.exists || customer.data().status !== "active") throw new Error("failed-precondition: Customer must be active.");
    if (!product.exists || product.data().status !== "active") throw new Error("failed-precondition: Savings product must be active.");
    const p = publicProduct(product);
    if (openingDepositUnits < p.minOpeningBalanceUnits) {
      throw new Error(`failed-precondition: Opening deposit must be at least ${p.minOpeningBalanceUnits} UGX.`);
    }
    if (p.maxDepositUnits && openingDepositUnits > p.maxDepositUnits) {
      throw new Error(`failed-precondition: Opening deposit exceeds product maximum of ${p.maxDepositUnits} UGX.`);
    }
    const [[accountId], [depositReference]] = await reserveNumbers(tx, [
      { seriesId: "savings", prefix: "SAV", width: 5 },
      { seriesId: "savings_deposit", prefix: "DEP", width: 6 }
    ]);
    const accountRef = db.collection("savings_accounts").doc(accountId);
    const now = FieldValue.serverTimestamp();
    tx.set(accountRef, {
      accountId, customerId, productId, branchId, notes,
      status: "active", derivedBalanceUnits: openingDepositUnits,
      lastInterestPostedDate: "", createdBy: context.uid, updatedBy: context.uid,
      createdAt: now, updatedAt: now
    });
    let openingTxn = null;
    if (openingDepositUnits > 0) {
      const written = writePostedTransaction(tx, {
        accountRef, account: { customerId, productId, derivedBalanceUnits: 0 },
        type: "deposit", amount: openingDepositUnits,
        paymentMethod: enumValue(data.paymentMethod, PAYMENT_METHODS, "Payment method") || "cash",
        notes: "Opening deposit", reference: depositReference, context
      });
      openingTxn = written.transaction;
    }
    return { accountId, openingTxn };
  });

  await writeAudit({
    uid: context.uid, username: context.email, action: "savings_account_opened",
    module: "savings", recordId: result.accountId,
    newValue: { customerId, productId, openingDepositUnits, branchId, reference: result.openingTxn?.reference || "" },
    ip: getClientIp(request)
  });
  return { ok: true, accountId: result.accountId, openingTransaction: result.openingTxn };
}, { permission: "create_records" }));

/** Post an immutable savings deposit. */
const recordSavingsDeposit = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const accountId = cleanString(data.accountId || "", 100, "accountId");
  const amount = amountUnits(data.amountUnits, "Deposit amount");
  const paymentMethod = enumValue(data.paymentMethod, PAYMENT_METHODS, "Payment method") || "cash";
  const notes = optionalString(data.notes, "Notes", 500);
  const idempotencyKey = optionalString(data.idempotencyKey, "Idempotency key", 120);
  if (!accountId) throw new Error("invalid-argument: accountId is required.");

  const result = await db.runTransaction(async tx => {
    const accountRef = db.collection("savings_accounts").doc(accountId);
    const account = await tx.get(accountRef);
    if (!account.exists) throw new Error("not-found: Savings account not found.");
    const a = publicAccount(account);
    if (a.status !== "active") throw new Error("failed-precondition: Savings account is not active.");
    const [cust, prod, duplicate] = await Promise.all([
      tx.get(db.collection("customers").doc(a.customerId)),
      tx.get(db.collection("savings_products").doc(a.productId)),
      findIdempotentTransaction(tx, idempotencyKey)
    ]);
    if (duplicate) return { duplicate: true, transaction: duplicate, balanceUnits: a.derivedBalanceUnits };
    if (!cust.exists || cust.data().status !== "active") throw new Error("failed-precondition: Customer must be active.");
    if (!prod.exists || prod.data().status !== "active") throw new Error("failed-precondition: Savings product is not active.");
    const p = publicProduct(prod);
    if (amount < p.minDepositUnits) throw new Error(`failed-precondition: Minimum deposit is ${p.minDepositUnits} UGX.`);
    if (p.maxDepositUnits && amount > p.maxDepositUnits) throw new Error(`failed-precondition: Maximum deposit is ${p.maxDepositUnits} UGX.`);
    const [reference] = await reserveNumbers(tx, [{ seriesId: "savings_deposit", prefix: "DEP", width: 6 }]);
    const written = writePostedTransaction(tx, {
      accountRef, account: a, type: "deposit", amount, paymentMethod, notes,
      reference, idempotencyKey, context
    });
    return { duplicate: false, ...written, balanceUnits: a.derivedBalanceUnits + amount };
  });

  if (!result.duplicate) {
    await writeAudit({
      uid: context.uid, username: context.email, action: "savings_deposit_posted",
      module: "savings", recordId: result.transaction.transactionId,
      newValue: { accountId, amountUnits: amount, paymentMethod, reference: result.transaction.reference },
      ip: getClientIp(request)
    });
  }
  return { ok: true, duplicate: result.duplicate, transaction: result.transaction, balanceUnits: result.balanceUnits };
}));

/** Post an immutable savings withdrawal after checking available derived balance. */
const recordSavingsWithdrawal = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const accountId = cleanString(data.accountId || "", 100, "accountId");
  const amount = amountUnits(data.amountUnits, "Withdrawal amount");
  const paymentMethod = enumValue(data.paymentMethod, PAYMENT_METHODS, "Payment method") || "cash";
  const notes = optionalString(data.notes, "Notes", 500);
  const idempotencyKey = optionalString(data.idempotencyKey, "Idempotency key", 120);
  if (!accountId) throw new Error("invalid-argument: accountId is required.");

  const result = await db.runTransaction(async tx => {
    const accountRef = db.collection("savings_accounts").doc(accountId);
    const account = await tx.get(accountRef);
    if (!account.exists) throw new Error("not-found: Savings account not found.");
    const a = publicAccount(account);
    if (a.status !== "active") throw new Error("failed-precondition: Savings account is not active.");
    const [prod, duplicate] = await Promise.all([
      tx.get(db.collection("savings_products").doc(a.productId)),
      findIdempotentTransaction(tx, idempotencyKey)
    ]);
    if (duplicate) return { duplicate: true, transaction: duplicate, balanceUnits: a.derivedBalanceUnits };
    if (!prod.exists || prod.data().allowWithdrawal === false) {
      throw new Error("failed-precondition: Withdrawals are not permitted for this product.");
    }
    if (a.derivedBalanceUnits < amount) {
      throw new Error("failed-precondition: Insufficient savings balance for this withdrawal.");
    }
    const [reference] = await reserveNumbers(tx, [{ seriesId: "savings_withdrawal", prefix: "WDL", width: 6 }]);
    const written = writePostedTransaction(tx, {
      accountRef, account: a, type: "withdrawal", amount, paymentMethod, notes,
      reference, idempotencyKey, context
    });
    return { duplicate: false, ...written, balanceUnits: a.derivedBalanceUnits - amount };
  });

  if (!result.duplicate) {
    await writeAudit({
      uid: context.uid, username: context.email, action: "savings_withdrawal_posted",
      module: "savings", recordId: result.transaction.transactionId,
      newValue: { accountId, amountUnits: amount, paymentMethod, reference: result.transaction.reference },
      ip: getClientIp(request)
    });
  }
  return { ok: true, duplicate: result.duplicate, transaction: result.transaction, balanceUnits: result.balanceUnits };
}, { permission: "process_savings_withdrawals" }));

/** Post periodic simple interest on positive balances (single account or bounded batch). */
const postSavingsInterest = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const accountId = cleanString(data.accountId || "", 100, "accountId");
  const asOfDate = dateOnly(data.asOfDate || "", "As-of date") || dateToday();
  const rateOverrideBps = data.rateOverrideBps != null && data.rateOverrideBps !== ""
    ? rateBps(data.rateOverrideBps, "Interest rate override") : null;
  const notes = optionalString(data.notes, "Notes", 500);

  let accountRefs = [];
  if (accountId) {
    accountRefs = [db.collection("savings_accounts").doc(accountId)];
  } else {
    const snap = await db.collection("savings_accounts").where("status", "==", "active").limit(MAX_BATCH).get();
    accountRefs = snap.docs.map(d => d.ref);
  }
  if (!accountRefs.length) throw new Error("not-found: No active savings accounts found.");

  const results = await db.runTransaction(async tx => {
    const accountDocs = await Promise.all(accountRefs.map(ref => tx.get(ref)));
    const active = accountDocs.filter(acc => acc.exists && acc.data().status === "active");
    const productDocs = await Promise.all(active.map(acc => tx.get(db.collection("savings_products").doc(publicAccount(acc).productId))));
    const productMap = new Map(productDocs.map(d => [d.id, publicProduct(d)]));

    const plan = [];
    const out = [];
    for (const acc of accountDocs) {
      if (!acc.exists || acc.data().status !== "active") continue;
      const a = publicAccount(acc);
      if (a.lastInterestPostedDate && a.lastInterestPostedDate >= asOfDate) {
        out.push({ accountId: acc.id, skipped: "already_posted" });
        continue;
      }
      const product = productMap.get(a.productId);
      const annualBps = rateOverrideBps != null ? rateOverrideBps : (product?.interestRateAnnualBps || 0);
      if (annualBps <= 0 || a.derivedBalanceUnits <= 0) {
        out.push({ accountId: acc.id, skipped: "no_balance_or_rate" });
        continue;
      }
      const createdDate = acc.data().createdAt?.toDate?.().toISOString().slice(0, 10) || asOfDate;
      const fromDate = a.lastInterestPostedDate || createdDate;
      const days = Math.min(366, Math.max(1, Math.round((new Date(asOfDate + "T00:00:00Z") - new Date(fromDate + "T00:00:00Z")) / 86400000)));
      const interest = interestForPeriod(a.derivedBalanceUnits, annualBps, days);
      if (interest <= 0) {
        out.push({ accountId: acc.id, skipped: "zero_interest" });
        continue;
      }
      plan.push({ acc, a, interest, days, annualBps });
    }
    if (plan.length) {
      const refs = await reserveNumbers(tx, [{ seriesId: "savings_interest", prefix: "INT", width: 6, count: plan.length }]);
      plan.forEach((item, i) => {
        const written = writePostedTransaction(tx, {
          accountRef: item.acc.ref, account: item.a, type: "interest", amount: item.interest,
          notes: notes || `Interest ${item.annualBps / 100}% p.a. for ${item.days} days`,
          reference: refs[i], context
        });
        tx.update(item.acc.ref, { lastInterestPostedDate: asOfDate });
        out.push({
          accountId: item.acc.id, interestUnits: item.interest, days: item.days,
          rateBps: item.annualBps, reference: written.transaction.reference
        });
      });
    }
    return out;
  });

  const posted = results.filter(r => r.interestUnits > 0);
  await writeAudit({
    uid: context.uid, username: context.email, action: "savings_interest_posted",
    module: "savings", recordId: accountId || "batch",
    newValue: { asOfDate, postedCount: posted.length, totalInterestUnits: posted.reduce((s, r) => s + r.interestUnits, 0) },
    ip: getClientIp(request)
  });
  return { ok: true, results, postedCount: posted.length, generatedAt: isoNow() };
}, { permission: "approve_transactions" }));

/** Reverse a posted transaction with an immutable compensating entry. */
const reverseSavingsTransaction = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const transactionId = cleanString(data.transactionId || "", 150, "transactionId");
  const reason = cleanString(data.reason || "", 400, "reason");
  if (!transactionId || !reason) throw new Error("invalid-argument: transactionId and reason are required.");

  const result = await db.runTransaction(async tx => {
    const orig = await tx.get(db.collection("savings_transactions").doc(transactionId));
    if (!orig.exists || orig.data().status !== "posted") throw new Error("not-found: Posted savings transaction not found.");
    const o = publicTransaction(orig);
    if (o.reversalOf) throw new Error("failed-precondition: A reversal transaction cannot itself be reversed.");
    const already = await tx.get(db.collection("savings_transactions").where("reversalOf", "==", transactionId).limit(1));
    if (!already.empty) throw new Error("failed-precondition: This transaction has already been reversed.");
    const accountRef = db.collection("savings_accounts").doc(o.accountId);
    const account = await tx.get(accountRef);
    if (!account.exists) throw new Error("not-found: Savings account not found.");
    const a = publicAccount(account);
    if (a.status === "closed") throw new Error("failed-precondition: Account is closed.");
    const isDebit = o.type === "deposit" || o.type === "interest";
    if (isDebit && a.derivedBalanceUnits < o.amountUnits) {
      throw new Error("failed-precondition: Reversal would produce a negative savings balance.");
    }
    const compensatingType = isDebit ? "withdrawal" : "deposit";
    const [reference] = await reserveNumbers(tx, [{ seriesId: "savings_reversal", prefix: "REV", width: 6 }]);
    const written = writePostedTransaction(tx, {
      accountRef, account: a, type: compensatingType, amount: o.amountUnits,
      notes: `Reversal of ${o.reference}: ${reason}`,
      reference, context,
      reversalOf: o.transactionId, reversalReason: reason
    });
    return { transaction: written.transaction, balanceUnits: a.derivedBalanceUnits + (isDebit ? -o.amountUnits : o.amountUnits) };
  });

  await writeAudit({
    uid: context.uid, username: context.email, action: "savings_transaction_reversed",
    module: "savings", recordId: transactionId, previousValue: { status: "posted" },
    newValue: { reversalTransactionId: result.transaction.transactionId, reference: result.transaction.reference },
    reason, ip: getClientIp(request), severity: "warning"
  });
  return { ok: true, reversal: result.transaction, balanceUnits: result.balanceUnits };
}, { permission: "reverse_transactions" }));

const getSavingsAccount = onCall(runtimeOptions, onAuthorisedCall(async (data, context) => {
  const accountId = cleanString(data.accountId || "", 100, "accountId");
  if (!accountId) throw new Error("invalid-argument: accountId is required.");
  const snap = await accountSnapshot(accountId);
  return {
    ...snap,
    statement: statementRows(snap.transactions),
    generatedAt: isoNow()
  };
}, { permission: "view_records" }));

const searchSavingsAccounts = onCall(runtimeOptions, onAuthorisedCall(async (data, context) => {
  const pageSize = Math.min(25, Math.max(1, Number(data.pageSize) || 15));
  const status = cleanString(data.status || "", 40, "status");
  const customerId = cleanString(data.customerId || "", 100, "customerId");
  const productId = cleanString(data.productId || "", 100, "productId");
  const term = cleanString(data.query || "", 120, "query").toLowerCase();
  const cursor = cleanString(data.cursor || "", 150, "cursor");

  let query = db.collection("savings_accounts").orderBy("createdAt", "desc");
  if (status) query = query.where("status", "==", status);
  if (customerId) query = query.where("customerId", "==", customerId);
  if (productId) query = query.where("productId", "==", productId);
  if (cursor) {
    const c = await db.collection("savings_accounts").doc(cursor).get();
    if (c.exists) query = query.startAfter(c);
  }
  const raw = await query.limit(pageSize + 1).get();
  const hasMore = raw.docs.length > pageSize;
  const docs = raw.docs.slice(0, pageSize);
  const customerIds = [...new Set(docs.map(d => d.data().customerId).filter(Boolean))];
  const customerDocs = customerIds.length
    ? (await Promise.all(customerIds.map(id => db.collection("customers").doc(id).get())))
    : [];
  const names = Object.fromEntries(customerDocs.filter(d => d.exists).map(d => [d.id,
    [d.data().firstName, d.data().lastName].filter(Boolean).join(" ")]));

  let items = docs.map(d => ({
    ...publicAccount(d),
    customerName: names[d.data().customerId] || "",
    customerPhone: customerDocs.find(c => c.id === d.data().customerId)?.data()?.phone || ""
  }));
  if (term) {
    items = items.filter(a => a.accountId.toLowerCase().includes(term) ||
      a.customerId.toLowerCase().includes(term) || a.customerName.toLowerCase().includes(term));
  }
  return { items, hasMore, nextCursor: hasMore ? docs[docs.length - 1].id : null, generatedAt: isoNow() };
}, { permission: "view_records" }));

const getSavingsStatement = onCall(runtimeOptions, onAuthorisedCall(async (data, context) => {
  const accountId = cleanString(data.accountId || "", 100, "accountId");
  const from = dateOnly(data.from || "", "From date");
  const to = dateOnly(data.to || "", "To date");
  if (!accountId) throw new Error("invalid-argument: accountId is required.");
  const [snap, org] = await Promise.all([
    accountSnapshot(accountId),
    db.collection("organisation_profile").doc("public").get()
  ]);
  const allRows = statementRows(snap.transactions);
  const inPeriod = allRows.filter(r => (!from || r.date >= from) && (!to || r.date <= to));
  const openingBalanceUnits = allRows.filter(r => r.date && from && r.date < from).reduce((s, r) => s + r.amountUnits, 0);
  let running = openingBalanceUnits;
  const rows = inPeriod.map(r => ({ ...r, balanceUnits: running += r.amountUnits }));
  return {
    account: snap.account, customer: snap.customer, product: snap.product,
    branding: pickPublic(org.exists ? org.data() : {}),
    from, to, openingBalanceUnits, closingBalanceUnits: running,
    rows, truncated: snap.truncated, mismatch: snap.mismatch,
    generatedAt: isoNow()
  };
}, { permission: "view_records" }));

const getSavingsReceipt = onCall(runtimeOptions, onAuthorisedCall(async (data, context) => {
  const transactionId = cleanString(data.transactionId || "", 150, "transactionId");
  if (!transactionId) throw new Error("invalid-argument: transactionId is required.");
  const [txn, org] = await Promise.all([
    db.collection("savings_transactions").doc(transactionId).get(),
    db.collection("organisation_profile").doc("public").get()
  ]);
  if (!txn.exists) throw new Error("not-found: Transaction not found.");
  const transaction = publicTransaction(txn);
  const [account, customer] = await Promise.all([
    db.collection("savings_accounts").doc(transaction.accountId).get(),
    db.collection("customers").doc(transaction.customerId).get()
  ]);
  return {
    transaction,
    account: account.exists ? publicAccount(account) : null,
    customer: customer.exists ? { customerId: customer.id, fullName: [customer.data().firstName, customer.data().lastName].filter(Boolean).join(" "), phone: customer.data().phone || "" } : null,
    branding: pickPublic(org.exists ? org.data() : {}),
    generatedAt: isoNow()
  };
}, { permission: "view_records" }));

module.exports = {
  createSavingsProduct, updateSavingsProduct, listSavingsProducts,
  openSavingsAccount, recordSavingsDeposit, recordSavingsWithdrawal,
  postSavingsInterest, reverseSavingsTransaction,
  getSavingsAccount, searchSavingsAccounts, getSavingsStatement, getSavingsReceipt
};
