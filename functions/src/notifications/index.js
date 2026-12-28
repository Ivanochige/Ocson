"use strict";

const { onCall } = require("firebase-functions/v2/https");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { runtimeOptions } = require("../config");
const { onAuthorisedCall, cleanString } = require("../utilities/http");

/** Role-scoped internal notification feed. */
const getNotifications = onCall(runtimeOptions, onAuthorisedCall(async (data, context) => {
  const limit = Math.min(100, Math.max(1, Number(data.limit) || 50));
  const db = getFirestore();
  const snap = await db.collection("notifications")
    .where("visibleTo", "array-contains", context.uid)
    .orderBy("createdAt", "desc")
    .limit(limit)
    .get();
  return {
    items: snap.docs.map(d => {
      const v = d.data();
      return {
        id: d.id, title: v.title || "", message: v.message || "",
        icon: v.icon || "bell", link: v.link || "",
        readAt: (v.readBy || []).includes(context.uid)
          ? (v.updatedAt ? (v.updatedAt.toDate ? v.updatedAt.toDate().toISOString() : v.updatedAt) : true)
          : null,
        createdAt: v.createdAt ? (v.createdAt.toDate ? v.createdAt.toDate().toISOString() : v.createdAt) : null
      };
    })
  };
}));

/** Mark a single notification as read for the current user only. */
const markNotificationRead = onCall(runtimeOptions, onAuthorisedCall(async (data, context) => {
  const id = cleanString(data.notificationId || "", 150, "notificationId");
  if (!id) throw new Error("invalid-argument: notificationId is required.");
  const ref = getFirestore().collection("notifications").doc(id);
  const doc = await ref.get();
  if (!doc.exists) throw new Error("not-found: Notification not found.");
  const v = doc.data();
  const allowed = (Array.isArray(v.visibleTo) && v.visibleTo.includes(context.uid)) ||
    (Array.isArray(v.visibleToRoles) && v.visibleToRoles.includes(context.role));
  if (!allowed) throw new Error("permission-denied: Notification is not visible to you.");
  const reads = Array.isArray(v.readBy) ? v.readBy : [];
  if (!reads.includes(context.uid)) {
    await ref.update({ readBy: [...reads, context.uid], updatedAt: FieldValue.serverTimestamp() });
  }
  return { ok: true };
}));

module.exports = { getNotifications, markNotificationRead };
