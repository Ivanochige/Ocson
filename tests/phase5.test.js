"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const G = require("../functions/src/group-lending/allocations");

test("proportional allocation uses largest remainder and sums exactly", () => {
  const rows = G.allocateProportionally(100, [
    { customerId: "A", weight: 1 }, { customerId: "B", weight: 1 }, { customerId: "C", weight: 1 }
  ]);
  assert.equal(rows.reduce((s, r) => s + r.units, 0), 100);
  assert.deepEqual(rows.map(r => r.units), [34, 33, 33]);
  const weighted = G.allocateProportionally(1_000_001, [
    { customerId: "A", weight: 3 }, { customerId: "B", weight: 2 }, { customerId: "C", weight: 1 }
  ]);
  assert.equal(weighted.reduce((s, r) => s + r.units, 0), 1_000_001);
  assert.deepEqual(weighted.map(r => r.units), [500_000, 333_334, 166_667]);
  assert.throws(() => G.allocateProportionally(100, [{ customerId: "A", weight: 0 }]));
});

test("fee split matches principal share proportions and sums exactly", () => {
  const allocations = [
    { customerId: "A", principalUnits: 120_000 },
    { customerId: "B", principalUnits: 80_000 }
  ];
  const fees = G.allocateFee(5_001, allocations);
  assert.equal(fees.reduce((s, r) => s + r.units, 0), 5_001);
  assert.equal(fees[0].units, 3_001);
  assert.equal(fees[1].units, 2_000);
});

test("group savings balances derive from immutable signed postings", () => {
  const postings = [
    { type: "deposit", customerId: "A", amountUnits: 50_000, deltaUnits: 50_000, status: "posted" },
    { type: "deposit", customerId: "B", amountUnits: 30_000, deltaUnits: 30_000, status: "posted" },
    { type: "withdrawal", customerId: "B", amountUnits: 10_000, deltaUnits: -10_000, status: "posted" },
    { type: "reversal", customerId: "A", amountUnits: 20_000, deltaUnits: -20_000, status: "posted" },
    { type: "deposit", customerId: "C", amountUnits: 999_999, deltaUnits: 999_999, status: "void" }
  ];
  const derived = G.deriveContributionBalances(postings);
  assert.equal(derived.groupBalanceUnits, 50_000);
  assert.deepEqual(derived.memberBalances, { A: 30_000, B: 20_000 });
});

test("group loan position aggregates live member loan derived memos", () => {
  const allocations = [
    { loanId: "LN-1", customerId: "A", principalUnits: 100_000, scheduledTotalUnits: 118_000 },
    { loanId: "LN-2", customerId: "B", principalUnits: 200_000, scheduledTotalUnits: 236_000 }
  ];
  const loans = {
    "LN-1": { derivedOutstandingUnits: 60_000, derivedArrearsUnits: 10_000, status: "active" },
    "LN-2": { derivedOutstandingUnits: 236_000, derivedArrearsUnits: 0, status: "active" }
  };
  const pos = G.deriveGroupLoanPosition(allocations, loans);
  assert.equal(pos.principalUnits, 300_000);
  assert.equal(pos.scheduledTotalUnits, 354_000);
  assert.equal(pos.outstandingUnits, 296_000);
  assert.equal(pos.arrearsUnits, 10_000);
  assert.equal(pos.activeCount, 2);
});

test("Phase 5 frontend module loads and exposes group API wrappers", () => {
  const document = {
    documentElement: { dataset: {}, style: { setProperty() {} } },
    body: { prepend() {}, appendChild() {} }, head: { appendChild() {} },
    querySelector: () => null, querySelectorAll: () => [],
    createElement: () => ({ setAttribute() {}, appendChild() {}, remove() {}, classList: { add() {}, toggle() {} } }),
    addEventListener() {}
  };
  const ctx = {
    location: { hostname: "example.github.io", protocol: "https:", pathname: "/group-lending.html", search: "" },
    navigator: { onLine: true }, document, addEventListener() {},
    matchMedia: () => ({ matches: false }),
    Intl, Date, Math, Number, String, Boolean, Array, Object, Promise, Error,
    setTimeout, clearTimeout, console, URL, URLSearchParams, Blob: class {}, crypto: { randomUUID: () => "uuid-1" }
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  ["js/utils.js", "js/permissions.js", "js/api.js", "js/validation.js", "js/group-lending.js"].forEach(f =>
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), "utf8"), ctx, { filename: f }));
  assert.equal(typeof ctx.OcsonGroupLending.init, "function");
  for (const name of ["createGroup", "addGroupMember", "recordGroupMeeting", "recordGroupSavingsDeposit",
    "createGroupLoanApplication", "disburseGroupLoan", "getGroupStatement", "reverseGroupSavingsContribution"]) {
    assert.equal(typeof ctx.OcsonAPI[name], "function", `Missing API wrapper ${name}`);
  }
  const sw = fs.readFileSync(path.join(ROOT, "service-worker.js"), "utf8");
  assert.ok(sw.includes("./group-lending.html"));
  assert.ok(sw.includes("./js/group-lending.js"));
});

test("Firestore rules, indexes and callable exports cover Phase 5", () => {
  const rules = fs.readFileSync(path.join(ROOT, "firestore.rules"), "utf8");
  for (const c of ["groups", "group_members", "group_meetings", "group_savings_transactions", "group_loan_applications", "group_loan_allocations"]) {
    assert.ok(rules.includes(`match /${c}/{docId}`), `Missing rules for ${c}`);
  }
  const indexes = JSON.parse(fs.readFileSync(path.join(ROOT, "firestore.indexes.json"), "utf8"));
  const groups = new Set(indexes.indexes.map(i => i.collectionGroup));
  for (const c of ["groups", "group_members", "group_meetings", "group_savings_transactions", "group_loan_applications", "group_loan_allocations"]) {
    assert.ok(groups.has(c), `Missing composite index for ${c}`);
  }
  const entry = require("../functions/src/index.js");
  for (const name of [
    "createGroup", "updateGroup", "searchGroups",
    "addGroupMember", "removeGroupMember", "recordGroupMeeting",
    "recordGroupSavingsDeposit", "recordGroupSavingsWithdrawal", "reverseGroupSavingsContribution",
    "createGroupLoanApplication", "assessGroupLoanApplication", "approveGroupLoanApplication",
    "rejectGroupLoanApplication", "searchGroupLoanApplications",
    "disburseGroupLoan", "getGroup", "getGroupLoanAllocations", "getGroupStatement"
  ]) assert.equal(typeof entry[name], "function", `Missing callable ${name}`);
  assert.equal(Object.keys(entry).length, 122);
});
