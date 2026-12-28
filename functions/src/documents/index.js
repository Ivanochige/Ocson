"use strict";

const { onCall } = require("firebase-functions/v2/https");
const { getFirestore, FieldValue, Timestamp } = require("firebase-admin/firestore");
const { runtimeOptions } = require("../config");
const { onAuthorisedCall, cleanString, getClientIp, isoNow } = require("../utilities/http");
const { hasPermission } = require("../permissions");
const { writeAudit } = require("../audit");
const {
  validateUploadTicket, KYC_CATEGORIES, dateOnly,
  MAX_FILE_BYTES, MAX_IMAGE_BYTES
} = require("../utilities/validation");
const { objectExists, signedReadUrl, deleteObject } = require("../utilities/documents");

const db = getFirestore();
const TICKET_TTL_MS = 10 * 60 * 1000;

const FOLDERS = {
  "customer-profiles": { related: "customers", permission: "create_records" },
  "customer-kyc": { related: "customers", permission: "create_records", confidential: true, requires: "access_confidential_documents" },
  "staff-profiles": { related: "users", permission: "edit_records", selfAllowed: true },
  "staff-documents": { related: "users", permission: "edit_records", confidential: true, requires: "access_confidential_documents", selfAllowed: true },
  "organisation-branding": { related: "organisation_profile", permission: "change_settings" },
  "expense-receipts": { related: "expenses", permission: "approve_transactions", confidential: true, requires: "access_confidential_documents" }
};

/** Step 1 of secure upload: server validates request and issues a short-lived Storage ticket. */
const createUploadTicket = onCall(runtimeOptions, onAuthorisedCall(async (data, context) => {
  const input = validateUploadTicket(data);
  const rule = FOLDERS[input.folder];
  if (!rule) throw new Error("invalid-argument: Upload folder is not enabled.");
  if (!hasPermission(context, rule.permission) && !(rule.selfAllowed && context.uid === input.relatedId)) {
    throw new Error("permission-denied: You cannot upload to this location.");
  }
  if (rule.requires && !hasPermission(context, rule.requires)) {
    throw new Error("permission-denied: Confidential document access is required.");
  }

  // Verify target record exists before issuing a ticket.
  const targetRef = input.folder === "organisation-branding"
    ? db.collection("organisation_profile").doc("public")
    : db.collection(rule.related).doc(input.relatedId);
  const target = await targetRef.get();
  if (!target.exists) throw new Error("not-found: Related record does not exist.");

  const ticketRef = db.collection("upload_tickets").doc();
  const path = `${input.folder}/${ticketRef.id}/${input.fileName}`;
  await ticketRef.set({
    ...input,
    storagePath: path,
    maxBytes: input.contentType === "application/pdf" ? MAX_FILE_BYTES : MAX_IMAGE_BYTES,
    allowedTypes: [input.contentType],
    uploadedBy: context.uid,
    status: "pending",
    expiresAt: Timestamp.fromMillis(Date.now() + TICKET_TTL_MS),
    createdAt: FieldValue.serverTimestamp()
  });
  return { ticketId: ticketRef.id, uploadPath: path, expiresInSeconds: TICKET_TTL_MS / 1000 };
}));

/** Step 2 of secure upload: verify stored object and record authoritative Firestore metadata. */
const completeUpload = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const ticketId = cleanString(data.ticketId || "", 150, "ticketId");
  if (!ticketId) throw new Error("invalid-argument: ticketId is required.");
  const ref = db.collection("upload_tickets").doc(ticketId);
  // Claim the ticket transactionally so concurrent completeUpload calls cannot
  // double-write document metadata. Storage checks happen after the claim.
  const ticket = await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new Error("not-found: Upload ticket not found.");
    const value = snap.data();
    if (value.uploadedBy !== context.uid || value.status !== "pending") {
      throw new Error("permission-denied: Upload ticket is not valid for this user.");
    }
    if (value.expiresAt && value.expiresAt.toMillis() < Date.now()) {
      tx.update(ref, { status: "expired", updatedAt: FieldValue.serverTimestamp() });
      throw new Error("failed-precondition: Upload ticket expired. Request a new ticket.");
    }
    tx.update(ref, { status: "processing", claimedBy: context.uid, claimedAt: FieldValue.serverTimestamp() });
    return value;
  });
  if (!(await objectExists(ticket.storagePath))) {
    await ref.update({ status: "pending", claimedBy: "", updatedAt: FieldValue.serverTimestamp() });
    throw new Error("failed-precondition: Upload did not complete; no file found in Storage.");
  }

  const now = FieldValue.serverTimestamp();
  const metaBase = {
    fileName: ticket.fileName,
    contentType: ticket.contentType,
    sizeBytes: ticket.size,
    storagePath: ticket.storagePath,
    uploadedBy: context.uid,
    uploadedAt: now,
    accessClassification: FOLDERS[ticket.folder].confidential ? "confidential" : "internal",
    status: "active"
  };
  let recordId = "";

  if (ticket.folder === "customer-profiles") {
    await db.collection("customers").doc(ticket.relatedId).update({
      profilePhotoPath: ticket.storagePath, profilePhotoUpdatedAt: now, updatedBy: context.uid, updatedAt: now
    });
    const docRef = await db.collection("documents").doc();
    recordId = docRef.id;
    await docRef.set({ ...metaBase, id: recordId, kind: "customer_profile_photo", relatedId: ticket.relatedId, relatedType: "customer" });
  } else if (ticket.folder === "customer-kyc") {
    const category = cleanString(data.documentCategory || "", 60, "documentCategory");
    if (!KYC_CATEGORIES.includes(category)) {
      throw new Error("invalid-argument: Select a valid KYC document category.");
    }
    const expiryDate = dateOnly(data.expiryDate || "", "Expiry date");
    const kycRef = await db.collection("customer_kyc").doc();
    recordId = kycRef.id;
    await kycRef.set({
      ...metaBase,
      documentId: recordId,
      customerId: ticket.relatedId,
      documentCategory: category,
      expiryDate,
      verificationStatus: "pending",
      verificationNotes: "",
      verifiedBy: "",
      verifiedAt: null
    });
    const docRef = await db.collection("documents").doc();
    await docRef.set({
      ...metaBase, id: docRef.id, kind: "customer_kyc", relatedId: ticket.relatedId,
      relatedType: "customer", kycDocumentId: recordId, documentCategory: category
    });
  } else if (ticket.folder === "staff-profiles") {
    if (context.uid !== ticket.relatedId && !hasPermission(context, "manage_users")) {
      throw new Error("permission-denied: Cannot change another staff profile photo.");
    }
    await db.collection("users").doc(ticket.relatedId).update({
      profilePhotoPath: ticket.storagePath, profilePhotoUpdatedAt: now, updatedAt: now
    });
    const docRef = await db.collection("documents").doc();
    recordId = docRef.id;
    await docRef.set({ ...metaBase, id: recordId, kind: "staff_profile_photo", relatedId: ticket.relatedId, relatedType: "staff" });
  } else if (ticket.folder === "staff-documents") {
    if (context.uid !== ticket.relatedId && !hasPermission(context, "manage_users")) {
      throw new Error("permission-denied: Cannot upload documents for another staff member.");
    }
    const category = cleanString(data.documentCategory || "other", 60, "documentCategory");
    const ref = await db.collection("staff_documents").doc();
    recordId = ref.id;
    await ref.set({ ...metaBase, documentId: recordId, staffUid: ticket.relatedId, documentCategory: category,
      verificationStatus: "pending", verificationNotes: "" });
    const docRef = await db.collection("documents").doc();
    await docRef.set({ ...metaBase, id: docRef.id, kind: "staff_document", relatedId: ticket.relatedId,
      relatedType: "staff", staffDocumentId: recordId, documentCategory: category });
  } else if (ticket.folder === "organisation-branding") {
    const update = { updatedAt: now, updatedBy: context.uid };
    if (/logo/i.test(ticket.purpose)) {
      update.logoPath = ticket.storagePath;
      update.logoUrl = ""; // Force dynamic resolution from Storage.
    } else if (/dark/i.test(ticket.purpose)) {
      update.darkLogoPath = ticket.storagePath;
      update.darkLogoUrl = "";
    } else {
      throw new Error("invalid-argument: Branding upload purpose must be 'logo' or 'darkLogo'.");
    }
    await db.collection("organisation_profile").doc("public").set(update, { merge: true });
    const docRef = await db.collection("documents").doc();
    recordId = docRef.id;
    await docRef.set({ ...metaBase, id: recordId, kind: "organisation_branding", relatedId: "public", relatedType: "organisation" });
  } else if (ticket.folder === "expense-receipts") {
    const docRef = await db.collection("documents").doc();
    recordId = docRef.id;
    await docRef.set({ ...metaBase, id: recordId, kind: "expense_receipt", relatedId: ticket.relatedId,
      relatedType: "expense", documentCategory: "receipt" });
  }

  await ref.update({ status: "completed", completedAt: now, recordId });
  await writeAudit({
    uid: context.uid, username: context.email, action: "document_uploaded",
    module: "documents", recordId, newValue: {
      folder: ticket.folder, fileName: ticket.fileName, sizeBytes: ticket.size,
      relatedId: ticket.relatedId, storagePath: ticket.storagePath
    }, ip: getClientIp(request)
  });
  return { ok: true, recordId, storagePath: ticket.storagePath, generatedAt: isoNow() };
}));

/** Permission-checked short-lived signed URL for confidential documents. */
const getDocumentDownloadUrl = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const documentId = cleanString(data.documentId || "", 150, "documentId");
  if (!documentId) throw new Error("invalid-argument: documentId is required.");
  const doc = await db.collection("documents").doc(documentId).get();
  if (!doc.exists || doc.data().status === "removed") throw new Error("not-found: Document not found.");
  const v = doc.data();
  const permitted = hasPermission(context, "access_confidential_documents") || v.uploadedBy === context.uid;
  if (!permitted) throw new Error("permission-denied: Access to this document is restricted.");
  const url = await signedReadUrl(v.storagePath, 5);
  await writeAudit({
    uid: context.uid, username: context.email, action: "document_accessed",
    module: "documents", recordId: documentId, ip: getClientIp(request)
  });
  return { url, expiresInSeconds: 300, fileName: v.fileName, contentType: v.contentType };
}));

/** List staff profile photo and ID/supporting documents (self or privileged reviewer). */
const getStaffDocuments = onCall(runtimeOptions, onAuthorisedCall(async (data, context) => {
  const staffUid = cleanString(data.staffUid || "", 150, "staffUid") || context.uid;
  if (staffUid !== context.uid && !hasPermission(context, "manage_users") && !hasPermission(context, "access_confidential_documents")) {
    throw new Error("permission-denied: You cannot view another staff member's documents.");
  }
  const [user, docs] = await Promise.all([
    db.collection("users").doc(staffUid).get(),
    db.collection("staff_documents").where("staffUid", "==", staffUid).orderBy("uploadedAt", "desc").limit(100).get()
  ]);
  let profilePhotoUrl = "";
  if (user.exists && user.data().profilePhotoPath) {
    try { profilePhotoUrl = await signedReadUrl(user.data().profilePhotoPath, 5); } catch (_) {}
  }
  return {
    staffUid,
    profilePhotoUrl,
    documents: docs.docs.map(d => {
      const v = d.data();
      return {
        id: v.documentId || d.id,
        documentId: v.documentId || d.id,
        documentCategory: v.documentCategory || "other",
        fileName: v.fileName || "",
        uploadedAt: v.uploadedAt ? (v.uploadedAt.toDate ? v.uploadedAt.toDate().toISOString() : v.uploadedAt) : null,
        verificationStatus: v.verificationStatus || "pending",
        verificationNotes: v.verificationNotes || "",
        kind: "staff_document"
      };
    }),
    generatedAt: isoNow()
  };
}));

/** Archive a document and remove its Storage object (audit trail retained). */
const removeDocument = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const documentId = cleanString(data.documentId || "", 150, "documentId");
  const reason = cleanString(data.reason || "", 400, "reason");
  if (!documentId || !reason) throw new Error("invalid-argument: documentId and reason are required.");
  const ref = db.collection("documents").doc(documentId);
  const doc = await ref.get();
  if (!doc.exists) throw new Error("not-found: Document not found.");
  const v = doc.data();
  const permitted = v.uploadedBy === context.uid || hasPermission(context, "archive_records") || hasPermission(context, "access_confidential_documents");
  if (!permitted) throw new Error("permission-denied: You cannot remove this document.");
  await ref.update({ status: "removed", removedBy: context.uid, removedAt: FieldValue.serverTimestamp(), removalReason: reason });
  if (v.kind === "customer_profile_photo") {
    await db.collection("customers").doc(v.relatedId).update({ profilePhotoPath: "" }).catch(() => {});
  } else if (v.kind === "staff_profile_photo") {
    await db.collection("users").doc(v.relatedId).update({ profilePhotoPath: "" }).catch(() => {});
  } else if (v.kind === "organisation_branding") {
    const orgRef = db.collection("organisation_profile").doc("public");
    const org = await orgRef.get();
    if (org.exists) {
      const o = org.data();
      const patch = {};
      if (o.logoPath === v.storagePath) patch.logoPath = "";
      if (o.darkLogoPath === v.storagePath) patch.darkLogoPath = "";
      if (Object.keys(patch).length) await orgRef.update(patch);
    }
  }
  await deleteObject(v.storagePath);
  if (v.kycDocumentId) {
    await db.collection("customer_kyc").doc(v.kycDocumentId).update({
      verificationStatus: "rejected", verificationNotes: "Document removed: " + reason,
      updatedAt: FieldValue.serverTimestamp()
    }).catch(() => {});
  }
  if (v.staffDocumentId) {
    await db.collection("staff_documents").doc(v.staffDocumentId).update({
      status: "removed", removalReason: reason, updatedAt: FieldValue.serverTimestamp()
    }).catch(() => {});
  }
  await writeAudit({
    uid: context.uid, username: context.email, action: "document_removed",
    module: "documents", recordId: documentId, previousValue: { status: v.status || "active", storagePath: v.storagePath },
    newValue: { status: "removed" }, reason, ip: getClientIp(request)
  });
  return { ok: true };
}));

module.exports = { createUploadTicket, completeUpload, getDocumentDownloadUrl, getStaffDocuments, removeDocument, FOLDERS };
