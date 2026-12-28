"use strict";

const { onCall } = require("firebase-functions/v2/https");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { runtimeOptions } = require("../config");
const { onAuthorisedCall, cleanString, getClientIp, isoNow } = require("../utilities/http");
const { publicContext } = require("../permissions");
const { writeAudit } = require("../audit");

/** Server-authoritative session, role and permission payload for the frontend. */
const getMySession = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const db = getFirestore();
  await db.collection("users").doc(context.uid).set({
    lastSessionAt: FieldValue.serverTimestamp(),
    lastKnownIp: getClientIp(request) || ""
  }, { merge: true });
  return { ...(await publicContext(context)), generatedAt: isoNow() };
}));

/** Best-effort login activity log (success or failure metadata). */
const recordLoginActivity = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const event = cleanString(data.event || "login_success", 40, "event");
  await writeAudit({
    uid: context.uid,
    username: context.email,
    action: event,
    module: "authentication",
    ip: getClientIp(request),
    severity: event === "login_success" ? "info" : "warning"
  });
  return { ok: true };
}));

module.exports = { getMySession, recordLoginActivity };
