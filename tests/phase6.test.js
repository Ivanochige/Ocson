"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const L = require("../functions/src/accounting/ledger");

const accounts = [
  { accountId: "1000", code: "1000", name: "Cash on Hand", type: "asset" },
  { accountId: "1100", code: "1100", name: "Loans Receivable", type: "asset" },
  { accountId: "2000", code: "2000", name: "Customer Savings Payable", type: "liability" },
  { accountId: "3000", code: "3000", name: "Organisation Capital", type: "equity" },
  { accountId: "4000", code: "4000", name: "Loan Interest Income", type: "income" },
  { accountId: "5000", code: "5000", name: "Staff Salaries", type: "expense" }
];

const postedLines = [
  // Owner capital introduced into cash
  { accountId: "1000", debitUnits: 500000, creditUnits: 0, postedDate: "2026-01-01" },
  { accountId: "3000", debitUnits: 0, creditUnits: 500000, postedDate: "2026-01-01" },
  // Loan disbursed from cash
  { accountId: "1100", debitUnits: 300000, creditUnits: 0, postedDate: "2026-01-05" },
  { accountId: "1000", debitUnits: 0, creditUnits: 300000, postedDate: "2026-01-05" },
  // Customer savings deposit
  { accountId: "1000", debitUnits: 100000, creditUnits: 0, postedDate: "2026-01-10" },
  { accountId: "2000", debitUnits: 0, creditUnits: 100000, postedDate: "2026-01-10" },
  // Interest repayment (cash in, income credited)
  { accountId: "1000", debitUnits: 20000, creditUnits: 0, postedDate: "2026-02-01" },
  { accountId: "4000", debitUnits: 0, creditUnits: 20000, postedDate: "2026-02-01" },
  // Staff salary paid (expense debited, cash credited)
  { accountId: "5000", debitUnits: 30000, creditUnits: 0, postedDate: "2026-02-05" },
  { accountId: "1000", debitUnits: 0, creditUnits: 30000, postedDate: "2026-02-05" }
];

test("normal balance convention matches account types", () => {
  assert.equal(L.normalBalanceFor("asset"), "debit");
  assert.equal(L.normalBalanceFor("expense"), "debit");
  assert.equal(L.normalBalanceFor("liability"), "credit");
  assert.equal(L.normalBalanceFor("equity"), "credit");
  assert.equal(L.normalBalanceFor("income"), "credit");
  assert.throws(() => L.normalBalanceFor("invalid"));
});

test("journal normalisation rejects unbalanced, zero, mixed and decimal lines", () => {
  const ok = L.normaliseJournalLines([
    { accountId: "1000", debitUnits: "10,000", creditUnits: 0 },
    { accountId: "3000", debitUnits: 0, creditUnits: 10000 }
  ]);
  assert.equal(ok[0].debitUnits, 10000);
  assert.deepEqual(L.journalTotals(ok), { debitUnits: 10000, creditUnits: 10000 });
  assert.throws(() => L.normaliseJournalLines([
    { accountId: "1000", debitUnits: 10000, creditUnits: 0 },
    { accountId: "3000", debitUnits: 0, creditUnits: 9999 }
  ]), /not balanced/);
  assert.throws(() => L.normaliseJournalLines([
    { accountId: "1000", debitUnits: 100, creditUnits: 100 },
    { accountId: "3000", debitUnits: 0, creditUnits: 100 }
  ]), /both debit and credit/);
  assert.throws(() => L.normaliseJournalLines([
    { accountId: "1000", debitUnits: 0, creditUnits: 0 },
    { accountId: "3000", debitUnits: 0, creditUnits: 100 }
  ]), /either a debit or credit/);
  assert.throws(() => L.normaliseJournalLines([
    { accountId: "1000", debitUnits: 10.5, creditUnits: 0 },
    { accountId: "3000", debitUnits: 0, creditUnits: 10.5 }
  ]), /whole UGX/);
  assert.throws(() => L.normaliseJournalLines([{ accountId: "1000", debitUnits: 100, creditUnits: 0 }]), /at least two lines/);
});

test("compensating reversal swaps debits and credits exactly", () => {
  const lines = L.normaliseJournalLines([
    { accountId: "1000", debitUnits: 5000, creditUnits: 0 },
    { accountId: "4000", debitUnits: 0, creditUnits: 5000 }
  ]);
  const rev = L.reversalLines(lines);
  assert.equal(rev[0].debitUnits, 0);
  assert.equal(rev[0].creditUnits, 5000);
  assert.equal(rev[1].debitUnits, 5000);
  assert.deepEqual(L.journalTotals(rev), { debitUnits: 5000, creditUnits: 5000 });
  const combined = L.journalTotals([...lines, ...rev]);
  assert.equal(combined.debitUnits, combined.creditUnits);
  assert.equal(L.signedBalance(accounts[0], [...lines, ...rev]), 0);
});

test("trial balance is balanced with signed normal-balance amounts", () => {
  const tb = L.trialBalance(accounts, postedLines, "2026-12-31");
  assert.equal(tb.balanced, true);
  assert.equal(tb.totalDebitUnits, tb.totalCreditUnits);
  const byId = Object.fromEntries(tb.rows.map(r => [r.accountId, r.balanceUnits]));
  assert.equal(byId["1000"], 290000); // 500k - 300k + 100k + 20k - 30k
  assert.equal(byId["1100"], 300000);
  assert.equal(byId["2000"], 100000);
  assert.equal(byId["3000"], 500000);
  assert.equal(byId["4000"], 20000);
  assert.equal(byId["5000"], 30000);
});

test("financial statements derive net result and balance-sheet identity from postings", () => {
  const s = L.buildFinancialStatements(accounts, postedLines, { from: "2026-01-01", to: "2026-12-31" });
  assert.equal(s.incomeStatement.totalIncome, 20000);
  assert.equal(s.incomeStatement.totalExpenses, 30000);
  assert.equal(s.incomeStatement.netResult, -10000);
  assert.equal(s.incomeStatement.netLoss, 10000);
  assert.equal(s.balanceSheet.balanced, true);
  assert.equal(s.balanceSheet.totalAssets, 590000);
  assert.equal(s.balanceSheet.totalLiabilitiesAndEquity, 590000);
  assert.equal(s.balanceSheet.cumulativeResult, -10000);
});

test("cashbook inflows/outflows and reconciliation variance use posted entries", () => {
  const cash = { accountId: "1000", openingBalanceUnits: 10000 };
  const entries = [
    { accountId: "1000", direction: "debit", amountUnits: 50000, postedDate: "2026-01-01", reference: "TXN-1" },
    { accountId: "1000", direction: "credit", amountUnits: 20000, postedDate: "2026-01-02", reference: "TXN-2" },
    { accountId: "1000", direction: "debit", amountUnits: 999999, postedDate: "2026-02-01", reference: "TXN-3" }
  ];
  const book = L.buildCashbook(cash, entries, { to: "2026-01-31" });
  assert.equal(book.inflowUnits, 50000);
  assert.equal(book.outflowUnits, 20000);
  assert.equal(book.closingBalanceUnits, 40000);
  assert.equal(book.rows.length, 2);
  assert.deepEqual(L.reconciliationVariance(40000, 38000, -2000), {
    bookBalanceUnits: 40000, statementClosingBalanceUnits: 38000, adjustmentsUnits: -2000, differenceUnits: 0
  });
  assert.equal(L.reconciliationVariance(40000, 38000, 0).differenceUnits, 2000);
});

test("Phase 6 frontend modules load, expose API wrappers and focus views", () => {
  const document = {
    documentElement: { dataset: {}, style: { setProperty() {} } },
    body: { dataset: { accountingView: "expenses" }, prepend() {}, appendChild() {} },
    head: { appendChild() {} },
    querySelector: () => null, querySelectorAll: () => [],
    createElement: () => ({ setAttribute() {}, appendChild() {}, remove() {}, classList: { add() {}, toggle() {} } }),
    addEventListener() {}
  };
  const ctx = {
    location: { hostname: "example.github.io", protocol: "https:", pathname: "/expenses.html", search: "" },
    navigator: { onLine: true }, document, addEventListener() {},
    matchMedia: () => ({ matches: false }),
    Intl, Date, Math, Number, String, Boolean, Array, Object, Promise, Error,
    setTimeout, clearTimeout, console, URL, URLSearchParams, Blob: class {}, crypto: { randomUUID: () => "uuid-1" }
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  ["js/utils.js", "js/permissions.js", "js/api.js", "js/validation.js", "js/accounting.js"].forEach(f =>
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), "utf8"), ctx, { filename: f }));
  assert.equal(typeof ctx.OcsonAccounting.init, "function");
  for (const name of ["seedChartOfAccounts", "postJournalEntry", "reverseJournalEntry", "getTrialBalance",
    "getFinancialStatements", "getCashbook", "recordExpense", "attachExpenseReceipt", "recordBankReconciliation"]) {
    assert.equal(typeof ctx.OcsonAPI[name], "function", `Missing API wrapper ${name}`);
  }
  for (const page of ["accounting.html", "expenses.html", "transactions.html", "reconciliation.html"]) {
    assert.ok(fs.existsSync(path.join(ROOT, page)), `Missing page ${page}`);
    assert.ok(fs.readFileSync(path.join(ROOT, page), "utf8").includes("./js/accounting.js"));
  }
  const sw = fs.readFileSync(path.join(ROOT, "service-worker.js"), "utf8");
  assert.ok(/ocson-shell-v[6-9]/.test(sw));
  assert.ok(sw.includes("./js/accounting.js"));
});

test("Firestore rules, indexes and callable exports cover Phase 6", () => {
  const rules = fs.readFileSync(path.join(ROOT, "firestore.rules"), "utf8");
  for (const c of ["chart_of_accounts", "journal_entries", "journal_lines", "accounting_periods",
    "cash_accounts", "bank_accounts", "expenses", "transactions", "bank_reconciliations"]) {
    assert.ok(rules.includes(`match /${c}/{docId}`), `Missing rules for ${c}`);
    assert.ok(/allow write: if false;/.test(rules.split(`match /${c}/{docId}`)[1].split("\n")[0]), `Client writes allowed on ${c}`);
  }
  const indexes = JSON.parse(fs.readFileSync(path.join(ROOT, "firestore.indexes.json"), "utf8"));
  const groups = new Set(indexes.indexes.map(i => i.collectionGroup));
  for (const c of ["journal_lines", "journal_entries", "transactions", "expenses", "bank_reconciliations"]) {
    assert.ok(groups.has(c), `Missing composite index for ${c}`);
  }
  const entry = require("../functions/src/index.js");
  for (const name of [
    "seedChartOfAccounts", "createAccount", "updateAccount", "listChartOfAccounts",
    "createAccountingPeriod", "closeAccountingPeriod", "listAccountingPeriods",
    "createCashAccount", "createBankAccount", "listCashAndBankAccounts",
    "postJournalEntry", "reverseJournalEntry", "getJournalEntry", "searchJournalEntries",
    "getGeneralLedger", "getTrialBalance", "getFinancialStatements", "getCashbook",
    "recordExpense", "searchExpenses", "attachExpenseReceipt",
    "recordBankReconciliation", "getBankReconciliations"
  ]) assert.equal(typeof entry[name], "function", `Missing callable ${name}`);
  assert.equal(Object.keys(entry).length, 122);
});
