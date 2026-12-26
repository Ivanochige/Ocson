#!/usr/bin/env node
/**
 * Ocson — secure first Super Administrator setup (run locally by the owner).
 *
 * Prerequisites:
 *   - Node.js 20+, `npm install` inside `functions/`
 *   - Service account key downloaded from Firebase Console, referenced via
 *     GOOGLE_APPLICATION_CREDENTIALS (NEVER commit the key file).
 *   - Set OCSON_ADMIN_EMAIL and OCSON_ADMIN_PASSWORD in your shell environment.
 *
 * Example (PowerShell):
 *   $env:GOOGLE_APPLICATION_CREDENTIALS="C:\secure\ocson-sa.json"
 *   $env:OCSON_ADMIN_EMAIL="owner@your-domain.org"
 *   $env:OCSON_ADMIN_PASSWORD="a-long-unique-password"
 *   node scripts/bootstrap-admin.js
 *
 * This script refuses to run if a Super Administrator bootstrap was already completed.
 */
"use strict";

const path = require("path");
const { initializeApp } = require(path.resolve(__dirname, "../functions/node_modules/firebase-admin/app"));
const { getAuth } = require(path.resolve(__dirname, "../functions/node_modules/firebase-admin/auth"));
const { getFirestore, FieldValue } = require(path.resolve(__dirname, "../functions/node_modules/firebase-admin/firestore"));
const { DEFAULT_ROLES, PERMISSIONS, CURRENCY, TIMEZONE, DATE_FORMAT } = require(path.resolve(__dirname, "../functions/src/config"));

async function main() {
  const email = (process.env.OCSON_ADMIN_EMAIL || "").trim();
  const password = process.env.OCSON_ADMIN_PASSWORD || "";
  if (!email || password.length < 12) {
    throw new Error("Set OCSON_ADMIN_EMAIL and a strong OCSON_ADMIN_PASSWORD (12+ characters).");
  }
  initializeApp();
  const auth = getAuth();
  const db = getFirestore();

  const stateRef = db.collection("system_settings").doc("bootstrap");
  const state = await stateRef.get();
  if (state.exists && state.data().completed === true) {
    throw new Error("First administrator setup is already completed. Use Users & Roles to create staff accounts.");
  }

  let user;
  try {
    user = await auth.getUserByEmail(email);
  } catch (err) {
    if (err.code !== "auth/user-not-found") throw err;
    user = await auth.createUser({ email, password, displayName: "Ocson Super Administrator" });
  }

  const batch = db.batch();
  batch.set(db.collection("users").doc(user.uid), {
    uid: user.uid, email, role: "super_admin", active: true,
    customPermissions: false, permissions: [],
    createdBy: "bootstrap-admin-script",
    createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp()
  }, { merge: true });
  Object.entries(DEFAULT_ROLES).forEach(([id, def]) => {
    batch.set(db.collection("roles").doc(id), {
      id, label: def.label, permissions: def.permissions, system: true,
      updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });
  });
  batch.set(db.collection("permissions").doc("catalog"), { items: PERMISSIONS }, { merge: true });
  batch.set(db.collection("organisation_profile").doc("public"), {
    displayName: "OCSON", currency: CURRENCY, timezone: TIMEZONE, dateFormat: DATE_FORMAT,
    primaryColor: "#0f3d3e", secondaryColor: "#1f7a5c", accentColor: "#d4a24c",
    updatedAt: FieldValue.serverTimestamp()
  }, { merge: true });
  batch.set(db.collection("system_settings").doc("general"), {
    applicationName: "Ocson", currency: CURRENCY, timezone: TIMEZONE, dateFormat: DATE_FORMAT,
    setupCompletedAt: FieldValue.serverTimestamp()
  }, { merge: true });
  batch.set(stateRef, { completed: true, completedBy: user.uid, completedAt: FieldValue.serverTimestamp() }, { merge: true });
  batch.set(db.collection("audit_logs").doc(), {
    uid: user.uid, username: email, action: "super_admin_bootstrap", module: "security",
    recordId: user.uid, createdAtIso: new Date().toISOString(), createdAt: FieldValue.serverTimestamp(),
    severity: "critical"
  });
  await batch.commit();
  await auth.setCustomUserClaims(user.uid, { role: "super_admin", active: true });
  console.log(`Ocson Super Administrator ready: ${email} (${user.uid})`);
}

main().catch(err => { console.error("Bootstrap failed:", err.message); process.exitCode = 1; });
