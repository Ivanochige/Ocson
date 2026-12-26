"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
// Loading the entry point initialises the Firebase Admin app before module-level getFirestore() calls.
require("../functions/src/index.js");
const admin = require("../functions/src/settings/admin");

test("custom role identifiers, colours and reserved permissions are constrained", () => {
  assert.equal(admin.ROLE_ID.test("branch_manager"), true);
  assert.equal(admin.ROLE_ID.test("Branch Manager"), false);
  assert.equal(admin.ROLE_ID.test("ab"), false);
  assert.equal(admin.HEX_COLOR.test("#0f3d3e"), true);
  assert.equal(admin.HEX_COLOR.test("red"), false);
  assert.deepEqual(admin.RESERVED_PERMISSIONS, ["manage_users", "change_settings"]);
});

test("Phase 8 frontend module loads with settings API wrappers and navigation", () => {
  const document = {
    documentElement: { dataset: {}, style: { setProperty() {} } },
    body: { dataset: { settingsView: "settings" }, prepend() {}, appendChild() {} },
    head: { appendChild() {} },
    querySelector: () => null, querySelectorAll: () => [],
    createElement: () => ({ setAttribute() {}, appendChild() {}, remove() {}, classList: { add() {}, toggle() {} } }),
    addEventListener() {}
  };
  const ctx = {
    location: { hostname: "example.github.io", protocol: "https:", pathname: "/settings.html", search: "" },
    navigator: { onLine: true }, document, addEventListener() {},
    matchMedia: () => ({ matches: false }),
    Intl, Date, Math, Number, String, Boolean, Array, Object, Promise, Error, Set,
    setTimeout, clearTimeout, console, URL, URLSearchParams, Blob: class {}, crypto: { randomUUID: () => "uuid-1" }
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  ["js/utils.js", "js/permissions.js", "js/api.js", "js/branding.js", "js/settings.js"].forEach(f =>
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), "utf8"), ctx, { filename: f }));
  assert.equal(typeof ctx.OcsonSettings.init, "function");
  for (const name of ["getSystemSettings", "updateOrganisationBranding", "clearOrganisationLogo",
    "updateSystemSettings", "createCustomRole", "updateCustomRole", "deleteCustomRole",
    "listUsers", "updateUserRole", "setUserActive", "getBranches", "createBranch",
    "updateBranch", "getNumberingSeries", "getAuditLogs"]) {
    assert.equal(typeof ctx.OcsonAPI[name], "function", `Missing API wrapper ${name}`);
  }
  const nav = ctx.OcsonPermissions.NAV_ITEMS.find(i => i.id === "users");
  assert.equal(nav.href, "roles.html");
  assert.ok(ctx.OcsonPermissions.NAV_ITEMS.some(i => i.href === "settings.html"));
  for (const page of ["settings.html", "roles.html"]) {
    const html = fs.readFileSync(path.join(ROOT, page), "utf8");
    assert.ok(html.includes("./js/settings.js"), `Missing settings module in ${page}`);
  }
  const branding = fs.readFileSync(path.join(ROOT, "js/branding.js"), "utf8");
  assert.ok(branding.includes("profile.darkLogoPath || profile.logoPath"));
  const sw = fs.readFileSync(path.join(ROOT, "service-worker.js"), "utf8");
  assert.ok(/ocson-shell-v[8-9]/.test(sw));
  assert.ok(sw.includes("./settings.html") && sw.includes("./roles.html") && sw.includes("./js/settings.js"));
});

test("Firestore rules deny client writes to settings, roles, branches, numbering and audit", () => {
  const rules = fs.readFileSync(path.join(ROOT, "firestore.rules"), "utf8");
  const patterns = {
    roles: "match /roles/{roleId}",
    users: "match /users/{uid}"
  };
  for (const c of ["roles", "permissions", "system_settings", "users", "branches", "numbering_series", "audit_logs"]) {
    const pattern = patterns[c] || `match /${c}/{docId}`;
    assert.ok(rules.includes(pattern), `Missing rules for ${c}`);
    assert.ok(/allow write: if false;/.test(rules.split(pattern)[1].split("\n").slice(0, 4).join("\n")), `Client writes allowed on ${c}`);
  }
});

test("Firebase callable exports cover Phase 8 (122 total)", () => {
  const entry = require("../functions/src/index.js");
  for (const name of [
    "getSystemSettings", "updateOrganisationBranding", "clearOrganisationLogo", "updateSystemSettings",
    "createCustomRole", "updateCustomRole", "deleteCustomRole",
    "listUsers", "updateUserRole", "setUserActive",
    "getBranches", "createBranch", "updateBranch",
    "getNumberingSeries", "getAuditLogs"
  ]) assert.equal(typeof entry[name], "function", `Missing callable ${name}`);
  assert.equal(Object.keys(entry).length, 122);
});
