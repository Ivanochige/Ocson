"use strict";

const { onCall } = require("firebase-functions/v2/https");
const { getFirestore } = require("firebase-admin/firestore");
const { runtimeOptions, MAX_ITEMS, TIMEZONE } = require("../config");
const { onAuthorisedCall, cleanString, isoNow } = require("../utilities/http");

const DAY_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit"
});

function dateKey(value) {
  if (!value) return "";
  const d = value.toDate ? value.toDate() : (value instanceof Date ? value : new Date(value));
  return isNaN(d.getTime()) ? "" : DAY_FMT.format(d);
}

function num(value) { return Math.round(Number(value) || 0); }

async function readBounded(ref, max = MAX_ITEMS) {
  const snap = await ref.limit(max + 1).get();
  return { docs: snap.docs.slice(0, max), truncated: snap.docs.length > max };
}

function inRange(key, from, to) {
  if (from && key && key < from) return false;
  if (to && key && key > to) return false;
  return true;
}

const LOAN_ACTIVE = new Set(["disbursed", "active", "performing", "in_arrears", "arrears", "restructured"]);
const LOAN_ISSUED = new Set([...LOAN_ACTIVE, "fully_paid", "closed", "written_off"]);

/** Real-time dashboard figures derived strictly from posted Firestore records. */
const getDashboardData = onCall(runtimeOptions, onAuthorisedCall(async (data, context) => {
  const db = getFirestore();
  const from = /^\d{4}-\d{2}-\d{2}$/.test(data.from || "") ? data.from : "";
  const to = /^\d{4}-\d{2}-\d{2}$/.test(data.to || "") ? data.to : "";
  const branchId = cleanString(data.branchId || "", 100, "branchId");
  const productId = cleanString(data.productId || "", 100, "productId");
  const transactionType = cleanString(data.transactionType || "", 60, "transactionType");
  const accountStatus = cleanString(data.accountStatus || "", 60, "accountStatus");
  const today = DAY_FMT.format(new Date());

  let truncated = false;
  const matchScope = rec =>
    (!branchId || rec.branchId === branchId) &&
    (!productId || rec.productId === productId || rec.loanProductId === productId || rec.savingsProductId === productId) &&
    (!accountStatus || rec.status === accountStatus);

  const [customersRes, savingsRes, loansRes, repaymentsRes, transactionsRes, accountsRes, linesRes] = await Promise.all([
    readBounded(db.collection("customers").orderBy("createdAt", "desc")),
    readBounded(db.collection("savings_transactions").where("status", "==", "posted").orderBy("postedAt", "desc")),
    readBounded(db.collection("loans").orderBy("createdAt", "desc")),
    readBounded(db.collection("loan_repayments").where("status", "==", "posted").orderBy("postedAt", "desc")),
    readBounded(db.collection("transactions").where("status", "==", "posted").orderBy("postedAt", "desc"), 200),
    readBounded(db.collection("chart_of_accounts"), 500),
    readBounded(db.collection("journal_lines").where("status", "==", "posted").orderBy("createdAt", "desc"))
  ]);
  truncated = truncated || [customersRes, savingsRes, loansRes, repaymentsRes, transactionsRes, accountsRes, linesRes].some(r => r.truncated);

  const accountsById = new Map(accountsRes.docs.map(d => [d.id, d.data()]));
  const custDocs = customersRes.docs.map(d => ({ id: d.id, ...d.data() })).filter(matchScope);
  const savDocs = savingsRes.docs.map(d => ({ id: d.id, ...d.data() })).filter(r => inRange(dateKey(r.postedAt || r.transactionDate), from, to) && matchScope(r));
  const loanDocs = loansRes.docs.map(d => ({ id: d.id, ...d.data() })).filter(matchScope);
  const repDocs = repaymentsRes.docs.map(d => ({ id: d.id, ...d.data() })).filter(r => inRange(dateKey(r.postedAt || r.repaymentDate), from, to) && matchScope(r));
  const txDocs = transactionsRes.docs.map(d => ({ id: d.id, ...d.data() })).filter(r => inRange(dateKey(r.postedAt || r.transactionDate), from, to));

  // Savings balances are derived from posted transactions, never editable balance fields.
  const savBalances = new Map();
  let depositsToday = 0, withdrawalsToday = 0;
  let depositsTotal = 0, withdrawalsTotal = 0;
  for (const t of savDocs) {
    const key = t.savingsAccountId || "unknown";
    const amount = num(t.amountUnits);
    const type = String(t.type || "").toLowerCase();
    if (type === "deposit") { depositsTotal += amount; savBalances.set(key, (savBalances.get(key) || 0) + amount); }
    else if (type === "withdrawal") { withdrawalsTotal += amount; savBalances.set(key, (savBalances.get(key) || 0) - amount); }
    else if (type === "interest") savBalances.set(key, (savBalances.get(key) || 0) + amount);
    else if (type === "fee") savBalances.set(key, (savBalances.get(key) || 0) - amount);
    const day = dateKey(t.postedAt || t.transactionDate);
    if (day === today) {
      if (type === "deposit") depositsToday += amount;
      if (type === "withdrawal") withdrawalsToday += amount;
    }
  }
  const totalSavings = Array.from(savBalances.values()).reduce((a, b) => a + b, 0);

  // Loan portfolio and PAR based on outstanding principal of affected loans.
  let outstandingPrincipal = 0, par30Principal = 0;
  let activeLoans = 0, loansInArrears = 0, totalLoansIssued = 0;
  const portfolioByProduct = {};
  for (const l of loanDocs) {
    const status = String(l.status || "pending");
    const principal = num(l.principalOutstandingUnits != null ? l.principalOutstandingUnits : (l.disbursedAmountUnits || 0));
    if (LOAN_ISSUED.has(status)) totalLoansIssued++;
    if (LOAN_ACTIVE.has(status)) {
      activeLoans++;
      outstandingPrincipal += principal;
      const product = l.productName || l.loanProductId || "Unspecified";
      portfolioByProduct[product] = (portfolioByProduct[product] || 0) + principal;
      const daysPastDue = num(l.daysPastDue);
      if (status === "in_arrears" || status === "arrears" || daysPastDue > 0) {
        loansInArrears++;
        if (daysPastDue > 30 || status === "in_arrears") par30Principal += principal;
      }
    }
  }
  const par = outstandingPrincipal > 0 ? (par30Principal / outstandingPrincipal) * 100 : 0;
  const totalRepayments = repDocs.reduce((s, r) => s + num(r.amountUnits), 0);

  // Ledger-derived cash, bank, income, expenses (double-entry source of truth).
  let totalCash = 0, totalBank = 0, totalIncome = 0, totalExpenses = 0;
  for (const line of linesRes.docs.map(d => d.data())) {
    const acct = accountsById.get(line.accountId) || {};
    const cls = String(acct.category || "").toLowerCase();
    const debit = num(line.debitUnits), credit = num(line.creditUnits);
    if (cls === "asset") {
      const sub = String(acct.subType || acct.code || "").toLowerCase();
      const net = debit - credit;
      if (/cash/.test(sub)) totalCash += net;
      else if (/bank|mobile/.test(sub)) totalBank += net;
    } else if (cls === "income") totalIncome += credit - debit;
    else if (cls === "expense") totalExpenses += debit - credit;
  }

  // 14-day trend series (bounded bucket window).
  const days = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() - i);
    const key = DAY_FMT.format(d);
    days.push({ key, label: key.slice(8, 10) + "/" + key.slice(5, 7) });
  }
  const bucket = new Map(days.map(d => [d.key, { deposits: 0, withdrawals: 0, disbursed: 0, repaid: 0, income: 0, expenses: 0 }]));
  for (const t of savDocs) {
    const b = bucket.get(dateKey(t.postedAt || t.transactionDate));
    if (!b) continue;
    if (t.type === "deposit") b.deposits += num(t.amountUnits);
    if (t.type === "withdrawal") b.withdrawals += num(t.amountUnits);
  }
  for (const r of repDocs) {
    const b = bucket.get(dateKey(r.postedAt || r.repaymentDate));
    if (b) b.repaid += num(r.amountUnits);
  }
  for (const t of txDocs) {
    const b = bucket.get(dateKey(t.postedAt || t.transactionDate));
    if (b && /disbursement/i.test(String(t.type || ""))) b.disbursed += num(t.amountUnits);
  }
  for (const line of linesRes.docs.map(d => d.data())) {
    const b = bucket.get(dateKey(line.postedAt || line.createdAt));
    if (!b) continue;
    const cls = String((accountsById.get(line.accountId) || {}).category || "").toLowerCase();
    if (cls === "income") b.income += num(line.creditUnits) - num(line.debitUnits);
    if (cls === "expense") b.expenses += num(line.debitUnits) - num(line.creditUnits);
  }

  const hasLiveRecords = custDocs.length > 0 || savDocs.length > 0 || loanDocs.length > 0 ||
    repDocs.length > 0 || linesRes.docs.length > 0 || txDocs.length > 0;

  const recentTransactions = txDocs
    .filter(t => !transactionType || t.type === transactionType)
    .slice(0, 10)
    .map(t => ({
      id: t.id, reference: t.reference || t.id, type: t.type,
      description: t.description || t.narration || "",
      amount: num(t.amountUnits),
      date: dateKey(t.postedAt || t.transactionDate),
      status: t.status || "posted"
    }));

  return {
    generatedAt: isoNow(),
    hasLiveRecords,
    truncated,
    truncationNotice: truncated ? "Large dataset: some older records may be excluded from aggregates; generate detailed reports for complete figures." : "",
    kpis: {
      totalCustomers: custDocs.length,
      activeCustomers: custDocs.filter(c => c.status === "active").length,
      totalSavings,
      savingsDepositsToday: depositsToday,
      savingsWithdrawalsToday: withdrawalsToday,
      totalLoansIssued,
      activeLoans,
      outstandingPortfolio: outstandingPrincipal,
      totalRepayments,
      loansInArrears,
      par: Number(par.toFixed(2)),
      totalCash,
      totalBank,
      totalIncome,
      totalExpenses,
      netProfit: totalIncome - totalExpenses
    },
    series: {
      savings: days.map(d => ({ label: d.label, deposits: bucket.get(d.key).deposits, withdrawals: bucket.get(d.key).withdrawals })),
      lending: days.map(d => ({ label: d.label, disbursed: bucket.get(d.key).disbursed, repaid: bucket.get(d.key).repaid })),
      portfolioByProduct,
      incomeExpenses: days.map(d => ({ label: d.label, income: bucket.get(d.key).income, expenses: bucket.get(d.key).expenses })),
      savingsTotals: { deposits: depositsTotal, withdrawals: withdrawalsTotal }
    },
    recentTransactions
  };
}));

module.exports = { getDashboardData, dateKey, readBounded };
