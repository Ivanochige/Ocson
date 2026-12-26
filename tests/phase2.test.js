"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const V = require("../functions/src/utilities/validation");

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

test("customer payload validation enforces identity and phone rules", () => {
  const ok = V.validateCustomerPayload({
    firstName: "Grace", lastName: "Nakato", phone: "+256 772 123456",
    dateOfBirth: "1990-05-14", email: "grace@example.org"
  });
  assert.equal(ok.phone, "+256772123456");
  assert.equal(ok.status, "active");
  assert.equal(ok.nationality, "Ugandan");

  assert.throws(() => V.validateCustomerPayload({ firstName: "A", lastName: "B", phone: "123" }), /telephone number/i);
  assert.throws(() => V.validateCustomerPayload({ firstName: "A", lastName: "B", phone: "+256772123456", dateOfBirth: "2099-01-01" }), /future/i);
  assert.throws(() => V.validateCustomerPayload({ firstName: "A", lastName: "B", phone: "+256772123456", gender: "unknown" }), /Invalid gender/i);
  assert.throws(() => V.dateOnly("14/05/1990", "Date"), /YYYY-MM-DD/);
});

test("upload ticket validation enforces type, size and safe file names", () => {
  const ticket = V.validateUploadTicket({
    folder: "customer-kyc", relatedId: "CUS00001", fileName: "../national id.jpg",
    contentType: "image/jpeg", size: 1024
  });
  assert.equal(ticket.fileName, ".._national id.jpg");
  assert.equal(ticket.contentType, "image/jpeg");
  assert.throws(() => V.validateUploadTicket({
    folder: "customer-kyc", relatedId: "CUS00001", fileName: "id.exe",
    contentType: "application/x-msdownload", size: 1024
  }), /Only JPG/);
  assert.throws(() => V.validateUploadTicket({
    folder: "customer-kyc", relatedId: "CUS00001", fileName: "big.png",
    contentType: "image/png", size: V.MAX_IMAGE_BYTES + 1
  }), /File size/);
  assert.throws(() => V.validateUploadTicket({
    folder: "customer-kyc", relatedId: "CUS00001", fileName: "bad<script>.jpg",
    contentType: "image/jpeg", size: 100
  }), /invalid characters/i);
});

test("Phase 2 frontend modules load and expose expected APIs", () => {
  const ctx = makeSandbox();
  ["js/utils.js", "js/permissions.js", "js/api.js", "js/validation.js",
    "js/uploads.js", "js/documents.js", "js/kyc.js",
    "js/customers.js", "js/customer-profile.js", "js/users.js"].forEach(f => load(ctx, f));

  assert.equal(ctx.OcsonUploads.ALLOWED.length, 4);
  assert.throws(() => ctx.OcsonUploads.validateFile(null), /Select a file/);
  assert.equal(ctx.OcsonUploads.validateFile({ type: "image/jpeg", size: 1024 }), true);
  assert.equal(ctx.OcsonDocuments.categoryLabel("national_id"), "National ID");
  assert.equal(typeof ctx.OcsonKyc.renderKycSection, "function");
  assert.equal(typeof ctx.OcsonCustomers.init, "function");
  assert.equal(typeof ctx.OcsonCustomerProfile.init, "function");
  assert.equal(typeof ctx.OcsonStaff.init, "function");
  assert.equal(typeof ctx.OcsonAPI.getStaffDocuments, "function");
});

test("service worker caches all static pages and scripts", () => {
  const sw = fs.readFileSync(path.join(ROOT, "service-worker.js"), "utf8");
  const matches = [...sw.matchAll(/"\.\/([^"]+)"/g)].map(m => m[1]);
  const assets = matches.filter(p => /\.(html|js|css|json|png)$/.test(p));
  for (const asset of assets) {
    assert.equal(fs.existsSync(path.join(ROOT, asset)), true, `Missing cached asset: ${asset}`);
  }
  for (const page of ["customers.html", "customer-profile.html", "users.html"]) {
    assert.ok(assets.includes(page), `Service worker missing ${page}`);
  }
  for (const script of ["uploads.js", "documents.js", "kyc.js", "customers.js", "customer-profile.js", "users.js"]) {
    assert.ok(assets.includes("js/" + script), `Service worker missing js/${script}`);
  }
});

test("storage rules validate upload ticket parameters explicitly", () => {
  const rules = fs.readFileSync(path.join(ROOT, "storage.rules"), "utf8");
  assert.match(rules, /function validTicketWrite\(folder, ticketId, fileName\)/);
  assert.match(rules, /ticketData\(ticketId\)\.uploadedBy == request\.auth\.uid/);
  assert.match(rules, /ticketData\(ticketId\)\.fileName == fileName/);
  assert.match(rules, /request\.resource\.size <= ticketData\(ticketId\)\.maxBytes/);
  assert.match(rules, /request\.resource\.contentType in ticketData\(ticketId\)\.allowedTypes/);
});

test("Cloud Functions entry exports all Phase 1 and Phase 2 callables", () => {
  const entry = require("../functions/src/index.js");
  const expected = [
    "getPublicOrganisationProfile", "bootstrapFirstAdmin", "getMySession", "recordLoginActivity",
    "getDashboardData", "getNotifications", "markNotificationRead",
    "createCustomer", "updateCustomer", "changeCustomerStatus", "searchCustomers",
    "getCustomerProfile", "getCustomerStatement", "reviewKycDocument", "getKycQueue",
    "recordCustomerCommunication", "createUploadTicket", "completeUpload",
    "getDocumentDownloadUrl", "getStaffDocuments", "removeDocument"
  ];
  for (const name of expected) assert.equal(typeof entry[name], "function", `Missing callable ${name}`);
});
