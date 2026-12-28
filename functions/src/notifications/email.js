"use strict";

/**
 * Ocson — transactional email queue and provider delivery.
 * Provider credentials are supplied externally as Cloud Functions secrets
 * (OCSON_EMAIL_API_KEY) and are never read from or written to Firestore.
 * Nothing is claimed as delivered unless the provider returns 2xx.
 */
const { onCall } = require("firebase-functions/v2/https");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { runtimeOptions, MAX_ITEMS } = require("../config");
const { onAuthorisedCall, cleanString, getClientIp, isoNow } = require("../utilities/http");
const { requiredString, optionalString, enumValue } = require("../utilities/validation");
const { writeAudit } = require("../audit");

const db = getFirestore();
const EMAIL_CATEGORIES = ["general", "receipt", "loan_reminder", "statement", "kyc_update", "approval"];

function providerConfig() {
  const apiKey = (process.env.OCSON_EMAIL_API_KEY || "").trim();
  const fromAddress = (process.env.OCSON_EMAIL_FROM || "").trim();
  const endpoint = (process.env.OCSON_EMAIL_ENDPOINT || "").trim();
  const provider = (process.env.OCSON_EMAIL_PROVIDER || "").trim() || "generic_http";
  const configured = Boolean(apiKey && fromAddress && endpoint && /^https:\/\//.test(endpoint));
  return { configured, provider, fromAddress, endpoint };
}

function publicEmail(doc) {
  const v = doc.data();
  return {
    emailId: doc.id, customerId: v.customerId || "", to: v.to || "",
    subject: v.subject || "", body: v.body || "", category: v.category || "general",
    status: v.status || "pending_provider", attempts: v.attempts || 0,
    lastError: v.lastError || "", provider: v.provider || "",
    queuedBy: v.queuedBy || "", queuedAt: v.queuedAt ? (v.queuedAt.toDate ? v.queuedAt.toDate().toISOString() : v.queuedAt) : null,
    sentAt: v.sentAt ? (v.sentAt.toDate ? v.sentAt.toDate().toISOString() : v.sentAt) : null
  };
}

const getEmailProviderStatus = onCall(runtimeOptions, onAuthorisedCall(async () => {
  const { configured, provider, fromAddress } = providerConfig();
  return { configured, provider, fromAddress, generatedAt: isoNow() };
}, { permission: "view_records" }));

const queueCustomerEmail = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const customerId = requiredString(data.customerId, "Customer ID", 150);
  const subject = requiredString(data.subject, "Subject", 200);
  const body = requiredString(data.body, "Message body", 5000);
  const category = enumValue(data.category, EMAIL_CATEGORIES, "Email category") || "general";
  const customerDoc = await db.collection("customers").doc(customerId).get();
  if (!customerDoc.exists) throw new Error("not-found: Customer not found.");
  const to = (customerDoc.data().email || "").trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
    throw new Error("failed-precondition: Customer does not have a valid email address.");
  }
  const cfg = providerConfig();
  const payload = {
    customerId, to, subject, body, category,
    status: cfg.configured ? "queued" : "pending_provider",
    attempts: 0, lastError: "", provider: cfg.provider,
    queuedBy: context.uid, queuedAt: FieldValue.serverTimestamp(), sentAt: null
  };
  const ref = await db.collection("email_notifications").add(payload);
  await writeAudit({
    uid: context.uid, username: context.email, action: "email_queued", module: "email",
    recordId: ref.id, newValue: { customerId, to, subject, category, status: payload.status },
    ip: getClientIp(request)
  });
  return { ok: true, emailId: ref.id, status: payload.status, providerConfigured: cfg.configured };
}, { permission: "create_records" }));

const getEmailQueue = onCall(runtimeOptions, onAuthorisedCall(async data => {
  const status = enumValue(data.status, ["queued", "pending_provider", "sent", "failed"], "Status");
  let q = db.collection("email_notifications");
  if (status) q = q.where("status", "==", status);
  const snap = await q.limit(Math.min(100, MAX_ITEMS)).get();
  return { items: snap.docs.map(publicEmail), ...providerConfig(), generatedAt: isoNow() };
}, { permission: "view_records" }));

const sendQueuedEmails = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const cfg = providerConfig();
  if (!cfg.configured) {
    throw new Error("failed-precondition: Transactional email provider is not configured. Set OCSON_EMAIL_API_KEY, OCSON_EMAIL_FROM and OCSON_EMAIL_ENDPOINT secrets.");
  }
  const limit = Math.min(25, Math.max(1, Math.round(Number(data.limit) || 10)));
  const snap = await db.collection("email_notifications").where("status", "==", "queued").limit(limit).get();
  let sent = 0, failed = 0;
  for (const doc of snap.docs) {
    const item = publicEmail(doc);
    try {
      const response = await fetch(cfg.endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${cfg.apiKey}` },
        body: JSON.stringify({
          from: cfg.fromAddress, to: item.to, subject: item.subject,
          text: item.body, metadata: { ocsonEmailId: doc.id, customerId: item.customerId }
        })
      });
      if (!response.ok) throw new Error(`Provider responded ${response.status}`);
      await doc.ref.update({ status: "sent", sentAt: FieldValue.serverTimestamp(), attempts: (item.attempts || 0) + 1, lastError: "" });
      sent++;
    } catch (err) {
      await doc.ref.update({ status: "failed", attempts: (item.attempts || 0) + 1, lastError: String(err.message || err).slice(0, 300) });
      failed++;
    }
  }
  await writeAudit({
    uid: context.uid, username: context.email, action: "email_delivery_run", module: "email",
    newValue: { attempted: snap.docs.length, sent, failed, provider: cfg.provider },
    ip: getClientIp(request)
  });
  return { ok: true, attempted: snap.docs.length, sent, failed, generatedAt: isoNow() };
}, { permission: "manage_users" }));

module.exports = { getEmailProviderStatus, queueCustomerEmail, getEmailQueue, sendQueuedEmails, providerConfig };
