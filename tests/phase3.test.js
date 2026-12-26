"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const B = require("../functions/src/savings/balance");
const V = require("../functions/src/utilities/validation");
const N = require("../functions/src/utilities/numbering");

test("savings balance derivation uses posted entries only and includes reversals", () => {
  const txns = [
    { type: "deposit", amountUnits: 100000, status: "posted" },
    { type: "interest", amountUnits: 250, status: "posted" },
    { type: "withdrawal", amountUnits: 40000, status: "posted" },
    { type: "fee", amountUnits: 500, status: "posted" },
    { type: "withdrawal", amountUnits: 999999, status: "reversed" },
    { type: "withdrawal", amountUnits: 10000, status: "posted", reversalOf: "T1" }
  ];
  const bal = B.computeSavingsBalance(txns);
  assert.equal(bal.depositsUnits, 100000);
  assert.equal(bal.interestUnits, 250);
  assert.equal(bal.withdrawalsUnits, 40000);
  assert.equal(bal.feesUnits, 500);
  assert.equal(bal.reversalsUnits, 10000);
  assert.equal(bal.balanceUnits, 69750);
});

test("interest calculation uses integer UGX and basis points with 365-day year", () => {
  assert.equal(B.interestForPeriod(365000, 1000, 365), 36500); // 10% p.a. on 365,000 for 1 year
  assert.equal(B.interestForPeriod(100000, 500, 30), 411);
  assert.equal(B.interestForPeriod(0, 1000, 365), 0);
  assert.equal(B.interestForPeriod(-500, 1000, 365), 0);
});

test("statementRows computes chronological running balances", () => {
  const rows = B.statementRows([
    { transactionId: "T2", reference: "WDL-1", type: "withdrawal", amountUnits: 20000, postedAtIso: "2026-01-02T10:00:00Z", status: "posted" },
    { transactionId: "T1", reference: "DEP-1", type: "deposit", amountUnits: 50000, postedAtIso: "2026-01-01T10:00:00Z", status: "posted" }
  ]);
  assert.deepEqual(rows.map(r => r.reference), ["DEP-1", "WDL-1"]);
  assert.deepEqual(rows.map(r => r.balanceUnits), [50000, 30000]);
  assert.equal(rows[1].amountUnits, -20000);
});

test("amount and rate validation reject decimals, negatives and invalid ranges", () => {
  assert.equal(V.amountUnits("50,000", "Amount"), 50000);
  assert.equal(V.amountUnits("0", "Amount", { allowZero: true }), 0);
  assert.throws(() => V.amountUnits("50000.5", "Amount"), /whole UGX/);
  assert.throws(() => V.amountUnits("-100", "Amount"), /whole UGX/);
  assert.throws(() => V.amountUnits("0", "Amount"), /between 1/);
  assert.equal(V.rateBps("12.5"), 1250);
  assert.throws(() => V.rateBps("120"), /out of range/);
  assert.throws(() => V.rateBps("abc"), /numeric/);
});

test("numbering reservation reads all series before any writes", async () => {
  const admin = require("../functions/node_modules/firebase-admin");
  if (!admin.apps.length) admin.initializeApp();
  const reads = [];
  const writes = [];
  const fakeTx = {
    get: async ref => { reads.push(ref.id); return { exists: false, data: () => ({}) }; },
    set: (ref, val) => { writes.push({ id: ref.id, lastNumber: val.lastNumber }); }
  };
  const numbers = await N.reserveNumbers(fakeTx, [
    { seriesId: "savings", prefix: "SAV", width: 5 },
    { seriesId: "savings_deposit", prefix: "DEP", width: 6, count: 2 }
  ]);
  assert.equal(reads.length, 2);
  assert.equal(writes.length, 2);
  assert.equal(numbers[0][0], "SAV-2026-00001");
  assert.deepEqual(numbers[1], ["DEP-2026-000001", "DEP-2026-000002"]);
});

test("Phase 3 frontend module loads and service worker caches it", () => {
  const document = {
    documentElement: { dataset: {}, style: { setProperty() {} } },
    body: { prepend() {}, appendChild() {} }, head: { appendChild() {} },
    querySelector: () => null, querySelectorAll: () => [],
    createElement: () => ({ setAttribute() {}, appendChild() {}, remove() {}, classList: { add() {}, toggle() {} } }),
    addEventListener() {}
  };
  const ctx = {
    location: { hostname: "example.github.io", protocol: "https:", pathname: "/savings.html", search: "" },
    navigator: { onLine: true }, document, addEventListener() {},
    matchMedia: () => ({ matches: false }),
    Intl, Date, Math, Number, String, Boolean, Array, Object, Promise, Error,
    setTimeout, clearTimeout, console, URL, URLSearchParams, Blob: class {}, crypto: { randomUUID: () => "uuid-1" }
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  ["js/utils.js", "js/permissions.js", "js/api.js", "js/validation.js", "js/savings.js"].forEach(f =>
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), "utf8"), ctx, { filename: f }));
  assert.equal(typeof ctx.OcsonSavings.init, "function");
  assert.equal(typeof ctx.OcsonAPI.recordSavingsDeposit, "function");
  const sw = fs.readFileSync(path.join(ROOT, "service-worker.js"), "utf8");
  assert.ok(sw.includes("./savings.html"));
  assert.ok(sw.includes("./js/savings.js"));
});

test("Cloud Functions entry exports all Phase 3 savings callables", () => {
  const entry = require("../functions/src/index.js");
  for (const name of [
    "createSavingsProduct", "updateSavingsProduct", "listSavingsProducts",
    "openSavingsAccount", "recordSavingsDeposit", "recordSavingsWithdrawal",
    "postSavingsInterest", "reverseSavingsTransaction",
    "getSavingsAccount", "searchSavingsAccounts", "getSavingsStatement", "getSavingsReceipt"
  ]) assert.equal(typeof entry[name], "function", `Missing callable ${name}`);
});
