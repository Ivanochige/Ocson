"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");

function makeSandbox() {
  const document = {
    documentElement: { dataset: {}, style: { setProperty() {} } },
    title: "Ocson",
    body: { prepend() {}, appendChild() {} },
    head: { appendChild() {} },
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => ({ setAttribute() {}, appendChild() {}, remove() {}, classList: { add() {}, toggle() {} } }),
    addEventListener() {}
  };
  const window = {
    location: { hostname: "example.github.io", protocol: "https:", pathname: "/dashboard.html", search: "" },
    navigator: { onLine: true },
    document,
    addEventListener() {},
    matchMedia: () => ({ matches: false }),
    Intl, Date, Math, Number, String, Boolean, Array, Object, Promise, Error,
    setTimeout, clearTimeout, console, URL, URLSearchParams, Blob: class {}
  };
  window.window = window;
  vm.createContext(window);
  return window;
}

function load(ctx, relPath) {
  vm.runInContext(fs.readFileSync(path.join(ROOT, relPath), "utf8"), ctx, { filename: relPath });
}

test("core frontend modules load and expose expected API", () => {
  const ctx = makeSandbox();
  ["js/utils.js", "js/permissions.js", "js/api.js", "js/branding.js", "js/notifications.js",
    "js/auth.js", "js/validation.js", "js/dashboard.js", "js/app.js", "js/login.js"]
    .forEach(f => load(ctx, f));

  assert.equal(ctx.OcsonUtils.toAmountUnits("50,000.6"), 50001);
  assert.equal(ctx.OcsonUtils.formatMoney(150000), "UGX 150,000");
  assert.equal(ctx.OcsonUtils.formatDate("2026-12-22T10:00:00Z"), "22/12/2026");
  assert.equal(ctx.OcsonUtils.escapeHtml("<script>"), "&lt;script&gt;");
  assert.equal(ctx.OcsonPermissions.ROLES.length, 6);
  assert.equal(ctx.OcsonBranding.DEFAULTS.displayName, "OCSON");
  assert.equal(typeof ctx.OcsonAuth.guard, "function");
  assert.equal(typeof ctx.OcsonApp.boot, "function");
  assert.equal(typeof ctx.OcsonDashboard.init, "function");
  assert.equal(typeof ctx.OcsonNotifications.init, "function");
});

test("client-side permission gating of super admin and standard roles", () => {
  const ctx = makeSandbox();
  load(ctx, "js/utils.js");
  load(ctx, "js/permissions.js");
  ctx.OcsonPermissions.setSession({ role: "cashier", permissions: ["view_records", "create_records", "receive_repayments"] });
  assert.equal(ctx.OcsonPermissions.has("receive_repayments"), true);
  assert.equal(ctx.OcsonPermissions.has("approve_transactions"), false);
  ctx.OcsonPermissions.setSession({ role: "super_admin", permissions: [] });
  assert.equal(ctx.OcsonPermissions.has("change_settings"), true);
});
