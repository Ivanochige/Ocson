"use strict";

const { getFirestore, FieldValue } = require("firebase-admin/firestore");

/**
 * Append-only audit trail. Written exclusively by Cloud Functions using the
 * Admin SDK; Firestore rules deny all client writes to `audit_logs`.
 */
async function writeAudit({
  uid = "system",
  username = "",
  action,
  module,
  recordId = "",
  previousValue = null,
  newValue = null,
  reason = "",
  ip = "",
  severity = "info"
}) {
  const now = new Date();
  await getFirestore().collection("audit_logs").add({
    uid,
    username,
    action,
    module,
    recordId,
    previousValue,
    newValue,
    reason,
    ip,
    severity,
    createdAt: FieldValue.serverTimestamp(),
    createdAtIso: now.toISOString(),
    dateKey: now.toISOString().slice(0, 10)
  });
}

module.exports = { writeAudit };
