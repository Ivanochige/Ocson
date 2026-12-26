"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const A = require("../functions/src/reports/analytics");

test("aging bucket classification and arrears ageing aggregation", () => {
  assert.equal(A.agingBucket(0), "current");
  assert.equal(A.agingBucket(30), "1-30");
  assert.equal(A.agingBucket(31), "31-60");
  assert.equal(A.agingBucket(90), "61-90");
  assert.equal(A.agingBucket(91), "90+");
  const agg = A.buildArrearsAging([
    { daysOverdue: 0, arrearsUnits: 0 },
    { daysOverdue: 12, arrearsUnits: 5000 },
    { daysOverdue: 45, arrearsUnits: 7000 },
    { daysOverdue: 120, arrearsUnits: 9000 }
  ]);
  assert.equal(agg.totalAccounts, 4);
  assert.equal(agg.totalArrearsUnits, 21000);
  assert.deepEqual(agg.buckets.map(b => b.bucket), A.AGING_BUCKETS);
  assert.equal(agg.buckets[1].arrearsUnits, 5000);
  assert.equal(agg.buckets[4].arrearsUnits, 9000);
});

test("collection rate in basis points handles zero scheduled amount", () => {
  assert.equal(A.collectionRateBps(5000, 10000), 5000);
  assert.equal(A.collectionRateBps(0, 0), null);
  assert.equal(A.collectionRateBps(3000, 2000), 15000);
});

test("CSV escapes delimiters and neutralises spreadsheet formula injection", () => {
  assert.equal(A.csvCell("=HYPERLINK(\"x\")"), '"\'=HYPERLINK(""x"")"');
  assert.equal(A.csvCell("+SUM(A1:A2)"), "'+SUM(A1:A2)");
  assert.equal(A.csvCell("@cmd"), "'@cmd");
  assert.equal(A.csvCell("-1000"), "-1000");
  assert.equal(A.csvCell("-rm"), "'-rm");
  assert.equal(A.csvCell('a,"b"'), '"a,""b"""');
  const csv = A.toCSV(["loanId", "amountUnits"], [
    { loanId: "LN-1", amountUnits: 10000 },
    { loanId: "=1+1", amountUnits: 20000 }
  ]);
  assert.equal(csv, 'loanId,amountUnits\r\nLN-1,10000\r\n\'=1+1,20000\r\n');
});

test("PDF table data is bounded and reports truncation without fabricating rows", () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({ ref: `R${i}`, amountUnits: i * 100 }));
  const pdf = A.toPdfTable("Ocson — cashflow", ["ref", "amountUnits"], rows, { maxRows: 5 });
  assert.equal(pdf.headers[1], "amountUnits");
  assert.equal(pdf.rows.length, 5);
  assert.equal(pdf.rowCount, 12);
  assert.equal(pdf.truncated, true);
});

test("Phase 7 frontend module loads with report and email API wrappers", () => {
  const document = {
    documentElement: { dataset: {}, style: { setProperty() {} } },
    body: { dataset: {}, prepend() {}, appendChild() {} },
    head: { appendChild() {} },
    querySelector: () => null, querySelectorAll: () => [],
    createElement: () => ({ setAttribute() {}, appendChild() {}, remove() {}, classList: { add() {}, toggle() {} } }),
    addEventListener() {}
  };
  const ctx = {
    location: { hostname: "example.github.io", protocol: "https:", pathname: "/reports.html", search: "" },
    navigator: { onLine: true }, document, addEventListener() {},
    matchMedia: () => ({ matches: false }),
    Intl, Date, Math, Number, String, Boolean, Array, Object, Promise, Error,
    setTimeout, clearTimeout, console, URL, URLSearchParams, Blob: class {}, crypto: { randomUUID: () => "uuid-1" }
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  ["js/utils.js", "js/permissions.js", "js/api.js", "js/accounting.js", "js/reports.js"].forEach(f =>
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), "utf8"), ctx, { filename: f }));
  assert.equal(typeof ctx.OcsonReports.init, "function");
  for (const name of ["getPortfolioReport", "getSavingsReport", "getArrearsReport", "getGroupReport",
    "getCashflowReport", "getJournalReport", "exportReport", "getEmailProviderStatus",
    "queueCustomerEmail", "getEmailQueue", "sendQueuedEmails"]) {
    assert.equal(typeof ctx.OcsonAPI[name], "function", `Missing API wrapper ${name}`);
  }
  const html = fs.readFileSync(path.join(ROOT, "reports.html"), "utf8");
  assert.ok(html.includes("./js/reports.js"));
  assert.ok(html.includes("data-rp-tab=\"arrears\""));
  assert.ok(html.includes("id=\"ex-run\""));
  assert.ok(html.includes("id=\"em-send\""));
  const sw = fs.readFileSync(path.join(ROOT, "service-worker.js"), "utf8");
  assert.ok(/ocson-shell-v[7-9]/.test(sw));
  assert.ok(sw.includes("./reports.html"));
  assert.ok(sw.includes("./js/reports.js"));
});

test("Firestore rules guard email queue and callable exports cover Phase 7", () => {
  const rules = fs.readFileSync(path.join(ROOT, "firestore.rules"), "utf8");
  assert.ok(rules.includes("match /email_notifications/{docId}"));
  assert.ok(/allow write: if false;/.test(rules.split("match /email_notifications/{docId}")[1].split("\n")[0]));
  const entry = require("../functions/src/index.js");
  for (const name of [
    "getPortfolioReport", "getSavingsReport", "getArrearsReport", "getGroupReport",
    "getCashflowReport", "getJournalReport", "exportReport",
    "getEmailProviderStatus", "queueCustomerEmail", "getEmailQueue", "sendQueuedEmails"
  ]) assert.equal(typeof entry[name], "function", `Missing callable ${name}`);
  assert.equal(Object.keys(entry).length, 122);
});
