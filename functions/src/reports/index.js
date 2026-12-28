"use strict";

const { onCall } = require("firebase-functions/v2/https");
const { getFirestore } = require("firebase-admin/firestore");
const { runtimeOptions, MAX_ITEMS } = require("../config");
const { onAuthorisedCall, cleanString, isoNow } = require("../utilities/http");
const { dateOnly, enumValue } = require("../utilities/validation");
const { readBounded, dateKey } = require("./dashboard");
const { computeArrears } = require("../loans/calculations");
const {
  AGING_BUCKETS, agingBucket, sumUnits, collectionRateBps,
  buildArrearsAging, toCSV, toPdfTable
} = require("./analytics");

const db = getFirestore();

const COLUMNS = {
  portfolio: [
    "loanId", "customerId", "productId", "disbursementDate", "principalUnits",
    "scheduledTotalUnits", "outstandingUnits", "arrearsUnits", "status"
  ],
  savings: [
    "savingsAccountId", "customerId", "productId", "depositsUnits",
    "withdrawalsUnits", "interestUnits", "reversalsUnits", "netMovementUnits", "status"
  ],
  arrears: ["loanId", "customerId", "daysOverdue", "bucket", "arrearsUnits", "outstandingUnits"],
  groups: [
    "groupId", "name", "district", "memberCount", "savingsBalanceUnits",
    "groupLoanOutstandingUnits", "groupArrearsUnits", "activeLoans"
  ],
  cashflow: ["postedDate", "reference", "accountId", "direction", "amountUnits", "type", "description"],
  journal: ["postedDate", "reference", "type", "description", "debitUnits", "creditUnits", "status"],
  trial_balance: ["code", "name", "type", "debitUnits", "creditUnits", "balanceUnits"]
};

function boundedWhere(collection, clauses, max = MAX_ITEMS) {
  let q = db.collection(collection);
  for (const [field, op, value] of clauses || []) q = q.where(field, op, value);
  return readBounded(q, max);
}

async function buildPortfolioReport(filters = {}) {
  const clauses = [];
  if (filters.branchId) clauses.push(["branchId", "==", filters.branchId]);
  if (filters.assignedOfficerId) clauses.push(["assignedOfficerId", "==", filters.assignedOfficerId]);
  const [loansRaw, repaymentsRaw] = await Promise.all([
    boundedWhere("loans", clauses),
    boundedWhere("loan_repayments", [["status", "==", "posted"]])
  ]);
  const from = filters.from || "", to = filters.to || "";
  const inPeriod = d => (!from || d >= from) && (!to || d <= to);
  const loans = loansRaw.docs.map(d => d.data()).filter(l => inPeriod(l.disbursementDate || l.postedDate || ""));
  const repayments = repaymentsRaw.docs.map(d => d.data()).filter(r => inPeriod(r.postedDate || ""));
  const collectedUnits = repayments.reduce((s, r) => s + (Math.round(Number(r.amountUnits) || 0) - Math.round(Number(r.overpaymentUnits) || 0)), 0);
  const rows = loans.map(l => ({
    loanId: l.loanId || "", customerId: l.customerId || "", productId: l.productId || "",
    disbursementDate: l.disbursementDate || "", principalUnits: l.principalUnits || 0,
    scheduledTotalUnits: l.scheduledTotalUnits || 0,
    outstandingUnits: l.derivedOutstandingUnits || 0,
    arrearsUnits: l.derivedArrearsUnits || 0, status: l.status || ""
  })).sort((a, b) => a.loanId.localeCompare(b.loanId));
  const scheduledTotalUnits = sumUnits(rows, "scheduledTotalUnits");
  return {
    from, to, columns: COLUMNS.portfolio, rows,
    summary: {
      loanCount: rows.length, activeCount: rows.filter(r => r.status === "active").length,
      totalDisbursedUnits: sumUnits(rows, "principalUnits"),
      totalScheduledUnits: scheduledTotalUnits,
      totalOutstandingUnits: sumUnits(rows, "outstandingUnits"),
      totalArrearsUnits: sumUnits(rows, "arrearsUnits"),
      collectedInPeriodUnits: collectedUnits,
      collectionRateBps: collectionRateBps(collectedUnits, scheduledTotalUnits)
    },
    truncated: loansRaw.truncated || repaymentsRaw.truncated,
    generatedAt: isoNow()
  };
}

async function buildSavingsReport(filters = {}) {
  const [accountsRaw, txnsRaw] = await Promise.all([
    boundedWhere("savings_accounts", filters.productId ? [["productId", "==", filters.productId]] : []),
    boundedWhere("savings_transactions", [["status", "==", "posted"]])
  ]);
  const from = filters.from || "", to = filters.to || "";
  const byAccount = Object.fromEntries(accountsRaw.docs.map(d => [d.id, d.data()]));
  const buckets = {};
  for (const t of txnsRaw.docs.map(d => d.data())) {
    const date = t.postedDate || "";
    if (!(!from || date >= from) && (!to || date <= to)) continue;
    const id = t.savingsAccountId || "";
    const b = buckets[id] || (buckets[id] = {
      savingsAccountId: id, depositsUnits: 0, withdrawalsUnits: 0, interestUnits: 0, reversalsUnits: 0, netMovementUnits: 0
    });
    const amount = Math.round(Number(t.amountUnits) || 0);
    const signed = t.type === "withdrawal" || t.type === "reversal" ? -amount : amount;
    if (t.type === "deposit") b.depositsUnits += amount;
    else if (t.type === "withdrawal") b.withdrawalsUnits += amount;
    else if (t.type === "interest") b.interestUnits += amount;
    else if (t.type === "reversal") b.reversalsUnits += amount;
    b.netMovementUnits += signed;
  }
  const rows = Object.values(buckets).map(b => {
    const a = byAccount[b.savingsAccountId] || {};
    return {
      ...b, customerId: a.customerId || "", productId: a.productId || "", status: a.status || ""
    };
  }).sort((a, b) => a.savingsAccountId.localeCompare(b.savingsAccountId));
  return {
    from, to, columns: COLUMNS.savings, rows,
    summary: {
      accountCount: accountsRaw.docs.length, activeAccounts: accountsRaw.docs.filter(d => d.data().status === "active").length,
      totalDepositsUnits: sumUnits(rows, "depositsUnits"),
      totalWithdrawalsUnits: sumUnits(rows, "withdrawalsUnits"),
      totalInterestUnits: sumUnits(rows, "interestUnits"),
      totalReversalsUnits: sumUnits(rows, "reversalsUnits"),
      netMovementUnits: sumUnits(rows, "netMovementUnits")
    },
    truncated: accountsRaw.truncated || txnsRaw.truncated,
    generatedAt: isoNow()
  };
}

async function buildArrearsReport(filters = {}) {
  const asOfDate = dateOnly(filters.asOfDate || "", "As-of date") || dateKey(new Date());
  const loansRaw = await boundedWhere("loans", [["derivedArrearsUnits", ">", 0]]);
  const candidates = loansRaw.docs
    .map(d => d.data())
    .filter(l => l.status === "active" && (l.derivedArrearsUnits || 0) > 0)
    .sort((a, b) => (b.derivedArrearsUnits || 0) - (a.derivedArrearsUnits || 0))
    .slice(0, 200);
  const rows = [];
  for (const l of candidates) {
    const sched = await boundedWhere("loan_schedules", [["loanId", "==", l.loanId]], 200);
    const instalments = sched.docs.flatMap(d => d.data().instalments || []);
    const arrears = computeArrears(instalments, asOfDate);
    rows.push({
      loanId: l.loanId || "", customerId: l.customerId || "",
      daysOverdue: arrears.daysOverdue, bucket: agingBucket(arrears.daysOverdue),
      arrearsUnits: arrears.arrearsUnits, outstandingUnits: l.derivedOutstandingUnits || 0
    });
  }
  rows.sort((a, b) => b.daysOverdue - a.daysOverdue || b.arrearsUnits - a.arrearsUnits);
  return {
    asOfDate, agingBuckets: AGING_BUCKETS, columns: COLUMNS.arrears, rows,
    summary: buildArrearsAging(rows),
    truncated: loansRaw.truncated || rows.length >= 200,
    generatedAt: isoNow()
  };
}

async function buildGroupReport() {
  const [groupsRaw, membersRaw, savingsRaw, allocsRaw] = await Promise.all([
    boundedWhere("groups", [["status", "==", "active"]]),
    boundedWhere("group_members", [["status", "==", "active"]]),
    boundedWhere("group_savings_transactions", [["status", "==", "posted"]]),
    boundedWhere("group_loan_allocations")
  ]);
  const memberCount = {};
  for (const d of membersRaw.docs) {
    const g = d.data().groupId;
    memberCount[g] = (memberCount[g] || 0) + 1;
  }
  const savings = {};
  for (const d of savingsRaw.docs) {
    const v = d.data();
    savings[v.groupId] = (savings[v.groupId] || 0) + (Math.round(Number(v.deltaUnits) || 0));
  }
  const allocs = {};
  for (const d of allocsRaw.docs) {
    const v = d.data();
    const g = allocs[v.groupId] || (allocs[v.groupId] = { outstandingUnits: 0, arrearsUnits: 0, activeLoans: 0 });
    if (v.status === "active") {
      g.outstandingUnits += Math.round(Number(v.derivedOutstandingUnits) || 0);
      g.arrearsUnits += Math.round(Number(v.derivedArrearsUnits) || 0);
      g.activeLoans++;
    }
  }
  const rows = groupsRaw.docs.map(d => {
    const g = d.data();
    const a = allocs[g.groupId] || { outstandingUnits: 0, arrearsUnits: 0, activeLoans: 0 };
    return {
      groupId: g.groupId || "", name: g.name || "", district: g.district || "",
      memberCount: memberCount[g.groupId] || 0,
      savingsBalanceUnits: savings[g.groupId] || 0,
      groupLoanOutstandingUnits: a.outstandingUnits, groupArrearsUnits: a.arrearsUnits,
      activeLoans: a.activeLoans
    };
  }).sort((a, b) => a.groupId.localeCompare(b.groupId));
  return {
    columns: COLUMNS.groups, rows,
    summary: {
      groupCount: rows.length, totalMembers: sumUnits(rows, "memberCount"),
      totalGroupSavingsUnits: sumUnits(rows, "savingsBalanceUnits"),
      totalOutstandingUnits: sumUnits(rows, "groupLoanOutstandingUnits"),
      totalArrearsUnits: sumUnits(rows, "groupArrearsUnits")
    },
    truncated: groupsRaw.truncated || membersRaw.truncated || savingsRaw.truncated || allocsRaw.truncated,
    generatedAt: isoNow()
  };
}

async function buildCashflowReport(filters = {}) {
  const clauses = [["status", "==", "posted"]];
  if (filters.accountId) clauses.push(["accountId", "==", filters.accountId]);
  const raw = await boundedWhere("transactions", clauses);
  const from = filters.from || "", to = filters.to || "";
  const rows = raw.docs.map(d => d.data())
    .filter(t => (!from || (t.postedDate || "") >= from) && (!to || (t.postedDate || "") <= to))
    .map(t => ({
      postedDate: t.postedDate || "", reference: t.reference || "", accountId: t.accountId || "",
      direction: t.direction || "debit", amountUnits: t.amountUnits || 0,
      type: t.type || "journal", description: t.description || ""
    }))
    .sort((a, b) => a.postedDate.localeCompare(b.postedDate) || a.reference.localeCompare(b.reference));
  const inflowUnits = rows.filter(r => r.direction === "debit").reduce((s, r) => s + r.amountUnits, 0);
  const outflowUnits = rows.filter(r => r.direction === "credit").reduce((s, r) => s + r.amountUnits, 0);
  return {
    from, to, columns: COLUMNS.cashflow, rows,
    summary: { entryCount: rows.length, inflowUnits, outflowUnits, netUnits: inflowUnits - outflowUnits },
    truncated: raw.truncated, generatedAt: isoNow()
  };
}

async function buildJournalReport(filters = {}) {
  const raw = await boundedWhere("journal_entries", [["status", "==", "posted"]]);
  const from = filters.from || "", to = filters.to || "";
  const rows = raw.docs.map(d => d.data())
    .filter(e => (!from || (e.postingDate || "") >= from) && (!to || (e.postingDate || "") <= to))
    .map(e => ({
      postedDate: e.postingDate || "", reference: e.reference || "", type: e.type || "journal",
      description: e.description || "", debitUnits: e.debitUnits || 0,
      creditUnits: e.creditUnits || 0, status: e.status || "posted"
    }))
    .sort((a, b) => a.postedDate.localeCompare(b.postedDate));
  return {
    from, to, columns: COLUMNS.journal, rows,
    summary: { entryCount: rows.length, totalDebitUnits: sumUnits(rows, "debitUnits"), totalCreditUnits: sumUnits(rows, "creditUnits") },
    truncated: raw.truncated, generatedAt: isoNow()
  };
}

async function buildTrialBalanceReport(filters = {}) {
  const [accRaw, linesRaw] = await Promise.all([
    readBounded(db.collection("chart_of_accounts").orderBy("code"), MAX_ITEMS),
    boundedWhere("journal_lines", [["status", "==", "posted"]])
  ]);
  const asOfDate = dateOnly(filters.asOfDate || "", "As-of date") || dateKey(new Date());
  const lines = linesRaw.docs.map(d => d.data()).filter(l => !asOfDate || (l.postingDate || "") <= asOfDate);
  const rows = accRaw.docs.map(d => d.data()).map(a => {
    const own = lines.filter(l => l.accountId === a.code);
    const debitUnits = sumUnits(own, "debitUnits");
    const creditUnits = sumUnits(own, "creditUnits");
    const isDebit = (a.normalBalance || (["asset", "expense"].includes(a.type) ? "debit" : "credit")) === "debit";
    return {
      code: a.code || "", name: a.name || "", type: a.type || "",
      debitUnits, creditUnits, balanceUnits: isDebit ? debitUnits - creditUnits : creditUnits - debitUnits
    };
  });
  return {
    asOfDate, columns: COLUMNS.trial_balance, rows,
    summary: { totalDebitUnits: sumUnits(rows, "debitUnits"), totalCreditUnits: sumUnits(rows, "creditUnits"), balanced: sumUnits(rows, "debitUnits") === sumUnits(rows, "creditUnits") },
    truncated: accRaw.truncated || linesRaw.truncated, generatedAt: isoNow()
  };
}

const BUILDERS = {
  portfolio: buildPortfolioReport,
  savings: buildSavingsReport,
  arrears: buildArrearsReport,
  groups: buildGroupReport,
  cashflow: buildCashflowReport,
  journal: buildJournalReport,
  trial_balance: buildTrialBalanceReport
};

function normaliseFilters(data) {
  return {
    from: dateOnly(data.from || "", "From date"),
    to: dateOnly(data.to || "", "To date"),
    asOfDate: dateOnly(data.asOfDate || "", "As-of date"),
    branchId: cleanString(data.branchId || "", 100, "branchId"),
    assignedOfficerId: cleanString(data.assignedOfficerId || "", 150, "assignedOfficerId"),
    productId: cleanString(data.productId || "", 60, "productId"),
    accountId: cleanString(data.accountId || "", 150, "accountId")
  };
}

const getPortfolioReport = onCall(runtimeOptions, onAuthorisedCall(async data => buildPortfolioReport(normaliseFilters(data)), { permission: "view_financial_reports" }));
const getSavingsReport = onCall(runtimeOptions, onAuthorisedCall(async data => buildSavingsReport(normaliseFilters(data)), { permission: "view_financial_reports" }));
const getArrearsReport = onCall(runtimeOptions, onAuthorisedCall(async data => buildArrearsReport(normaliseFilters(data)), { permission: "view_financial_reports" }));
const getGroupReport = onCall(runtimeOptions, onAuthorisedCall(async () => buildGroupReport(), { permission: "view_financial_reports" }));
const getCashflowReport = onCall(runtimeOptions, onAuthorisedCall(async data => buildCashflowReport(normaliseFilters(data)), { permission: "view_financial_reports" }));
const getJournalReport = onCall(runtimeOptions, onAuthorisedCall(async data => buildJournalReport(normaliseFilters(data)), { permission: "view_financial_reports" }));

const exportReport = onCall(runtimeOptions, onAuthorisedCall(async data => {
  const reportType = enumValue(data.reportType, Object.keys(BUILDERS), "Report type", true);
  const format = enumValue(data.format, ["csv", "pdf-data"], "Export format") || "csv";
  const filters = normaliseFilters(data.filters || {});
  const report = await BUILDERS[reportType](filters);
  const fileName = `Ocson-${reportType}-${dateKey(new Date())}.${format === "csv" ? "csv" : "json"}`;
  if (format === "csv") {
    return {
      ok: true, reportType, fileName, contentType: "text/csv;charset=utf-8",
      content: toCSV(report.columns, report.rows),
      summary: report.summary, truncated: report.truncated, generatedAt: report.generatedAt
    };
  }
  return {
    ok: true, reportType, fileName, contentType: "application/json",
    pdfData: toPdfTable(`Ocson — ${reportType.replace(/_/g, " ")}`, report.columns, report.rows),
    summary: report.summary, truncated: report.truncated, generatedAt: report.generatedAt
  };
}, { permission: "view_financial_reports" }));

module.exports = {
  BUILDERS, COLUMNS, normaliseFilters,
  buildPortfolioReport, buildSavingsReport, buildArrearsReport,
  buildGroupReport, buildCashflowReport, buildJournalReport, buildTrialBalanceReport,
  getPortfolioReport, getSavingsReport, getArrearsReport, getGroupReport,
  getCashflowReport, getJournalReport, exportReport
};
