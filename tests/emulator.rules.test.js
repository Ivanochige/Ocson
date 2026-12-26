/**
 * Ocson — Firebase Emulator Suite rules and concurrency tests (scaffolding).
 *
 * NOT EXECUTED in this workspace: Firebase CLI/emulator binaries are unavailable.
 * To run once the emulator and `@firebase/rules-unit-testing` are installed:
 *
 *   1. npm install --prefix functions @firebase/rules-unit-testing firebase-admin
 *      (or install `@firebase/rules-unit-testing` + `firebase` at the project root)
 *   2. firebase emulators:start --only auth,firestore,storage
 *   3. $env:OCSON_EMULATOR_TESTS = "1"
 *      $env:FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080"
 *      $env:FIREBASE_STORAGE_EMULATOR_HOST = "127.0.0.1:9199"
 *      node --test tests/emulator.rules.test.js
 *
 * Without OCSON_EMULATOR_TESTS=1 these tests are skipped so the default local
 * test command (`node --test tests/*.test.js`) stays green.
 */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const ENABLED = process.env.OCSON_EMULATOR_TESTS === "1";
const PROJECT_ID = "ocson-emulator-tests";

if (!ENABLED) {
  test("Firebase Emulator Suite rules/concurrency tests (require OCSON_EMULATOR_TESTS=1)", { skip: true }, () => {});
} else {
  let testEnv;
  let adminApp;
  let adminDb;
  let rulesTesting;

  const uid = "qa-active-staff";
  const inactiveUid = "qa-inactive-staff";
  const privilegedUid = "qa-privileged-staff";

  test.before(async () => {
    rulesTesting = require("@firebase/rules-unit-testing");
    testEnv = await rulesTesting.initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: {
        rules: fs.readFileSync(path.join(ROOT, "firestore.rules"), "utf8"),
        host: "127.0.0.1",
        port: Number(process.env.FIRESTORE_EMULATOR_PORT || 8080)
      },
      storage: {
        rules: fs.readFileSync(path.join(ROOT, "storage.rules"), "utf8"),
        host: "127.0.0.1",
        port: Number(process.env.STORAGE_EMULATOR_PORT || 9199),
        storageBucket: `${PROJECT_ID}.appspot.com`
      }
    });

    await testEnv.clearFirestore();
    await testEnv.withSecurityRulesDisabled(async ctx => {
      const db = ctx.firestore();
      await db.doc(`users/${uid}`).set({ uid, role: "loan_officer", active: true, customPermissions: false, permissions: [] });
      await db.doc(`users/${inactiveUid}`).set({ uid: inactiveUid, role: "super_admin", active: false });
      await db.doc(`users/${privilegedUid}`).set({ uid: privilegedUid, role: "super_admin", active: true });
      await db.doc("roles/loan_officer").set({ id: "loan_officer", permissions: ["view_records"] });
      await db.doc("organisation_profile/public").set({ displayName: "OCSON", currency: "UGX" });
      await db.doc("customers/c1").set({ customerNumber: "CUS-00001", fullName: "QA Customer" });
      await db.doc("audit_logs/a1").set({ action: "qa_seed", severity: "info" });
      await db.doc("notifications/n1").set({ visibleTo: [uid] });
      await db.doc("upload_tickets/ticket-ok").set({
        uploadedBy: uid, folder: "customer-kyc", fileName: "id.png", status: "pending",
        maxBytes: 1024, allowedTypes: ["image/png"],
        expiresAt: new Date(Date.now() + 5 * 60 * 1000)
      });
      await db.doc("upload_tickets/ticket-expired").set({
        uploadedBy: uid, folder: "customer-kyc", fileName: "id.png", status: "pending",
        maxBytes: 1024, allowedTypes: ["image/png"],
        expiresAt: new Date(Date.now() - 60 * 1000)
      });
    });

    const admin = require(path.join(ROOT, "functions/node_modules/firebase-admin/app"));
    const firestore = require(path.join(ROOT, "functions/node_modules/firebase-admin/firestore"));
    adminApp = admin.initializeApp({ projectId: PROJECT_ID });
    adminDb = firestore.getFirestore(adminApp);
  });

  test.after(async () => {
    if (adminApp) await adminApp.delete();
    if (testEnv) await testEnv.cleanup();
  });

  test("Firestore: public branding readable, all client writes denied", async () => {
    const { assertSucceeds, assertFails } = rulesTesting;
    const anon = testEnv.unauthenticatedContext();
    const staff = testEnv.authenticatedContext(uid);
    const admin = testEnv.authenticatedContext(privilegedUid);

    await assertSucceeds(anon.firestore().doc("organisation_profile/public").get());
    await assertFails(anon.firestore().doc("organisation_profile/public").set({ displayName: "X" }));
    await assertFails(admin.firestore().doc("organisation_profile/public").set({ displayName: "X" }));
    await assertFails(admin.firestore().doc("customers/c1").delete());
    await assertFails(staff.firestore().doc("upload_tickets/ticket-ok").get());
  });

  test("Firestore: active role permissions, inactive accounts and default deny", async () => {
    const { assertSucceeds, assertFails } = rulesTesting;
    const staff = testEnv.authenticatedContext(uid);
    const inactive = testEnv.authenticatedContext(inactiveUid);
    const admin = testEnv.authenticatedContext(privilegedUid);

    await assertSucceeds(staff.firestore().doc("customers/c1").get());
    await assertSucceeds(staff.firestore().doc("notifications/n1").get());
    await assertFails(staff.firestore().doc("audit_logs/a1").get());
    await assertFails(staff.firestore().doc("staff_documents/d1").get());
    await assertFails(inactive.firestore().doc("customers/c1").get());
    await assertSucceeds(admin.firestore().doc("audit_logs/a1").get());
    await assertFails(admin.firestore().doc("unknown_collection/x1").get());
  });

  test("Storage: branding public-read, confidential reads permission-gated", async () => {
    const { assertSucceeds, assertFails } = rulesTesting;
    const anon = testEnv.unauthenticatedContext();
    const staff = testEnv.authenticatedContext(uid);
    const admin = testEnv.authenticatedContext(privilegedUid);
    const brandingPath = "organisation-branding/logo/main.png";
    const privatePath = "customer-kyc/ticket-ok/id.png";

    await assertSucceeds(anon.storage().bucket().file(brandingPath).get());
    await assertFails(staff.storage().bucket().file(brandingPath).put(Buffer.from("x"), { contentType: "image/png" }));
    await assertFails(staff.storage().bucket().file(privatePath).get());
    await assertSucceeds(admin.storage().bucket().file(privatePath).get());
  });

  test("Storage: ticketed upload enforces owner, path, type, size and expiry", async () => {
    const { assertSucceeds, assertFails } = rulesTesting;
    const staff = testEnv.authenticatedContext(uid);
    const other = testEnv.authenticatedContext(privilegedUid);
    const bucket = staff.storage().bucket();
    const good = Buffer.from("png-bytes");
    const meta = { contentType: "image/png" };

    await assertSucceeds(bucket.file("customer-kyc/ticket-ok/id.png").put(good, meta));
    await assertFails(other.storage().bucket().file("customer-kyc/ticket-ok/id.png").put(good, meta));
    await assertFails(bucket.file("customer-kyc/ticket-ok/other.png").put(good, meta));
    await assertFails(bucket.file("customer-kyc/ticket-ok/id.png").put(Buffer.alloc(2048), meta));
    await assertFails(bucket.file("customer-kyc/ticket-ok/id.png").put(good, { contentType: "application/pdf" }));
    await assertFails(bucket.file("customer-kyc/ticket-expired/id.png").put(good, meta));
  });

  test("Concurrency: reserveNumbers produces unique sequential UGX references", async () => {
    const { nextNumber } = require(path.join(ROOT, "functions/src/utilities/numbering"));
    const numbers = await Promise.all(Array.from({ length: 12 }, () => nextNumber("QA_SEQ", "CUS", 5)));
    assert.equal(new Set(numbers).size, 12, "Concurrent allocations must be unique");
    const seq = numbers.map(n => Number(n.split("-").pop())).sort((a, b) => a - b);
    assert.deepEqual(seq, Array.from({ length: 12 }, (_, i) => i + 1));
    assert.match(numbers[0], /^CUS-\d{4}-00001$/);
    assert.ok(adminDb, "Admin Firestore handle initialised");
  });
}
