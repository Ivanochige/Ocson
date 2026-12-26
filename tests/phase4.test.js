"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const L = require("../functions/src/loans/calculations");

test("reducing balance and flat monthly schedules amortise principal exactly", () => {
  for (const interestMethod of ["reducing_balance", "flat"]) {
    const rows = L.buildMonthlySchedule({
      principalUnits: 1_200_000, annualRateBps: 1800, termMonths: 12,
      interestMethod, startDate: "2026-01-15", processingFeeUnits: 20_000
    });
    assert.equal(rows.length, 12);
    assert.equal(rows.reduce((s, r) => s + r.principalDue, 0), 1_200_000);
    assert.equal(rows.reduce((s, r) => s + r.fees, 0), 20_000);
    assert.equal(rows[11].openingPrincipal, rows[11].principalDue);
    assert.ok(rows.every(r => Number.isInteger(r.totalDue) && Number.isInteger(r.interestDue)));
    if (interestMethod === "flat") assert.equal(rows.reduce((s, r) => s + r.interestDue, 0), 216_000);
  }
});

test("weekly and biweekly schedules produce expected instalment counts", () => {
  const weekly = L.buildSchedule({
    principalUnits: 500_000, annualRateBps: 1200, termMonths: 3,
    interestMethod: "reducing_balance", startDate: "2026-01-01", repaymentFrequency: "weekly"
  });
  const biweekly = L.buildSchedule({
    principalUnits: 500_000, annualRateBps: 1200, termMonths: 3,
    interestMethod: "flat", startDate: "2026-01-01", repaymentFrequency: "biweekly"
  });
  assert.equal(weekly.length, 13);
  assert.equal(biweekly.length, 7);
  assert.equal(weekly.reduce((s, r) => s + r.principalDue, 0), 500_000);
  assert.equal(biweekly.reduce((s, r) => s + r.principalDue, 0), 500_000);
});

test("repayment allocation follows priority and overpayment is isolated", () => {
  const schedule = L.buildMonthlySchedule({
    principalUnits: 100_000, annualRateBps: 1200, termMonths: 2, interestMethod: "flat", startDate: "2026-01-01"
  });
  const position = L.computeLoanPosition(schedule, [], { penaltiesUnits: 5_000 });
  const res = L.allocateRepayment(20_000, position);
  assert.equal(res.allocations.penalties, 5_000);
  assert.equal(res.allocations.fees, 0);
  assert.equal(res.allocations.interest + res.allocations.principal, 15_000);
  assert.equal(res.allocations.overpayment, 0);
  const over = L.allocateRepayment(position.outstanding.totalUnits + 7_000, position);
  assert.equal(over.allocations.overpayment, 7_000);
});

test("posted payments and compensating reversals restore derived outstanding", () => {
  const schedule = L.buildMonthlySchedule({
    principalUnits: 240_000, annualRateBps: 1200, termMonths: 6, interestMethod: "reducing_balance", startDate: "2026-01-01"
  });
  const initial = L.computeLoanPosition(schedule, []);
  const first = L.allocateRepayment(50_000, initial);
  const payment = {
    type: "payment", status: "posted", amountUnits: 50_000,
    allocations: first.allocations, overpaymentUnits: 0, appliedToInstalments: first.appliedToInstalments
  };
  const afterPayment = L.computeLoanPosition(schedule, [payment]);
  assert.equal(afterPayment.outstanding.totalUnits, initial.outstanding.totalUnits - 50_000);
  const reversal = {
    ...payment, type: "reversal", reversalOf: "RPY-1"
  };
  const afterReversal = L.computeLoanPosition(schedule, [payment, reversal]);
  assert.equal(afterReversal.outstanding.totalUnits, initial.outstanding.totalUnits);
});

test("arrears counts only past-due instalments with outstanding balances", () => {
  const schedule = L.buildMonthlySchedule({
    principalUnits: 120_000, annualRateBps: 0, termMonths: 3, interestMethod: "flat", startDate: "2026-01-01"
  });
  const position = L.computeLoanPosition(schedule, []);
  const arrears = L.computeArrears(position.instalments, "2026-03-05");
  assert.equal(arrears.overdueInstalments, 2);
  assert.equal(arrears.arrearsUnits, 80_000);
  assert.equal(arrears.oldestDueDate, "2026-02-01");
  assert.equal(arrears.daysOverdue, 32);
});

test("Phase 4 frontend modules load and service worker caches them", () => {
  const document = {
    documentElement: { dataset: {}, style: { setProperty() {} } },
    body: { prepend() {}, appendChild() {} }, head: { appendChild() {} },
    querySelector: () => null, querySelectorAll: () => [],
    createElement: () => ({ setAttribute() {}, appendChild() {}, remove() {}, classList: { add() {}, toggle() {} } }),
    addEventListener() {}
  };
  const ctx = {
    location: { hostname: "example.github.io", protocol: "https:", pathname: "/loans.html", search: "" },
    navigator: { onLine: true }, document, addEventListener() {},
    matchMedia: () => ({ matches: false }),
    Intl, Date, Math, Number, String, Boolean, Array, Object, Promise, Error,
    setTimeout, clearTimeout, console, URL, URLSearchParams, Blob: class {}, crypto: { randomUUID: () => "uuid-1" }
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  ["js/utils.js", "js/permissions.js", "js/api.js", "js/validation.js", "js/loans.js", "js/repayments.js"].forEach(f =>
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), "utf8"), ctx, { filename: f }));
  assert.equal(typeof ctx.OcsonLoans.init, "function");
  assert.equal(typeof ctx.OcsonRepayments.init, "function");
  assert.equal(typeof ctx.OcsonAPI.recordLoanRepayment, "function");
  const sw = fs.readFileSync(path.join(ROOT, "service-worker.js"), "utf8");
  assert.ok(sw.includes("./loans.html"));
  assert.ok(sw.includes("./repayments.html"));
  assert.ok(sw.includes("./js/loans.js"));
});

test("Cloud Functions entry exports all Phase 4 loan callables", () => {
  const entry = require("../functions/src/index.js");
  for (const name of [
    "createLoanProduct", "updateLoanProduct", "listLoanProducts",
    "createLoanApplication", "assessLoanApplication", "approveLoanApplication",
    "rejectLoanApplication", "searchLoanApplications",
    "addGuarantor", "addCollateral", "releaseCollateral", "getLoanCollateralAndGuarantors",
    "disburseLoan", "recordLoanRepayment", "reverseLoanRepayment",
    "getLoan", "searchLoans", "getLoanStatement", "getLoanRepaymentReceipt",
    "searchLoanRepayments", "getLoanAgreementData", "createGoogleDocsLoanAgreement"
  ]) assert.equal(typeof entry[name], "function", `Missing callable ${name}`);
});
