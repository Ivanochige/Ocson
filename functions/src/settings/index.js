"use strict";

const crypto = require("crypto");
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { runtimeOptions, DEFAULT_ROLES, PERMISSIONS, TIMEZONE, CURRENCY, DATE_FORMAT } = require("../config");
const { onAuthorisedCall, cleanString, getClientIp, isoNow } = require("../utilities/http");
const { writeAudit } = require("../audit");

const PUBLIC_ORG_FIELDS = [
  "displayName", "tagline", "logoUrl", "darkLogoUrl", "logoPath", "darkLogoPath",
  "primaryColor", "secondaryColor", "accentColor", "currency", "timezone", "dateFormat"
];

function pickPublic(data) {
  const out = {
    displayName: "OCSON", currency: CURRENCY, timezone: TIMEZONE, dateFormat: DATE_FORMAT,
    primaryColor: "#0f3d3e", secondaryColor: "#1f7a5c", accentColor: "#d4a24c"
  };
  PUBLIC_ORG_FIELDS.forEach(k => { if (data[k] !== undefined && data[k] !== null) out[k] = data[k]; });
  return out;
}

/** Safe public branding read for the login screen and dynamic branding manager. */
const getPublicOrganisationProfile = onCall(runtimeOptions, async () => {
  const db = getFirestore();
  const doc = await db.collection("organisation_profile").doc("public").get();
  return { profile: pickPublic(doc.exists ? doc.data() : {}), generatedAt: isoNow() };
});

/**
 * One-time, secret-gated Super Administrator claim for the first authenticated
 * account. There is NO public administrator registration route.
 *
 * Required: set OCSON_BOOTSTRAP_SECRET in Cloud Functions environment secrets
 * and create the first user in Firebase Authentication (Console or
 * scripts/bootstrap-admin.js).
 */
const bootstrapFirstAdmin = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const secret = process.env.OCSON_BOOTSTRAP_SECRET;
  if (!secret || secret.length < 16) {
    throw new HttpsError("failed-precondition", "Bootstrap secret is not configured on Cloud Functions.");
  }
  const db = getFirestore();
  const stateRef = db.collection("system_settings").doc("bootstrap");
  const state = await stateRef.get();
  if (state.exists && state.data().completed === true) {
    throw new HttpsError("permission-denied", "First administrator setup has already been completed.");
  }
  const provided = cleanString(data.bootstrapSecret || "", 256, "bootstrapSecret");
  const a = Buffer.from(provided);
  const b = Buffer.from(secret);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    await writeAudit({
      uid: context.uid, action: "bootstrap_rejected", module: "security",
      ip: getClientIp(request), severity: "warning"
    });
    throw new HttpsError("permission-denied", "Invalid bootstrap secret.");
  }

  const authUser = await getAuth().getUser(context.uid);
  const batch = db.batch();
  batch.set(db.collection("users").doc(context.uid), {
    uid: context.uid,
    email: authUser.email || context.email || "",
    role: "super_admin",
    active: true,
    customPermissions: false,
    permissions: [],
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
    createdBy: "bootstrap",
    lastLoginAt: FieldValue.serverTimestamp()
  }, { merge: true });

  Object.entries(DEFAULT_ROLES).forEach(([id, def]) => {
    batch.set(db.collection("roles").doc(id), {
      id, label: def.label, permissions: def.permissions, system: true,
      updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });
  });
  batch.set(db.collection("permissions").doc("catalog"), {
    items: PERMISSIONS, updatedAt: FieldValue.serverTimestamp()
  }, { merge: true });
  batch.set(db.collection("organisation_profile").doc("public"), {
    displayName: "OCSON", currency: CURRENCY, timezone: TIMEZONE, dateFormat: DATE_FORMAT,
    primaryColor: "#0f3d3e", secondaryColor: "#1f7a5c", accentColor: "#d4a24c",
    updatedAt: FieldValue.serverTimestamp()
  }, { merge: true });
  batch.set(db.collection("system_settings").doc("general"), {
    applicationName: "Ocson", currency: CURRENCY, timezone: TIMEZONE, dateFormat: DATE_FORMAT,
    setupCompletedAt: FieldValue.serverTimestamp()
  }, { merge: true });
  batch.set(stateRef, {
    completed: true, completedBy: context.uid, completedAt: FieldValue.serverTimestamp()
  }, { merge: true });
  await batch.commit();

  await getAuth().setCustomUserClaims(context.uid, { role: "super_admin", active: true });
  await writeAudit({
    uid: context.uid, action: "super_admin_bootstrap", module: "security",
    recordId: context.uid, ip: getClientIp(request), severity: "critical"
  });
  return { ok: true, role: "super_admin" };
}));

module.exports = { getPublicOrganisationProfile, bootstrapFirstAdmin, pickPublic, PUBLIC_ORG_FIELDS };
