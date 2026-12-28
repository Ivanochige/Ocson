"use strict";

const { onCall } = require("firebase-functions/v2/https");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { runtimeOptions, TIMEZONE } = require("../config");
const { onAuthorisedCall, cleanString, getClientIp, isoNow } = require("../utilities/http");
const { writeAudit } = require("../audit");
const { validateCustomerPayload, CUSTOMER_STATUSES } = require("../utilities/validation");
const { allocateNumber } = require("../utilities/numbering");
const { signedReadUrl } = require("../utilities/documents");
const { pickPublic } = require("../settings");
const { dateKey } = require("../reports/dashboard");

const db = getFirestore();
const DAY_FMT = new Intl.DateTimeFormat("en-CA", { timeZone: TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit" });

function publicCustomer(doc, photoUrl = "") {
  const v = doc.data();
  return {
    id: doc.id, customerId: doc.id,
    firstName: v.firstName || "", middleName: v.middleName || "", lastName: v.lastName || "",
    fullName: [v.firstName, v.middleName, v.lastName].filter(Boolean).join(" "),
    gender: v.gender || "", dateOfBirth: v.dateOfBirth || "", nationality: v.nationality || "",
    nin: v.nin || "", passportNumber: v.passportNumber || "",
    phone: v.phone || "", alternativePhone: v.alternativePhone || "", email: v.email || "",
    residentialAddress: v.residentialAddress || "", district: v.district || "",
    occupation: v.occupation || "", employerOrBusiness: v.employerOrBusiness || "",
    nextOfKin: v.nextOfKin || "", nextOfKinContact: v.nextOfKinContact || "",
    status: v.status || "active", assignedOfficerId: v.assignedOfficerId || "", branchId: v.branchId || "",
    registrationDate: dateKey(v.createdAt) || DAY_FMT.format(new Date()),
    profilePhotoUrl: photoUrl,
    createdAt: v.createdAt ? (v.createdAt.toDate ? v.createdAt.toDate().toISOString() : v.createdAt) : null,
    updatedAt: v.updatedAt ? (v.updatedAt.toDate ? v.updatedAt.toDate().toISOString() : v.updatedAt) : null
  };
}

async function photoUrlFor(customerData) {
  if (!customerData || !customerData.profilePhotoPath) return "";
  try { return await signedReadUrl(customerData.profilePhotoPath, 5); } catch (_) { return ""; }
}

const createCustomer = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const fields = validateCustomerPayload(data);
  const customerId = await db.runTransaction(async tx => {
    const id = await allocateNumber(tx, "customer", "CUS", 5);
    tx.set(db.collection("customers").doc(id), {
      ...fields,
      status: fields.status || "active",
      profilePhotoPath: "",
      createdBy: context.uid,
      updatedBy: context.uid,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    });
    return id;
  });
  await writeAudit({
    uid: context.uid, username: context.email, action: "customer_created",
    module: "customers", recordId: customerId, newValue: fields, ip: getClientIp(request)
  });
  return { customerId, ok: true };
}));

const updateCustomer = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const customerId = cleanString(data.customerId || "", 100, "customerId");
  if (!customerId) throw new Error("invalid-argument: customerId is required.");
  const ref = db.collection("customers").doc(customerId);
  const existing = await ref.get();
  if (!existing.exists) throw new Error("not-found: Customer not found.");
  const patch = validateCustomerPayload(data, { partial: true });
  if (!Object.keys(patch).length) throw new Error("invalid-argument: No valid fields to update.");
  const before = existing.data();
  const previous = Object.fromEntries(Object.keys(patch).map(k => [k, before[k] || ""]));
  await ref.update({ ...patch, updatedBy: context.uid, updatedAt: FieldValue.serverTimestamp() });
  await writeAudit({
    uid: context.uid, username: context.email, action: "customer_updated",
    module: "customers", recordId: customerId, previousValue: previous,
    newValue: patch, reason: cleanString(data.reason || "", 300, "reason"), ip: getClientIp(request)
  });
  return { ok: true, customerId };
}));

const changeCustomerStatus = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const customerId = cleanString(data.customerId || "", 100, "customerId");
  const status = cleanString(data.status || "", 40, "status");
  const reason = cleanString(data.reason || "", 400, "reason");
  if (!customerId || !CUSTOMER_STATUSES.includes(status)) {
    throw new Error("invalid-argument: Valid customerId and status are required.");
  }
  if (!reason) throw new Error("invalid-argument: A reason is required for status changes.");
  const ref = db.collection("customers").doc(customerId);
  const doc = await ref.get();
  if (!doc.exists) throw new Error("not-found: Customer not found.");
  const previousStatus = doc.data().status || "active";
  await ref.update({ status, updatedBy: context.uid, updatedAt: FieldValue.serverTimestamp() });
  await writeAudit({
    uid: context.uid, username: context.email, action: "customer_status_changed",
    module: "customers", recordId: customerId,
    previousValue: { status: previousStatus }, newValue: { status }, reason, ip: getClientIp(request)
  });
  return { ok: true, customerId, status };
}));

const searchCustomers = onCall(runtimeOptions, onAuthorisedCall(async (data, context) => {
  const pageSize = Math.min(25, Math.max(1, Number(data.pageSize) || 15));
  const term = cleanString(data.query || "", 120, "query").toLowerCase();
  const status = cleanString(data.status || "", 40, "status");
  const district = cleanString(data.district || "", 100, "district");
  const assignedOfficerId = cleanString(data.assignedOfficerId || "", 150, "assignedOfficerId");
  const cursor = cleanString(data.cursor || "", 150, "cursor");

  let query = db.collection("customers").orderBy("createdAt", "desc");
  if (status) query = query.where("status", "==", status);
  if (district) query = query.where("district", "==", district);
  if (assignedOfficerId) query = query.where("assignedOfficerId", "==", assignedOfficerId);
  if (cursor) {
    const cursorDoc = await db.collection("customers").doc(cursor).get();
    if (cursorDoc.exists) query = query.startAfter(cursorDoc);
  }
  const snap = await query.limit(pageSize + 1).get();
  const hasMore = snap.docs.length > pageSize;
  const docs = snap.docs.slice(0, pageSize);
  let rows = docs.map(d => ({ doc: d, customer: publicCustomer(d) }));

  if (term) {
    rows = rows.filter(({ customer: c }) =>
      c.fullName.toLowerCase().includes(term) || c.customerId.toLowerCase().includes(term) ||
      c.phone.includes(term) || c.nin.includes(term) || c.email.toLowerCase().includes(term)
    );
  }
  // Fetch short-lived photo URLs only for returned rows.
  const items = await Promise.all(rows.map(async ({ doc, customer }) => ({
    ...customer, profilePhotoUrl: await photoUrlFor(doc.data())
  })));
  return { items, hasMore, nextCursor: hasMore ? docs[docs.length - 1].id : null, generatedAt: isoNow() };
}));

const getCustomerProfile = onCall(runtimeOptions, onAuthorisedCall(async (data, context) => {
  const customerId = cleanString(data.customerId || "", 100, "customerId");
  if (!customerId) throw new Error("invalid-argument: customerId is required.");
  const doc = await db.collection("customers").doc(customerId).get();
  if (!doc.exists) throw new Error("not-found: Customer not found.");

  const [kyc, documents, savingsAccounts, savingsTx, loans, applications, repayments, guarantors, collateral, communications] = await Promise.all([
    db.collection("customer_kyc").where("customerId", "==", customerId).orderBy("uploadedAt", "desc").limit(100).get(),
    db.collection("documents").where("relatedId", "==", customerId).orderBy("uploadedAt", "desc").limit(100).get(),
    db.collection("savings_accounts").where("customerId", "==", customerId).limit(50).get(),
    db.collection("savings_transactions").where("customerId", "==", customerId).orderBy("postedAt", "desc").limit(100).get(),
    db.collection("loans").where("customerId", "==", customerId).limit(50).get(),
    db.collection("loan_applications").where("customerId", "==", customerId).limit(50).get(),
    db.collection("loan_repayments").where("customerId", "==", customerId).orderBy("postedAt", "desc").limit(100).get(),
    db.collection("guarantors").where("customerId", "==", customerId).limit(50).get(),
    db.collection("collateral").where("customerId", "==", customerId).limit(50).get(),
    db.collection("customer_communications").where("customerId", "==", customerId).orderBy("createdAt", "desc").limit(100).get()
  ]);

  let audit = [];
  if (context.permissions.includes("view_audit_logs") || context.role === "super_admin") {
    const auditSnap = await db.collection("audit_logs").where("recordId", "==", customerId).orderBy("createdAt", "desc").limit(100).get();
    audit = auditSnap.docs.map(d => {
      const v = d.data();
      return {
        id: d.id, action: v.action, module: v.module, uid: v.uid,
        reason: v.reason || "", createdAt: v.createdAtIso || isoNow()
      };
    });
  }

  const mapRows = snap => snap.docs.map(d => ({ id: d.id, ...d.data() }));
  return {
    customer: publicCustomer(doc, await photoUrlFor(doc.data())),
    kyc: mapRows(kyc),
    documents: mapRows(documents),
    savingsAccounts: mapRows(savingsAccounts),
    savingsTransactions: mapRows(savingsTx),
    loans: mapRows(loans),
    loanApplications: mapRows(applications),
    repayments: mapRows(repayments),
    guarantors: mapRows(guarantors),
    collateral: mapRows(collateral),
    communications: mapRows(communications),
    audit,
    generatedAt: isoNow()
  };
}));

/** Customer statement derived from posted transactions only. */
const getCustomerStatement = onCall(runtimeOptions, onAuthorisedCall(async (data, context) => {
  const customerId = cleanString(data.customerId || "", 100, "customerId");
  const from = /^\d{4}-\d{2}-\d{2}$/.test(data.from || "") ? data.from : "";
  const to = /^\d{4}-\d{2}-\d{2}$/.test(data.to || "") ? data.to : "";
  if (!customerId) throw new Error("invalid-argument: customerId is required.");

  const [customer, savSnap, repSnap, org] = await Promise.all([
    db.collection("customers").doc(customerId).get(),
    db.collection("savings_transactions").where("customerId", "==", customerId).where("status", "==", "posted").orderBy("postedAt", "desc").limit(500).get(),
    db.collection("loan_repayments").where("customerId", "==", customerId).where("status", "==", "posted").orderBy("postedAt", "desc").limit(500).get(),
    db.collection("organisation_profile").doc("public").get()
  ]);
  if (!customer.exists) throw new Error("not-found: Customer not found.");

  const rows = [
    ...savSnap.docs.map(d => {
      const v = d.data();
      const amount = Math.round(Number(v.amountUnits) || 0);
      const signed = v.type === "withdrawal" || v.type === "fee" ? -amount : amount;
      return {
        date: dateKey(v.postedAt || v.transactionDate), reference: v.reference || d.id,
        type: "Savings " + (v.type || ""), amount: signed, description: v.notes || "", status: "posted"
      };
    }),
    ...repSnap.docs.map(d => {
      const v = d.data();
      return {
        date: dateKey(v.postedAt || v.repaymentDate), reference: v.reference || d.id,
        type: "Loan repayment", amount: Math.round(Number(v.amountUnits) || 0),
        description: v.notes || "", status: "posted"
      };
    })
  ].filter(r => (!from || r.date >= from) && (!to || r.date <= to)).sort((a, b) => a.date.localeCompare(b.date));

  let running = 0;
  const statementRows = rows.map(r => ({ ...r, balance: running += r.amount }));
  return {
    customer: publicCustomer(customer, await photoUrlFor(customer.data())),
    branding: pickPublic(org.exists ? org.data() : {}),
    from, to, generatedAt: isoNow(),
    openingBalance: 0,
    closingBalance: running,
    rows: statementRows
  };
}));

module.exports = {
  createCustomer, updateCustomer, changeCustomerStatus,
  searchCustomers, getCustomerProfile, getCustomerStatement, publicCustomer, photoUrlFor
};
