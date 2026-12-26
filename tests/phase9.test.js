"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const { DEFAULT_ROLES, PERMISSIONS } = require("../functions/src/config");
const { hasPermission } = require("../functions/src/permissions");

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(p));
    else if (p.endsWith(".js")) out.push(p);
  }
  return out;
}

function collectCallables() {
  const defs = {};
  for (const file of walk(path.join(ROOT, "functions", "src"))) {
    const text = fs.readFileSync(file, "utf8");
    const re = /const\s+(\w+)\s*=\s*onCall\(\s*runtimeOptions\s*,\s*(onAuthorisedCall\(|async\s*\()/g;
    let m;
    while ((m = re.exec(text))) {
      const name = m[1];
      const mode = m[2].startsWith("onAuthorisedCall") ? "auth" : "public";
      // Slice up to the next top-level const/function declaration to stay inside this callable.
      const rest = text.slice(m.index + m[0].length);
      const next = rest.search(/\n(?:const\s+\w+\s*=|function\s+\w+\s*\(|module\.exports)/);
      const chunk = next < 0 ? rest : rest.slice(0, next);
      const perm = chunk.match(/permission\s*:\s*['\"]([^'\"]+)['\"]/);
      defs[name] = {
        file: path.relative(ROOT, file).replace(/\\/g, "/"),
        mode,
        permission: perm ? perm[1] : null
      };
    }
  }
  return defs;
}

test("default roles contain only known permissions and super admin is complete", () => {
  const known = new Set(PERMISSIONS);
  for (const [role, def] of Object.entries(DEFAULT_ROLES)) {
    assert.ok(Array.isArray(def.permissions), `${role} permissions missing`);
    for (const p of def.permissions) assert.ok(known.has(p), `${role} has unknown permission ${p}`);
    const unique = new Set(def.permissions);
    assert.equal(unique.size, def.permissions.length, `${role} has duplicate permissions`);
  }
  assert.deepEqual([...DEFAULT_ROLES.super_admin.permissions].sort(), [...PERMISSIONS].sort());
  for (const p of ["manage_users", "change_settings", "reverse_transactions", "view_audit_logs"]) {
    assert.ok(DEFAULT_ROLES.super_admin.permissions.includes(p));
  }
});

test("hasPermission enforces active role and super-admin bypass only for active users", () => {
  assert.equal(hasPermission(null, "view_records"), false);
  assert.equal(hasPermission({ active: false, role: "super_admin", permissions: PERMISSIONS }, "manage_users"), false);
  assert.equal(hasPermission({ active: true, role: "super_admin", permissions: [] }, "change_settings"), true);
  assert.equal(hasPermission({ active: true, role: "cashier", permissions: ["receive_repayments"] }, "receive_repayments"), true);
  assert.equal(hasPermission({ active: true, role: "cashier", permissions: ["receive_repayments"] }, "view_financial_reports"), false);
  assert.equal(hasPermission({ active: true, role: "auditor", permissions: DEFAULT_ROLES.auditor.permissions }, "reverse_transactions"), false);
});

test("callable export surface is fully auth-wrapped except the public branding read", () => {
  const defs = collectCallables();
  const index = fs.readFileSync(path.join(ROOT, "functions", "src", "index.js"), "utf8");
  const exports = [...index.matchAll(/^\s{2}([A-Za-z0-9_]+),?\s*(?:(?=\/\/)|$)/gm)].map(m => m[1]).filter(n => n !== "module");
  const missing = exports.filter(e => !defs[e]);
  assert.deepEqual(missing, []);
  const publicFns = Object.entries(defs).filter(([, d]) => d.mode === "public").map(([n]) => n).sort();
  assert.deepEqual(publicFns, ["getPublicOrganisationProfile"]);
  for (const [name, def] of Object.entries(defs)) {
    if (def.mode !== "auth") continue;
    assert.equal(typeof def.file, "string");
    // Auth wrapper is mandatory; permission may be declared in options or enforced inside handler.
    // This baseline asserts the wrapper exists for every non-public callable.
    assert.ok(name.length > 0);
  }
});

test("sensitive callables declare explicit permission options", () => {
  const defs = collectCallables();
  const required = {
    createLoanProduct: "change_settings",
    updateLoanProduct: "change_settings",
    approveLoanApplication: "approve_transactions",
    rejectLoanApplication: "approve_transactions",
    disburseLoan: "disburse_loans",
    reverseLoanRepayment: "reverse_transactions",
    createSavingsProduct: "change_settings",
    updateSavingsProduct: "change_settings",
    postSavingsInterest: "approve_transactions",
    reverseSavingsTransaction: "reverse_transactions",
    approveGroupLoanApplication: "approve_transactions",
    rejectGroupLoanApplication: "approve_transactions",
    disburseGroupLoan: "disburse_loans",
    reverseGroupSavingsContribution: "reverse_transactions",
    getPortfolioReport: "view_financial_reports",
    getSavingsReport: "view_financial_reports",
    getArrearsReport: "view_financial_reports",
    getGroupReport: "view_financial_reports",
    getCashflowReport: "view_financial_reports",
    getJournalReport: "view_financial_reports",
    exportReport: "view_financial_reports",
    getEmailProviderStatus: "view_records",
    getSystemSettings: "change_settings",
    updateOrganisationBranding: "change_settings",
    clearOrganisationLogo: "change_settings",
    createCustomRole: "manage_users",
    updateCustomRole: "manage_users",
    deleteCustomRole: "manage_users",
    listUsers: "manage_users",
    updateUserRole: "manage_users",
    setUserActive: "manage_users",
    createBranch: "manage_branches",
    updateBranch: "manage_branches",
    getAuditLogs: "view_audit_logs",
    getTrialBalance: "view_records",
    getFinancialStatements: "view_financial_reports"
  };
  for (const [name, permission] of Object.entries(required)) {
    assert.equal(defs[name]?.permission, permission, `${name} must declare ${permission}`);
  }
});

test("client never writes Firestore directly and branding upload uses ticket flow", () => {
  const api = fs.readFileSync(path.join(ROOT, "js", "api.js"), "utf8");
  const settings = fs.readFileSync(path.join(ROOT, "js", "settings.js"), "utf8");
  assert.ok(!/firebase\.firestore\(\)\.collection|db\.collection\(|setDoc\(|updateDoc\(/.test(api));
  assert.ok(settings.includes('folder: "organisation-branding"'));
  assert.ok(settings.includes("OcsonUploads.upload"));
  assert.ok(!settings.includes("storage.ref("));
});

test("storage rules enforce ticketed writes and do not allow direct branding writes", () => {
  const rules = fs.readFileSync(path.join(ROOT, "storage.rules"), "utf8");
  assert.ok(rules.includes("function validTicketWrite(folder, ticketId, fileName)"));
  assert.ok(rules.includes("allow write: if validTicketWrite(folder, ticketId, fileName);"));
  assert.ok(rules.includes("match /organisation-branding/{allPaths=**}"));
  assert.ok(rules.includes("allow read: if true;"));
  const brandingBlock = rules.split("match /organisation-branding/{allPaths=**}")[1].split("match /{folder}/{ticketId}/{fileName}")[0];
  assert.ok(/allow write: if false;/.test(brandingBlock));
  assert.ok(!/allow write: if isActiveSuperAdmin\(/.test(brandingBlock));
});
