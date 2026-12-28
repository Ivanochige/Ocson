"use strict";

const { onCall } = require("firebase-functions/v2/https");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { runtimeOptions } = require("../config");
const { onAuthorisedCall, cleanString, getClientIp, isoNow } = require("../utilities/http");
const { writeAudit } = require("../audit");
const { KYC_STATUSES } = require("../utilities/validation");

const db = getFirestore();

const reviewKycDocument = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const documentId = cleanString(data.documentId || "", 150, "documentId");
  const status = cleanString(data.verificationStatus || "", 40, "verificationStatus");
  const notes = cleanString(data.notes || "", 500, "notes");
  if (!documentId || !KYC_STATUSES.includes(status)) {
    throw new Error("invalid-argument: Valid documentId and verificationStatus are required.");
  }
  const ref = db.collection("customer_kyc").doc(documentId);
  const doc = await ref.get();
  if (!doc.exists) throw new Error("not-found: KYC document not found.");
  const before = doc.data();
  await ref.update({
    verificationStatus: status,
    verificationNotes: notes,
    verifiedBy: context.uid,
    verifiedAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp()
  });
  await writeAudit({
    uid: context.uid, username: context.email, action: "kyc_status_changed",
    module: "kyc", recordId: documentId,
    previousValue: { verificationStatus: before.verificationStatus || "pending", notes: before.verificationNotes || "" },
    newValue: { verificationStatus: status, notes },
    reason: cleanString(data.reason || "", 300, "reason"), ip: getClientIp(request)
  });
  return { ok: true, documentId, verificationStatus: status };
}));

const getKycQueue = onCall(runtimeOptions, onAuthorisedCall(async (data, context) => {
  const status = cleanString(data.status || "pending", 40, "status");
  const limit = Math.min(100, Math.max(1, Number(data.limit) || 50));
  let query = db.collection("customer_kyc").orderBy("uploadedAt", "desc");
  if (status && status !== "all") {
    if (!KYC_STATUSES.includes(status)) throw new Error("invalid-argument: Invalid KYC status.");
    query = query.where("verificationStatus", "==", status);
  }
  const snap = await query.limit(limit).get();
  return { items: snap.docs.map(d => ({ id: d.id, ...d.data() })), generatedAt: isoNow() };
}));

const recordCustomerCommunication = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const customerId = cleanString(data.customerId || "", 100, "customerId");
  const channel = cleanString(data.channel || "", 40, "channel");
  const subject = cleanString(data.subject || "", 200, "subject");
  const message = cleanString(data.message || "", 3000, "message");
  const direction = cleanString(data.direction || "outbound", 20, "direction");
  if (!customerId || !subject || !message) throw new Error("invalid-argument: customerId, subject and message are required.");
  if (!["call", "sms", "email", "whatsapp", "in_person", "other"].includes(channel)) {
    throw new Error("invalid-argument: Invalid communication channel.");
  }
  const customer = await db.collection("customers").doc(customerId).get();
  if (!customer.exists) throw new Error("not-found: Customer not found.");
  const ref = await db.collection("customer_communications").doc();
  await ref.set({
    customerId, channel, subject, message, direction,
    recordedBy: context.uid, createdAt: FieldValue.serverTimestamp()
  });
  await writeAudit({
    uid: context.uid, username: context.email, action: "customer_communication_recorded",
    module: "customers", recordId: customerId, newValue: { communicationId: ref.id, channel, subject },
    ip: getClientIp(request)
  });
  return { ok: true, communicationId: ref.id };
}));

module.exports = { reviewKycDocument, getKycQueue, recordCustomerCommunication };
