"use strict";

/**
 * Ocson — pure double-entry accounting calculations.
 * All amounts are integer UGX whole shillings. No silent balancing or
 * fabricated figures: unbalanced journals are rejected.
 */

const ACCOUNT_TYPES = ["asset", "liability", "equity", "income", "expense"];
const DEBIT_NORMAL = new Set(["asset", "expense"]);

function normalBalanceFor(type) {
  if (!ACCOUNT_TYPES.includes(type)) throw new Error(`Invalid account type: ${type}`);
  return DEBIT_NORMAL.has(type) ? "debit" : "credit";
}

function toUnits(value, field = "Amount") {
  const raw = String(value == null ? "" : value).replace(/,/g, "").trim();
  if (!/^\d+$/.test(raw)) throw new Error(`${field} must be a whole UGX amount (no decimals).`);
  const num = Number(raw);
  if (!Number.isSafeInteger(num) || num < 0) throw new Error(`${field} must be a non-negative safe integer.`);
  return num;
}

/** Validate and normalise a journal's debit/credit lines before posting. */
function normaliseJournalLines(lines) {
  if (!Array.isArray(lines) || lines.length < 2) {
    throw new Error("A journal entry requires at least two lines.");
  }
  const normalised = lines.map((line, idx) => {
    const debitUnits = toUnits(line.debitUnits, `Line ${idx + 1} debit`);
    const creditUnits = toUnits(line.creditUnits, `Line ${idx + 1} credit`);
    if (debitUnits > 0 && creditUnits > 0) {
      throw new Error(`Line ${idx + 1} cannot have both debit and credit amounts.`);
    }
    if (debitUnits === 0 && creditUnits === 0) {
      throw new Error(`Line ${idx + 1} must have either a debit or credit amount.`);
    }
    const accountId = String(line.accountId || "").trim();
    if (!accountId) throw new Error(`Line ${idx + 1} requires an accountId.`);
    return {
      accountId,
      debitUnits,
      creditUnits,
      memo: String(line.memo || "").trim()
    };
  });
  validateBalancedJournal(normalised);
  return normalised;
}

function validateBalancedJournal(lines) {
  const totals = journalTotals(lines);
  if (totals.debitUnits !== totals.creditUnits || totals.debitUnits <= 0) {
    throw new Error(`Journal is not balanced: debits ${totals.debitUnits} UGX, credits ${totals.creditUnits} UGX.`);
  }
  return totals;
}

function journalTotals(lines) {
  return (lines || []).reduce((acc, l) => {
    acc.debitUnits += Math.round(Number(l.debitUnits) || 0);
    acc.creditUnits += Math.round(Number(l.creditUnits) || 0);
    return acc;
  }, { debitUnits: 0, creditUnits: 0 });
}

/** Swap debits and credits to produce an exact compensating reversal. */
function reversalLines(lines) {
  return (lines || []).map(l => ({
    accountId: l.accountId,
    debitUnits: Math.round(Number(l.creditUnits) || 0),
    creditUnits: Math.round(Number(l.debitUnits) || 0),
    memo: l.memo || ""
  }));
}

/** Signed balance for an account given its normal balance side. */
function signedBalance(account, lines) {
  const t = (lines || []).reduce((acc, l) => {
    if (l.accountId !== account.accountId) return acc;
    acc.debitUnits += Math.round(Number(l.debitUnits) || 0);
    acc.creditUnits += Math.round(Number(l.creditUnits) || 0);
    return acc;
  }, { debitUnits: 0, creditUnits: 0 });
  const normal = account.normalBalance || normalBalanceFor(account.type);
  return normal === "debit" ? t.debitUnits - t.creditUnits : t.creditUnits - t.debitUnits;
}

/** Trial balance rows for all accounts as of a date (inclusive). */
function trialBalance(accounts, lines, asOfDate = "") {
  const rows = accounts.map(a => {
    const scoped = (lines || []).filter(l => l.accountId === a.accountId && (!asOfDate || l.postedDate <= asOfDate));
    const t = journalTotals(scoped);
    const normal = a.normalBalance || normalBalanceFor(a.type);
    return {
      accountId: a.accountId, code: a.code, name: a.name, type: a.type, normalBalance: normal,
      debitUnits: t.debitUnits, creditUnits: t.creditUnits,
      balanceUnits: normal === "debit" ? t.debitUnits - t.creditUnits : t.creditUnits - t.debitUnits
    };
  });
  return {
    rows,
    totalDebitUnits: rows.reduce((s, r) => s + r.debitUnits, 0),
    totalCreditUnits: rows.reduce((s, r) => s + r.creditUnits, 0),
    balanced: rows.reduce((s, r) => s + r.debitUnits, 0) === rows.reduce((s, r) => s + r.creditUnits, 0)
  };
}

/** Income statement and balance sheet derived exclusively from posted journal lines. */
function buildFinancialStatements(accounts, lines, { from = "", to = "" } = {}) {
  const scoped = (lines || []).filter(l => (!from || l.postedDate >= from) && (!to || l.postedDate <= to));
  const byType = account => {
    const t = journalTotals(scoped.filter(l => l.accountId === account.accountId));
    const normal = account.normalBalance || normalBalanceFor(account.type);
    return normal === "debit" ? t.debitUnits - t.creditUnits : t.creditUnits - t.debitUnits;
  };
  const income = accounts.filter(a => a.type === "income").map(a => ({ ...a, balanceUnits: byType(a) }));
  const expenses = accounts.filter(a => a.type === "expense").map(a => ({ ...a, balanceUnits: byType(a) }));
  const totalIncome = income.reduce((s, a) => s + a.balanceUnits, 0);
  const totalExpenses = expenses.reduce((s, a) => s + a.balanceUnits, 0);
  const netResult = totalIncome - totalExpenses;

  // Balance sheet uses cumulative posted lines up to `to` (income/expense net result is period-scoped).
  const cumulative = (lines || []).filter(l => !to || l.postedDate <= to);
  const cumBalance = account => {
    const t = journalTotals(cumulative.filter(l => l.accountId === account.accountId));
    const normal = account.normalBalance || normalBalanceFor(account.type);
    return normal === "debit" ? t.debitUnits - t.creditUnits : t.creditUnits - t.debitUnits;
  };
  const assets = accounts.filter(a => a.type === "asset").map(a => ({ ...a, balanceUnits: cumBalance(a) }));
  const liabilities = accounts.filter(a => a.type === "liability").map(a => ({ ...a, balanceUnits: cumBalance(a) }));
  const equity = accounts.filter(a => a.type === "equity").map(a => ({ ...a, balanceUnits: cumBalance(a) }));
  const totalAssets = assets.reduce((s, a) => s + a.balanceUnits, 0);
  const totalLiabilities = liabilities.reduce((s, a) => s + a.balanceUnits, 0);
  const totalEquity = equity.reduce((s, a) => s + a.balanceUnits, 0);
  const cumulativeResult = accounts
    .filter(a => a.type === "income" || a.type === "expense")
    .reduce((s, a) => s + (a.type === "income" ? cumBalance(a) : -cumBalance(a)), 0);

  return {
    from, to,
    incomeStatement: {
      income, expenses, totalIncome, totalExpenses, netResult,
      netProfit: Math.max(0, netResult), netLoss: Math.max(0, -netResult)
    },
    balanceSheet: {
      assets, liabilities, equity,
      cumulativeResult,
      totalAssets,
      totalLiabilitiesAndEquity: totalLiabilities + totalEquity + cumulativeResult,
      balanced: totalAssets === totalLiabilities + totalEquity + cumulativeResult
    }
  };
}

/** Cashbook movements and closing balance from posted central transaction rows. */
function buildCashbook(account, entries, { from = "", to = "" } = {}) {
  const scoped = (entries || []).filter(e =>
    e.accountId === account.accountId && (!from || e.postedDate >= from) && (!to || e.postedDate <= to));
  const rows = scoped.map(e => ({
    date: e.postedDate, reference: e.reference, description: e.description || "",
    inflowUnits: e.direction === "debit" ? e.amountUnits : 0,
    outflowUnits: e.direction === "credit" ? e.amountUnits : 0,
    journalEntryId: e.journalEntryId || ""
  })).sort((a, b) => a.date.localeCompare(b.date));
  const inflowUnits = rows.reduce((s, r) => s + r.inflowUnits, 0);
  const outflowUnits = rows.reduce((s, r) => s + r.outflowUnits, 0);
  const openingBalanceUnits = Math.round(Number(account.openingBalanceUnits) || 0);
  return {
    account, rows, openingBalanceUnits, inflowUnits, outflowUnits,
    closingBalanceUnits: openingBalanceUnits + inflowUnits - outflowUnits
  };
}

/** Reconciliation variance between book balance and external statement balance. */
function reconciliationVariance(bookBalanceUnits, statementClosingBalanceUnits, adjustmentsUnits = 0) {
  const book = Math.round(Number(bookBalanceUnits) || 0);
  const stmt = Math.round(Number(statementClosingBalanceUnits) || 0);
  const adj = Math.round(Number(adjustmentsUnits) || 0);
  return {
    bookBalanceUnits: book,
    statementClosingBalanceUnits: stmt,
    adjustmentsUnits: adj,
    differenceUnits: (book + adj) - stmt
  };
}

module.exports = {
  ACCOUNT_TYPES, DEBIT_NORMAL,
  normalBalanceFor, toUnits, normaliseJournalLines, validateBalancedJournal,
  journalTotals, reversalLines, signedBalance, trialBalance,
  buildFinancialStatements, buildCashbook, reconciliationVariance
};
