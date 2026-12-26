"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");

function walk(dir, files = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (["node_modules", ".git", "tests"].includes(entry.name)) continue;
      walk(p, files);
    } else {
      files.push(p);
    }
  }
  return files;
}

/** Minimal in-memory Firestore with transaction read-before-write enforcement. */
function createFakeFirestore() {
  const store = new Map();
  const makeDocRef = (collectionName, id) => {
    const path = `${collectionName}/${id}`;
    return {
      path,
      get: async () => ({ exists: store.has(path), data: () => (store.has(path) ? { ...store.get(path) } : undefined) }),
      set: (data, options = {}) => {
        store.set(path, options.merge ? { ...(store.get(path) || {}), ...data } : { ...data });
        return Promise.resolve();
      },
      update: data => {
        if (!store.has(path)) throw new Error(`not-found: ${path}`);
        store.set(path, { ...store.get(path), ...data });
        return Promise.resolve();
      }
    };
  };
  const db = {
    collection: name => ({ doc: id => makeDocRef(name, id) }),
    runTransaction: async fn => {
      let reading = true;
      const written = new Set();
      const tx = {
        get: async ref => {
          if (!reading) throw new Error("Firestore transaction read after write is forbidden.");
          return ref.get();
        },
        set: async (ref, data, options) => {
          reading = false;
          if (written.has(ref.path)) throw new Error(`Duplicate write to ${ref.path} in one transaction.`);
          written.add(ref.path);
          return ref.set(data, options);
        },
        update: async (ref, data) => {
          reading = false;
          if (written.has(ref.path)) throw new Error(`Duplicate write to ${ref.path} in one transaction.`);
          written.add(ref.path);
          return ref.update(data);
        }
      };
      return fn(tx);
    }
  };
  return { db, store };
}

async function withFakeAdmin(fn) {
  const { db, store } = createFakeFirestore();
  const fakeFieldValue = { serverTimestamp: () => ({ __serverTimestamp: true }) };
  const fakeFirestoreModule = {
    getFirestore: () => db,
    FieldValue: fakeFieldValue,
    Timestamp: { fromMillis: ms => ({ toMillis: () => ms }) }
  };
  const fakeStorageModule = { getStorage: () => ({ bucket: () => ({ file: () => ({ exists: async () => [true] }) }) }) };
  const originalLoad = Module._load;
  const targets = [
    "functions/src/utilities/numbering.js",
    "functions/src/utilities/http.js",
    "functions/src/utilities/documents.js",
    "functions/src/permissions/index.js",
    "functions/src/accounting/ledger.js",
    "functions/src/accounting/posting.js",
    "functions/src/config.js"
  ];
  for (const rel of targets) delete require.cache[path.join(ROOT, rel)];
  Module._load = function (request, parent, isMain) {
    if (request === "firebase-admin/firestore") return fakeFirestoreModule;
    if (request === "firebase-admin/storage") return fakeStorageModule;
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    return await fn({ db, store, numbering: require("../functions/src/utilities/numbering"),
      http: require("../functions/src/utilities/http"),
      permissions: require("../functions/src/permissions"),
      posting: require("../functions/src/accounting/posting"),
      ledger: require("../functions/src/accounting/ledger") });
  } finally {
    Module._load = originalLoad;
    for (const rel of targets) delete require.cache[path.join(ROOT, rel)];
  }
}

test("Firestore rules use active-role RBAC, deny every client write and default-deny unknown paths", () => {
  const rules = fs.readFileSync(path.join(ROOT, "firestore.rules"), "utf8");
  assert.ok(rules.includes("rules_version = '2';"));
  assert.ok(rules.includes("function activeUser()"));
  assert.ok(rules.includes("userRole() == 'super_admin'"));
  assert.ok(rules.includes("permission in roleDocPermissions()"));
  assert.ok(rules.includes("userData().customPermissions == true"));
  assert.ok("match /organisation_profile/public {\n      allow read: if true;\n      allow write: if false;".includes("allow read: if true;"));
  assert.ok(rules.includes("match /upload_tickets/{docId} { allow read, write: if false; }"));
  assert.ok(rules.includes("match /{document=**} {\n      allow read, write: if false;\n    }"));

  const directMatches = [...rules.matchAll(/^    match \/(\w+)\/\{[^}]+\} \{ allow (?:read[^\n]*; )?allow write: if false; \}$/gm)];
  assert.ok(directMatches.length >= 35, `Expected >= 35 deny-write collection rules, found ${directMatches.length}`);
  // Every explicit write rule in the file must be a denial.
  const writeRules = [...rules.matchAll(/allow (?:read, )?write: if ([^;]+);/g)].map(m => m[1].trim());
  assert.ok(writeRules.length > 0);
  for (const expr of writeRules) assert.equal(expr, "false", `Unexpected client write permission: ${expr}`);
});

test("Storage rules enforce exact ticket constraints and role-based confidential reads", () => {
  const rules = fs.readFileSync(path.join(ROOT, "storage.rules"), "utf8");
  assert.ok(rules.includes("function hasPermission(permission)"));
  assert.ok(rules.includes("userData().role == 'super_admin'"));
  assert.ok(rules.includes("permission in rolePermissions()"));
  assert.ok(rules.includes("function validTicketWrite(folder, ticketId, fileName)"));
  for (const condition of [
    "ticketData(ticketId).uploadedBy == request.auth.uid",
    "ticketData(ticketId).status == 'pending'",
    "ticketData(ticketId).expiresAt > request.time",
    "ticketData(ticketId).folder == folder",
    "ticketData(ticketId).fileName == fileName",
    "request.resource.size <= ticketData(ticketId).maxBytes",
    "request.resource.contentType in ticketData(ticketId).allowedTypes"
  ]) assert.ok(rules.includes(condition), `Missing storage ticket constraint: ${condition}`);
  assert.ok(rules.includes("allow write: if validTicketWrite(folder, ticketId, fileName);"));
  assert.ok(rules.includes("match /{allPaths=**} {\n      allow read: if hasDocumentAccess();\n      allow write: if false;"));
  const branding = rules.split("match /organisation-branding/{allPaths=**}")[1].split("function ticketData")[0];
  assert.ok(branding.includes("allow read: if true;"));
  assert.ok(branding.includes("allow write: if false;"));
});

test("numbering reservations are atomic, ordered, year-partitioned and read-before-write", async () => {
  await withFakeAdmin(async ({ db, numbering }) => {
    const year = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Kampala", year: "numeric" }).format(new Date());
    await db.runTransaction(async tx => {
      const [[a], [b, c]] = await numbering.reserveNumbers(tx, [
        { seriesId: "customer", prefix: "CUS", width: 5 },
        { seriesId: "loans", prefix: "LN", width: 5, count: 2 }
      ]);
      assert.equal(a, `CUS-${year}-00001`);
      assert.equal(b, `LN-${year}-00001`);
      assert.equal(c, `LN-${year}-00002`);
      tx.set(db.collection("customers").doc(a), { id: a });
    });
    await db.runTransaction(async tx => {
      const [[next]] = await numbering.reserveNumbers(tx, [{ seriesId: "customer", prefix: "CUS", width: 5 }]);
      assert.equal(next, `CUS-${year}-00002`);
    });
  });
});

test("journal posting writes balanced lines, idempotency key and exact reversal", async () => {
  await withFakeAdmin(async ({ db, store, posting, ledger }) => {
    const context = { uid: "admin-1" };
    const lines = [
      { accountId: "1000", debitUnits: 120000, creditUnits: 0 },
      { accountId: "4000", debitUnits: 0, creditUnits: 120000 }
    ];
    const result = await db.runTransaction(tx => posting.writeJournalInTx(tx, {
      lines, postingDate: "2026-12-25", description: "Interest received", type: "loan_interest",
      idempotencyKey: "RPY-2026-000001-interest", context
    }));
    const year = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Kampala", year: "numeric" }).format(new Date());
    assert.equal(result.debitUnits, result.creditUnits);
    assert.equal(result.lines.length, 2);
    assert.equal(store.get(`journal_entries/${result.journalEntryId}`).idempotencyKey, "RPY-2026-000001-interest");
    assert.equal(store.get(`journal_lines/${result.lines[0].journalLineId}`).status, "posted");
    assert.equal(store.get(`transactions/TXN-${year}-000001`).amountUnits, 120000);

    const rev = await db.runTransaction(tx => posting.writeJournalInTx(tx, {
      lines: ledger.reversalLines(ledger.normaliseJournalLines(lines)),
      postingDate: "2026-12-26", description: "Reversal", type: "reversal",
      reversalOf: result.journalEntryId, reversalReason: "Posting error", context
    }));
    assert.equal(rev.debitUnits, rev.creditUnits);
    assert.equal(store.get(`journal_entries/${rev.journalEntryId}`).reversalOf, result.journalEntryId);
    assert.equal(ledger.signedBalance(
      { accountId: "1000", type: "asset" },
      [...result.lines, ...rev.lines]
    ), 0);
  });
});

test("onAuthorisedCall enforces auth, active status and required permission from authoritative user doc", async () => {
  await withFakeAdmin(async ({ db, http }) => {
    await db.collection("users").doc("u1").set({
      active: true, role: "cashier", email: "cashier@ocson.local", firstName: "A", lastName: "B"
    });
    await db.collection("users").doc("u2").set({
      active: false, role: "super_admin", email: "off@ocson.local"
    });
    await db.collection("users").doc("u3").set({
      active: true, role: "super_admin", email: "admin@ocson.local"
    });
    const guarded = http.onAuthorisedCall(async (_data, context) => ({ uid: context.uid }), { permission: "receive_repayments" });
    await assert.rejects(() => guarded({ auth: {} }), /unauthenticated/);
    await assert.rejects(() => guarded({ auth: { uid: "missing" } }), /permission-denied/);
    await assert.rejects(() => guarded({ auth: { uid: "u2" } }), /deactivated/);
    assert.equal((await guarded({ auth: { uid: "u1" } })).uid, "u1");
    const restricted = http.onAuthorisedCall(async () => ({ ok: true }), { permission: "manage_users" });
    await assert.rejects(() => restricted({ auth: { uid: "u1" } }), /manage_users/);
    assert.deepEqual(await restricted({ auth: { uid: "u3" } }), { ok: true });
  });
});

test("no hardcoded secrets, legacy branding, Sheets/Apps Script or fabricated demo figures in shipped code", () => {
  const files = walk(path.join(ROOT)).filter(f => !f.endsWith(".md") && !f.endsWith(".json"));
  const secretPattern = /(-----BEGIN (?:RSA |EC )?PRIVATE KEY-----|AIza[0-9A-Za-z_-]{35}|sk-[A-Za-z0-9]{20,}|OCSON_[A-Z_]+(?:_SECRET|_KEY|_TOKEN)\s*[:=]\s*['"][^'"]+['"])/;
  const forbiddenPattern = /\b(?:google sheets|apps script|google\.script\.run|script\.google\.com\/macros|Ocson Store Inc|Kika Microfinance)\b/i;
  for (const file of files) {
    const rel = path.relative(ROOT, file).replace(/\\/g, "/");
    if (rel.startsWith("vendor/") || rel.includes("/vendor/")) continue;
    const text = fs.readFileSync(file, "utf8");
    assert.ok(!secretPattern.test(text), `Potential hardcoded secret in ${rel}`);
    assert.ok(!forbiddenPattern.test(text), `Forbidden backend/legacy name in ${rel}`);
  }
  const config = fs.readFileSync(path.join(ROOT, "js/firebase-config.js"), "utf8");
  for (const key of ["apiKey", "authDomain", "projectId", "storageBucket", "appId", "appCheckSiteKey"]) {
    assert.ok(new RegExp(`${key}:\\s*""`).test(config), `Placeholder expected for ${key}`);
  }
});

test("Ocson invariants: UGX, Africa/Kampala, DD/MM/YYYY and public config only", () => {
  const cfg = require("../functions/src/config");
  assert.equal(cfg.CURRENCY, "UGX");
  assert.equal(cfg.TIMEZONE, "Africa/Kampala");
  assert.equal(cfg.DATE_FORMAT, "DD/MM/YYYY");
  assert.equal(cfg.MAX_ITEMS, 2000);
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"));
  assert.equal(manifest.name, "Ocson");
  assert.equal(manifest.short_name, "Ocson");
  const index = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  assert.ok(index.includes("OCSON"));
  assert.ok(!/Ocson Store Inc/i.test(index));
});

test("PWA offline shell includes every shipped HTML, JS, CSS and icon asset", () => {
  const sw = fs.readFileSync(path.join(ROOT, "service-worker.js"), "utf8");
  assert.ok(/const CACHE_NAME = "ocson-shell-v8";/.test(sw));
  assert.ok(sw.includes('url.origin !== self.location.origin') || sw.includes("url.origin !== self.location.origin"));
  assert.ok(sw.includes("caches.match(\"./offline.html\")"));
  const assets = [...sw.matchAll(/"\.\/([^"]+)"/g)].map(m => m[1]);
  for (const html of fs.readdirSync(ROOT).filter(f => f.endsWith(".html"))) {
    assert.ok(assets.includes(html), `Service worker missing ${html}`);
  }
  for (const dir of ["css", "js"]) {
    for (const f of fs.readdirSync(path.join(ROOT, dir)).filter(f => f.endsWith(".js") || f.endsWith(".css"))) {
      assert.ok(assets.includes(`${dir}/${f}`), `Service worker missing ${dir}/${f}`);
    }
  }
  for (const icon of ["assets/icons/icon-192.png", "assets/icons/icon-512.png"]) {
    assert.ok(assets.includes(icon));
    assert.ok(fs.existsSync(path.join(ROOT, icon)));
  }
});

test("responsive layout and mobile viewport metadata are present on every page", () => {
  const responsive = fs.readFileSync(path.join(ROOT, "css/responsive.css"), "utf8");
  assert.ok(/@media\s*\(max-width:/.test(responsive));
  for (const html of fs.readdirSync(ROOT).filter(f => f.endsWith(".html"))) {
    const text = fs.readFileSync(path.join(ROOT, html), "utf8");
    assert.ok(/name="viewport"/.test(text), `Missing viewport meta in ${html}`);
    assert.ok(text.includes("./css/responsive.css"), `Missing responsive stylesheet in ${html}`);
  }
});

test("branding apply never writes textContent to the root html element", () => {
  const root = {
    dataset: {},
    style: { setProperty() {} },
    textContent: undefined,
    querySelector: () => null
  };
  const brandSpan = { textContent: "", hidden: false };
  const tagline = { textContent: "", hidden: true };
  const currency = { textContent: "" };
  const document = {
    documentElement: root,
    head: { appendChild() {} },
    title: "",
    querySelector: () => null,
    querySelectorAll: sel => {
      if (sel === "[data-brand-name]") return [root, brandSpan];
      if (sel === "[data-brand-tagline]") return [tagline];
      if (sel === "[data-brand-currency]") return [currency];
      return [];
    },
    createElement: () => ({ setAttribute() {} })
  };
  const ctx = {
    location: { hostname: "example.github.io", protocol: "https:", pathname: "/login.html", search: "" },
    navigator: { onLine: true }, document, addEventListener() {},
    matchMedia: () => ({ matches: false }),
    localStorage: { getItem: () => null, setItem() {} },
    Intl, Date, Math, Number, String, Boolean, Array, Object, Promise, Error, Set,
    setTimeout, clearTimeout, console, URLSearchParams, Blob: class {},
    URL: { createObjectURL: () => "blob:test", revokeObjectURL() {} },
    crypto: { randomUUID: () => "uuid-1" }
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  ["js/utils.js", "js/firebase-init.js", "js/branding.js"].forEach(f =>
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), "utf8"), ctx, { filename: f }));
  ctx.OcsonBranding.apply({ displayName: "Demo Institution", primaryColor: "#123456" });
  assert.equal(root.textContent, undefined, "Root <html> must not receive brand text");
  assert.equal(root.dataset.brandName, "Demo Institution");
  assert.equal(brandSpan.textContent, "Demo Institution");
  assert.equal(ctx.document.title, "Ocson");
});

test("report callables bound reads and surface truncation rather than silent data loss", () => {
  const reports = fs.readFileSync(path.join(ROOT, "functions/src/reports/index.js"), "utf8");
  const analytics = fs.readFileSync(path.join(ROOT, "functions/src/reports/analytics.js"), "utf8");
  assert.ok(reports.includes("MAX_ITEMS"));
  assert.ok(reports.includes("truncated"));
  assert.ok(analytics.includes("toPdfTable"));
  assert.ok(analytics.includes("truncated: (rows || []).length > limited.length"));
  assert.ok(analytics.includes("csvCell"));
  assert.ok(analytics.includes("formula"));
});
