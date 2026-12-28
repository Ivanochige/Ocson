"use strict";

const { onCall } = require("firebase-functions/v2/https");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { runtimeOptions } = require("../config");
const { onAuthorisedCall, cleanString, getClientIp, isoNow } = require("../utilities/http");
const { writeAudit } = require("../audit");
const {
  amountUnits, rateBps, enumValue, dateOnly, requiredString, optionalString
} = require("../utilities/validation");
const { reserveNumbers } = require("../utilities/numbering");
const { dateKey } = require("../reports/dashboard");
const { pickPublic } = require("../settings");
const { INTEREST_METHODS, REPAYMENT_FREQUENCIES, computeArrears } = require("../loans/calculations");
const { scheduleForTerms, scheduleTotals } = require("../loans/schedule");
const {
  allocateProportionally, allocateFee, deriveContributionBalances, deriveGroupLoanPosition
} = require("./allocations");

const db = getFirestore();
const GROUP_STATUSES = ["active", "inactive", "dissolved"];
const MEMBER_ROLES = ["member", "chairperson", "treasurer", "secretary"];
const MEETING_FREQUENCIES = ["weekly", "biweekly", "monthly"];
const PAYMENT_METHODS = ["cash", "bank_transfer", "mobile_money", "cheque", "other"];
const APPLICATION_STATUSES = ["submitted", "under_review", "assessed", "approved", "rejected", "disbursed"];
const RISK_RATINGS = ["low", "medium", "high"];
const MAX_MEMBERS = 500;
const MAX_POSTINGS = 500;
const MAX_ALLOCATIONS = 100;

function isoOf(value) {
  if (!value) return null;
  return value.toDate ? value.toDate().toISOString() : (value instanceof Date ? value.toISOString() : value);
}
function dateToday() { return dateKey(new Date()); }
function requiredId(data, field) { return cleanString(data[field] || "", 150, field); }

function publicGroup(doc) {
  const v = doc.data();
  return {
    groupId: doc.id, name: v.name || "", code: v.code || "", description: v.description || "",
    meetingFrequency: v.meetingFrequency || "weekly", district: v.district || "", branchId: v.branchId || "",
    chairpersonCustomerId: v.chairpersonCustomerId || "", treasurerCustomerId: v.treasurerCustomerId || "",
    secretaryCustomerId: v.secretaryCustomerId || "", registrationDate: v.registrationDate || "",
    minMembers: v.minMembers || 0, maxMembers: v.maxMembers || 0, status: v.status || "active",
    derivedMemberCount: v.derivedMemberCount || 0,
    derivedSavingsBalanceUnits: v.derivedSavingsBalanceUnits || 0,
    derivedOutstandingUnits: v.derivedOutstandingUnits || 0,
    derivedArrearsUnits: v.derivedArrearsUnits || 0,
    createdBy: v.createdBy || "", updatedBy: v.updatedBy || "",
    createdAt: isoOf(v.createdAt), updatedAt: isoOf(v.updatedAt)
  };
}

function publicMember(doc) {
  const v = doc.data();
  return {
    memberId: doc.id, groupId: v.groupId, customerId: v.customerId,
    role: v.role || "member", joinedDate: v.joinedDate || "", status: v.status || "active",
    removedReason: v.removedReason || "", removedAt: isoOf(v.removedAt),
    createdBy: v.createdBy || "", createdAt: isoOf(v.createdAt)
  };
}

function publicMeeting(doc) {
  const v = doc.data();
  return {
    meetingId: doc.id, groupId: v.groupId, meetingDate: v.meetingDate || "",
    attendance: v.attendance || [], minutes: v.minutes || "", resolutions: v.resolutions || "",
    savingsCollectedUnits: v.savingsCollectedUnits || 0, loansRepaidUnits: v.loansRepaidUnits || 0,
    recordedBy: v.recordedBy || "", createdAt: isoOf(v.createdAt)
  };
}

function publicContribution(doc) {
  const v = doc.data();
  return {
    contributionId: doc.id, reference: v.reference || "", groupId: v.groupId,
    customerId: v.customerId || "", type: v.type || "deposit", amountUnits: v.amountUnits || 0,
    deltaUnits: v.deltaUnits || 0,
    paymentMethod: v.paymentMethod || "", notes: v.notes || "",
    postedAt: isoOf(v.postedAt), postedDate: v.postedDate || "",
    reversalOf: v.reversalOf || "", reversalReason: v.reversalReason || "",
    idempotencyKey: v.idempotencyKey || "", status: v.status || "posted", createdBy: v.createdBy || ""
  };
}

function publicGroupApplication(doc) {
  const v = doc.data();
  return {
    applicationId: doc.id, groupId: v.groupId, productId: v.productId, branchId: v.branchId || "",
    requestedPrincipalUnits: v.requestedPrincipalUnits || 0, requestedTermMonths: v.requestedTermMonths || 0,
    requestedAllocations: v.requestedAllocations || [], purpose: v.purpose || "", notes: v.notes || "",
    status: v.status || "submitted", loanIds: v.loanIds || [],
    assessment: v.assessment || null, approval: v.approval || null,
    pricingPreview: v.pricingPreview || null,
    createdBy: v.createdBy || "", updatedBy: v.updatedBy || "",
    createdAt: isoOf(v.createdAt), updatedAt: isoOf(v.updatedAt)
  };
}

function publicAllocation(doc) {
  const v = doc.data();
  return {
    allocationId: doc.id, groupId: v.groupId, groupApplicationId: v.groupApplicationId || "",
    loanId: v.loanId || "", customerId: v.customerId,
    principalUnits: v.principalUnits || 0, processingFeeUnits: v.processingFeeUnits || 0,
    scheduledTotalUnits: v.scheduledTotalUnits || 0,
    derivedOutstandingUnits: v.derivedOutstandingUnits || 0,
    derivedArrearsUnits: v.derivedArrearsUnits || 0,
    status: v.status || "active", createdAt: isoOf(v.createdAt), createdBy: v.createdBy || ""
  };
}

function publicProduct(doc) {
  const v = doc.data();
  return {
    productId: doc.id, code: v.code || "", name: v.name || "",
    currency: "UGX", minPrincipalUnits: v.minPrincipalUnits || 0, maxPrincipalUnits: v.maxPrincipalUnits || 0,
    minTermMonths: v.minTermMonths || 1, maxTermMonths: v.maxTermMonths || 48,
    interestRateAnnualBps: v.interestRateAnnualBps || 0,
    interestMethod: v.interestMethod || "reducing_balance",
    repaymentFrequency: v.repaymentFrequency || "monthly",
    processingFeeBps: v.processingFeeBps || 0, processingFeeFlatUnits: v.processingFeeFlatUnits || 0,
    status: v.status || "active"
  };
}

function validateProductTerms(product, principalUnits, termMonths) {
  if (product.status !== "active") throw new Error("failed-precondition: Loan product is inactive.");
  if (principalUnits < product.minPrincipalUnits || principalUnits > product.maxPrincipalUnits) {
    throw new Error(`invalid-argument: Principal must be between ${product.minPrincipalUnits} and ${product.maxPrincipalUnits} UGX.`);
  }
  if (termMonths < product.minTermMonths || termMonths > product.maxTermMonths) {
    throw new Error(`invalid-argument: Term must be between ${product.minTermMonths} and ${product.maxTermMonths} months.`);
  }
}

function processingFeeFor(product, principalUnits) {
  return Math.round((product.processingFeeFlatUnits || 0) + principalUnits * (product.processingFeeBps || 0) / 10000);
}

function termMonthsField(value, field = "Term") {
  const raw = String(value == null ? "" : value).trim();
  if (!/^\d+$/.test(raw)) throw new Error(`invalid-argument: ${field} must be a whole number of months.`);
  const num = Number(raw);
  if (!Number.isSafeInteger(num) || num < 1 || num > 240) throw new Error(`invalid-argument: ${field} must be between 1 and 240 months.`);
  return num;
}

/** All Firestore reads needed for a group ledger/derived memo update, performed before writes. */
async function readGroupLedger(tx, groupId) {
  const [groupDoc, memberSnap, contributionSnap] = await Promise.all([
    tx.get(db.collection("groups").doc(groupId)),
    tx.get(db.collection("group_members").where("groupId", "==", groupId).limit(MAX_MEMBERS)),
    tx.get(db.collection("group_savings_transactions").where("groupId", "==", groupId).limit(MAX_POSTINGS))
  ]);
  if (!groupDoc.exists) throw new Error("not-found: Group not found.");
  const members = memberSnap.docs.map(publicMember);
  const contributions = contributionSnap.docs.map(publicContribution);
  const balances = deriveContributionBalances(contributions);
  return {
    groupDoc, group: publicGroup(groupDoc), members, contributions, balances,
    truncated: memberSnap.docs.length >= MAX_MEMBERS || contributionSnap.docs.length >= MAX_POSTINGS
  };
}

async function readLoanPositionRows(tx, loanIds) {
  const refs = loanIds.map(id => db.collection("loans").doc(id));
  const snaps = refs.length ? await Promise.all(refs.map(r => tx.get(r))) : [];
  return Object.fromEntries(snaps.filter(d => d.exists).map(d => [d.id, d.data()]));
}

/* -------------------------------------------------------------------------- */
/* Group lifecycle                                                             */
/* -------------------------------------------------------------------------- */

const createGroup = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const name = requiredString(data.name, "Group name", 200);
  const code = optionalString(data.code, "Group code", 40);
  const description = optionalString(data.description, "Description", 1000);
  const meetingFrequency = enumValue(data.meetingFrequency, MEETING_FREQUENCIES, "Meeting frequency") || "weekly";
  const district = optionalString(data.district, "District", 100);
  const branchId = optionalString(data.branchId, "Branch", 100);
  const registrationDate = dateOnly(data.registrationDate || "", "Registration date") || dateToday();
  const minMembers = data.minMembers !== undefined ? termMonthsField(data.minMembers, "Minimum members") : 0;
  const maxMembers = data.maxMembers !== undefined ? termMonthsField(data.maxMembers, "Maximum members") : 0;
  const chairpersonCustomerId = optionalString(data.chairpersonCustomerId, "Chairperson customer ID", 150);
  const treasurerCustomerId = optionalString(data.treasurerCustomerId, "Treasurer customer ID", 150);
  const secretaryCustomerId = optionalString(data.secretaryCustomerId, "Secretary customer ID", 150);
  if (maxMembers && minMembers > maxMembers) throw new Error("invalid-argument: Minimum members cannot exceed maximum members.");

  const groupId = await db.runTransaction(async tx => {
    const officerIds = [...new Set([chairpersonCustomerId, treasurerCustomerId, secretaryCustomerId].filter(Boolean))];
    const officerDocs = officerIds.length
      ? await Promise.all(officerIds.map(id => tx.get(db.collection("customers").doc(id))))
      : [];
    for (const doc of officerDocs) {
      if (!doc.exists || doc.data().status !== "active") {
        throw new Error("failed-precondition: Every group officer must be an active customer.");
      }
    }
    const [[newId]] = await reserveNumbers(tx, [{ seriesId: "groups", prefix: "GRP", width: 5 }]);
    const now = FieldValue.serverTimestamp();
    tx.set(db.collection("groups").doc(newId), {
      name, code, description, meetingFrequency, district, branchId, registrationDate,
      minMembers, maxMembers, chairpersonCustomerId, treasurerCustomerId, secretaryCustomerId,
      status: "active", derivedMemberCount: 0, derivedSavingsBalanceUnits: 0,
      derivedOutstandingUnits: 0, derivedArrearsUnits: 0,
      createdBy: context.uid, updatedBy: context.uid, createdAt: now, updatedAt: now
    });
    return newId;
  });

  await writeAudit({
    uid: context.uid, username: context.email, action: "group_created", module: "group_lending",
    recordId: groupId, newValue: { name, code, meetingFrequency, district },
    ip: getClientIp(request)
  });
  return { ok: true, groupId };
}, { permission: "create_records" }));

const updateGroup = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const groupId = requiredId(data, "groupId");
  if (!groupId) throw new Error("invalid-argument: groupId is required.");
  const patch = {};
  if (data.name !== undefined) patch.name = requiredString(data.name, "Group name", 200);
  if (data.code !== undefined) patch.code = optionalString(data.code, "Group code", 40);
  if (data.description !== undefined) patch.description = optionalString(data.description, "Description", 1000);
  if (data.meetingFrequency !== undefined) patch.meetingFrequency = enumValue(data.meetingFrequency, MEETING_FREQUENCIES, "Meeting frequency", true);
  if (data.district !== undefined) patch.district = optionalString(data.district, "District", 100);
  if (data.branchId !== undefined) patch.branchId = optionalString(data.branchId, "Branch", 100);
  if (data.minMembers !== undefined) patch.minMembers = termMonthsField(data.minMembers, "Minimum members");
  if (data.maxMembers !== undefined) patch.maxMembers = termMonthsField(data.maxMembers, "Maximum members");
  if (data.chairpersonCustomerId !== undefined) patch.chairpersonCustomerId = optionalString(data.chairpersonCustomerId, "Chairperson customer ID", 150);
  if (data.treasurerCustomerId !== undefined) patch.treasurerCustomerId = optionalString(data.treasurerCustomerId, "Treasurer customer ID", 150);
  if (data.secretaryCustomerId !== undefined) patch.secretaryCustomerId = optionalString(data.secretaryCustomerId, "Secretary customer ID", 150);
  if (data.status !== undefined) patch.status = enumValue(data.status, GROUP_STATUSES, "Group status", true);
  if (!Object.keys(patch).length) throw new Error("invalid-argument: No fields to update.");

  const previous = await db.runTransaction(async tx => {
    const groupDoc = await tx.get(db.collection("groups").doc(groupId));
    if (!groupDoc.exists) throw new Error("not-found: Group not found.");
    const before = publicGroup(groupDoc);
    if (before.status === "dissolved") throw new Error("failed-precondition: Dissolved groups cannot be edited.");
    if (patch.status && patch.status !== "active") {
      const [allocationSnap, contributionSnap] = await Promise.all([
        tx.get(db.collection("group_loan_allocations").where("groupId", "==", groupId).where("status", "==", "active").limit(MAX_ALLOCATIONS)),
        tx.get(db.collection("group_savings_transactions").where("groupId", "==", groupId).limit(1))
      ]);
      const loans = await readLoanPositionRows(tx, allocationSnap.docs.map(d => d.data().loanId).filter(Boolean));
      const outstanding = allocationSnap.docs.reduce((s, d) => s + (loans[d.data().loanId]?.derivedOutstandingUnits || 0), 0);
      const savings = deriveContributionBalances(contributionSnap.docs.map(publicContribution)).groupBalanceUnits;
      if (outstanding > 0 || savings > 0 || !allocationSnap.empty) {
        throw new Error("failed-precondition: Cannot deactivate or dissolve a group with active loans or savings balances.");
      }
    }
    tx.update(groupDoc.ref, { ...patch, updatedBy: context.uid, updatedAt: FieldValue.serverTimestamp() });
    return before;
  });

  await writeAudit({
    uid: context.uid, username: context.email, action: "group_updated", module: "group_lending",
    recordId: groupId, previousValue: previous, newValue: patch, ip: getClientIp(request)
  });
  return { ok: true, groupId };
}, { permission: "edit_records" }));

const searchGroups = onCall(runtimeOptions, onAuthorisedCall(async (data, context) => {
  const query = cleanString(data.query || "", 150, "query");
  const status = enumValue(data.status, GROUP_STATUSES, "Status");
  const district = cleanString(data.district || "", 100, "district");
  const pageSize = Math.min(50, Math.max(1, Math.round(Number(data.pageSize) || 20)));
  let q = db.collection("groups").orderBy("name");
  if (status) q = q.where("status", "==", status);
  if (district) q = q.where("district", "==", district);
  const startAfter = cleanString(data.startAfter || "", 150, "startAfter");
  if (startAfter) {
    const snap = await db.collection("groups").doc(startAfter).get();
    if (snap.exists) q = q.startAfter(snap);
  }
  const raw = await q.limit(pageSize + 1).get();
  let items = raw.docs.slice(0, pageSize).map(publicGroup);
  if (query) {
    const needle = query.toLowerCase();
    items = items.filter(g => [g.groupId, g.name, g.code, g.district].some(v => String(v).toLowerCase().includes(needle)));
  }
  return {
    items, hasMore: raw.docs.length > pageSize,
    nextCursor: raw.docs.length > pageSize ? raw.docs[pageSize - 1].id : "",
    generatedAt: isoNow()
  };
}, { permission: "view_records" }));

/* -------------------------------------------------------------------------- */
/* Membership                                                                  */
/* -------------------------------------------------------------------------- */

const addGroupMember = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const groupId = requiredId(data, "groupId");
  const customerId = requiredId(data, "customerId");
  const role = enumValue(data.role, MEMBER_ROLES, "Member role") || "member";
  const joinedDate = dateOnly(data.joinedDate || "", "Joined date") || dateToday();
  if (!groupId || !customerId) throw new Error("invalid-argument: groupId and customerId are required.");

  const result = await db.runTransaction(async tx => {
    const [groupDoc, customerDoc, memberDoc, memberSnap] = await Promise.all([
      tx.get(db.collection("groups").doc(groupId)),
      tx.get(db.collection("customers").doc(customerId)),
      tx.get(db.collection("group_members").doc(`${groupId}-${customerId}`)),
      tx.get(db.collection("group_members").where("groupId", "==", groupId).limit(MAX_MEMBERS))
    ]);
    if (!groupDoc.exists || groupDoc.data().status !== "active") {
      throw new Error("failed-precondition: Group must be active.");
    }
    if (!customerDoc.exists || customerDoc.data().status !== "active") {
      throw new Error("failed-precondition: Customer must be active.");
    }
    const activeCount = memberSnap.docs.filter(d => d.data().status === "active").length;
    const maxMembers = groupDoc.data().maxMembers || 0;
    if (memberDoc.exists && memberDoc.data().status === "active") {
      throw new Error("already-exists: Customer is already an active member of this group.");
    }
    if (!memberDoc.exists && maxMembers && activeCount >= maxMembers) {
      throw new Error("failed-precondition: Group has reached its maximum member count.");
    }
    const now = FieldValue.serverTimestamp();
    const ref = db.collection("group_members").doc(`${groupId}-${customerId}`);
    tx.set(ref, {
      groupId, customerId, role, joinedDate, status: "active", removedReason: "", removedAt: null,
      createdBy: context.uid, createdAt: now
    });
    tx.update(groupDoc.ref, { derivedMemberCount: activeCount + (memberDoc.exists ? 0 : 1), updatedBy: context.uid, updatedAt: now });
    return { memberId: ref.id, reactivated: Boolean(memberDoc.exists) };
  });

  await writeAudit({
    uid: context.uid, username: context.email, action: "group_member_added", module: "group_lending",
    recordId: result.memberId, newValue: { groupId, customerId, role, joinedDate }, ip: getClientIp(request)
  });
  return { ok: true, ...result };
}, { permission: "create_records" }));

const removeGroupMember = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const groupId = requiredId(data, "groupId");
  const customerId = requiredId(data, "customerId");
  const reason = requiredString(data.reason, "Removal reason", 500);
  if (!groupId || !customerId) throw new Error("invalid-argument: groupId and customerId are required.");

  await db.runTransaction(async tx => {
    const [memberDoc, allocationSnap, memberSnap] = await Promise.all([
      tx.get(db.collection("group_members").doc(`${groupId}-${customerId}`)),
      tx.get(db.collection("group_loan_allocations").where("groupId", "==", groupId).where("customerId", "==", customerId).limit(MAX_ALLOCATIONS)),
      tx.get(db.collection("group_members").where("groupId", "==", groupId).limit(MAX_MEMBERS))
    ]);
    if (!memberDoc.exists || memberDoc.data().status !== "active") {
      throw new Error("not-found: Active group membership not found.");
    }
    const loanIds = allocationSnap.docs.map(d => d.data().loanId).filter(Boolean);
    const loans = await readLoanPositionRows(tx, loanIds);
    if (allocationSnap.docs.some(d => (loans[d.data().loanId]?.derivedOutstandingUnits || 0) > 0)) {
      throw new Error("failed-precondition: Member has an outstanding group loan and cannot be removed.");
    }
    const now = FieldValue.serverTimestamp();
    tx.update(memberDoc.ref, { status: "inactive", removedReason: reason, removedAt: now });
    tx.update(db.collection("groups").doc(groupId), {
      derivedMemberCount: memberSnap.docs.filter(d => d.data().status === "active").length - 1,
      updatedBy: context.uid, updatedAt: now
    });
  });

  await writeAudit({
    uid: context.uid, username: context.email, action: "group_member_removed", module: "group_lending",
    recordId: `${groupId}-${customerId}`, newValue: { reason }, ip: getClientIp(request), severity: "warning"
  });
  return { ok: true, groupId, customerId };
}, { permission: "edit_records" }));

/* -------------------------------------------------------------------------- */
/* Meetings                                                                    */
/* -------------------------------------------------------------------------- */

const recordGroupMeeting = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const groupId = requiredId(data, "groupId");
  const meetingDate = dateOnly(data.meetingDate || "", "Meeting date", true);
  const minutes = requiredString(data.minutes, "Minutes", 2000);
  const resolutions = optionalString(data.resolutions, "Resolutions", 2000);
  const savingsCollectedUnits = data.savingsCollectedUnits !== undefined
    ? amountUnits(data.savingsCollectedUnits, "Savings collected", { allowZero: true }) : 0;
  const loansRepaidUnits = data.loansRepaidUnits !== undefined
    ? amountUnits(data.loansRepaidUnits, "Loans repaid", { allowZero: true }) : 0;
  const attendance = [...new Set(Array.isArray(data.attendance) ? data.attendance.map(v => cleanString(v, 150, "attendance")) : [])];
  if (!groupId) throw new Error("invalid-argument: groupId is required.");

  const meetingId = await db.runTransaction(async tx => {
    const [groupDoc, memberSnap] = await Promise.all([
      tx.get(db.collection("groups").doc(groupId)),
      tx.get(db.collection("group_members").where("groupId", "==", groupId).where("status", "==", "active").limit(MAX_MEMBERS))
    ]);
    if (!groupDoc.exists || groupDoc.data().status !== "active") throw new Error("failed-precondition: Group must be active.");
    const memberIds = new Set(memberSnap.docs.map(d => d.data().customerId));
    for (const id of attendance) {
      if (!memberIds.has(id)) throw new Error(`invalid-argument: ${id} is not an active member of this group.`);
    }
    const [[id]] = await reserveNumbers(tx, [{ seriesId: "group_meeting", prefix: "GM", width: 6 }]);
    tx.set(db.collection("group_meetings").doc(id), {
      groupId, meetingDate, attendance, minutes, resolutions,
      savingsCollectedUnits, loansRepaidUnits,
      recordedBy: context.uid, createdAt: FieldValue.serverTimestamp()
    });
    return id;
  });

  await writeAudit({
    uid: context.uid, username: context.email, action: "group_meeting_recorded", module: "group_lending",
    recordId: meetingId, newValue: { groupId, meetingDate, attendanceCount: attendance.length },
    ip: getClientIp(request)
  });
  return { ok: true, meetingId };
}, { permission: "create_records" }));

/* -------------------------------------------------------------------------- */
/* Group savings contributions (immutable postings + reversals)                */
/* -------------------------------------------------------------------------- */

async function postContributionInTx(tx, {
  groupId, customerId, type, amount, paymentMethod, notes, idempotencyKey,
  reversalOf = "", reversalReason = "", reversalDirection = -1, context
}) {
  const [ledger, idempSnap] = await Promise.all([
    readGroupLedger(tx, groupId),
    idempotencyKey
      ? tx.get(db.collection("group_savings_transactions").where("idempotencyKey", "==", idempotencyKey).limit(1))
      : Promise.resolve({ empty: true, docs: [] })
  ]);
  if (!idempSnap.empty) return { duplicate: true, contribution: publicContribution(idempSnap.docs[0]) };
  if (ledger.group.status !== "active") throw new Error("failed-precondition: Group must be active.");
  const sign = type === "reversal" ? reversalDirection : (type === "withdrawal" ? -1 : 1);
  const applied = sign * amount;
  if (customerId) {
    if (type !== "reversal" && !ledger.members.some(m => m.customerId === customerId && m.status === "active")) {
      throw new Error("failed-precondition: Customer is not an active group member.");
    }
    if (ledger.balances.memberBalances[customerId] + applied < 0) {
      throw new Error("failed-precondition: Member contribution balance is insufficient.");
    }
  }
  if (ledger.balances.groupBalanceUnits + applied < 0) {
    throw new Error("failed-precondition: Group savings balance is insufficient.");
  }
  const [[reference]] = await reserveNumbers(tx, [{ seriesId: "group_savings", prefix: "GST", width: 6 }]);
  const now = FieldValue.serverTimestamp();
  const ref = db.collection("group_savings_transactions").doc();
  const payload = {
    reference, groupId, customerId, type, amountUnits: amount, deltaUnits: applied,
    paymentMethod, notes, postedAt: now, postedDate: dateToday(),
    reversalOf, reversalReason, idempotencyKey, status: "posted", createdBy: context.uid
  };
  tx.set(ref, payload);
  tx.update(db.collection("groups").doc(groupId), {
    derivedSavingsBalanceUnits: ledger.balances.groupBalanceUnits + applied,
    updatedBy: context.uid, updatedAt: now
  });
  return {
    duplicate: false,
    contribution: { contributionId: ref.id, ...payload, postedAt: isoNow() },
    groupBalanceUnits: ledger.balances.groupBalanceUnits + applied
  };
}

function postContribution(args) {
  return db.runTransaction(tx => postContributionInTx(tx, args));
}

const recordGroupSavingsDeposit = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const groupId = requiredId(data, "groupId");
  const customerId = optionalString(data.customerId, "Member customer ID", 150);
  const amountUnitsValue = amountUnits(data.amountUnits, "Contribution amount");
  const paymentMethod = enumValue(data.paymentMethod, PAYMENT_METHODS, "Payment method") || "cash";
  const notes = optionalString(data.notes, "Notes", 500);
  const idempotencyKey = optionalString(data.idempotencyKey, "Idempotency key", 120);
  if (!groupId) throw new Error("invalid-argument: groupId is required.");
  const res = await postContribution({
    groupId, customerId, type: "deposit", amount: amountUnitsValue,
    paymentMethod, notes, idempotencyKey, context
  });
  if (!res.duplicate) {
    await writeAudit({
      uid: context.uid, username: context.email, action: "group_savings_deposit", module: "group_lending",
      recordId: res.contribution.contributionId, newValue: res.contribution,
      ip: getClientIp(request)
    });
  }
  return { ok: true, ...res };
}, { permission: "receive_repayments" }));

const recordGroupSavingsWithdrawal = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const groupId = requiredId(data, "groupId");
  const customerId = optionalString(data.customerId, "Member customer ID", 150);
  const amountUnitsValue = amountUnits(data.amountUnits, "Withdrawal amount");
  const paymentMethod = enumValue(data.paymentMethod, PAYMENT_METHODS, "Payment method") || "cash";
  const notes = requiredString(data.notes, "Withdrawal reason", 500);
  const idempotencyKey = optionalString(data.idempotencyKey, "Idempotency key", 120);
  if (!groupId) throw new Error("invalid-argument: groupId is required.");
  const res = await postContribution({
    groupId, customerId, type: "withdrawal", amount: amountUnitsValue,
    paymentMethod, notes, idempotencyKey, context
  });
  if (!res.duplicate) {
    await writeAudit({
      uid: context.uid, username: context.email, action: "group_savings_withdrawal", module: "group_lending",
      recordId: res.contribution.contributionId, newValue: res.contribution,
      ip: getClientIp(request), severity: "warning"
    });
  }
  return { ok: true, ...res };
}, { permission: "process_savings_withdrawals" }));

const reverseGroupSavingsContribution = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const contributionId = requiredId(data, "contributionId");
  const reason = requiredString(data.reason, "Reversal reason", 500);
  if (!contributionId) throw new Error("invalid-argument: contributionId is required.");
  const originalDoc = await db.collection("group_savings_transactions").doc(contributionId).get();
  if (!originalDoc.exists) throw new Error("not-found: Contribution entry not found.");
  const orig = publicContribution(originalDoc);
  if (orig.status !== "posted" || orig.type === "reversal") {
    throw new Error("failed-precondition: Only a posted deposit or withdrawal can be reversed.");
  }
  const reversal = await db.runTransaction(async tx => {
    const prior = await tx.get(db.collection("group_savings_transactions")
      .where("reversalOf", "==", contributionId).where("status", "==", "posted").limit(1));
    if (!prior.empty) return { duplicate: true, contribution: publicContribution(prior.docs[0]) };
    return postContributionInTx(tx, {
      groupId: orig.groupId, customerId: orig.customerId, type: "reversal",
      amount: orig.amountUnits, paymentMethod: orig.paymentMethod,
      notes: `Reversal of ${orig.reference}`, idempotencyKey: "",
      reversalOf: contributionId, reversalReason: reason,
      reversalDirection: orig.type === "deposit" ? -1 : 1, context
    });
  });
  if (!reversal.duplicate) {
    await writeAudit({
      uid: context.uid, username: context.email, action: "group_savings_reversed", module: "group_lending",
      recordId: contributionId, previousValue: orig,
      newValue: { reversalId: reversal.contribution.contributionId, reason },
      ip: getClientIp(request), severity: "warning"
    });
  }
  return { ok: true, ...reversal };
}, { permission: "reverse_transactions" }));

/* -------------------------------------------------------------------------- */
/* Group loan applications & approval workflow                                 */
/* -------------------------------------------------------------------------- */

async function validateAllocationPlan(plan, activeMembers, field = "Allocation plan") {
  if (!Array.isArray(plan) || !plan.length) throw new Error(`invalid-argument: ${field} is required.`);
  const memberIds = new Set(activeMembers.map(m => m.customerId));
  const seen = new Set();
  const rows = plan.map(item => {
    const customerId = cleanString(item.customerId || "", 150, "customerId");
    if (!memberIds.has(customerId)) throw new Error(`invalid-argument: ${customerId} is not an active group member.`);
    if (seen.has(customerId)) throw new Error(`invalid-argument: Duplicate allocation for ${customerId}.`);
    seen.add(customerId);
    return {
      customerId,
      principalUnits: amountUnits(item.principalUnits, "Member principal"),
      weight: item.weight !== undefined ? amountUnits(item.weight, "Member weight", { allowZero: true }) : undefined
    };
  });
  return rows;
}

const createGroupLoanApplication = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const groupId = requiredId(data, "groupId");
  const productId = requiredId(data, "productId");
  const requestedPrincipalUnits = amountUnits(data.requestedPrincipalUnits, "Requested principal");
  const requestedTermMonths = termMonthsField(data.termMonths, "Term");
  const purpose = requiredString(data.purpose, "Loan purpose", 500);
  const notes = optionalString(data.notes, "Notes", 1000);
  if (!groupId || !productId) throw new Error("invalid-argument: groupId and productId are required.");

  const applicationId = await db.runTransaction(async tx => {
    const [groupDoc, productDoc, memberSnap] = await Promise.all([
      tx.get(db.collection("groups").doc(groupId)),
      tx.get(db.collection("loan_products").doc(productId)),
      tx.get(db.collection("group_members").where("groupId", "==", groupId).where("status", "==", "active").limit(MAX_MEMBERS))
    ]);
    if (!groupDoc.exists || groupDoc.data().status !== "active") throw new Error("failed-precondition: Group must be active.");
    if (!productDoc.exists) throw new Error("not-found: Loan product not found.");
    const product = publicProduct(productDoc);
    validateProductTerms(product, requestedPrincipalUnits, requestedTermMonths);
    const activeMembers = memberSnap.docs.map(publicMember);
    if (activeMembers.length < 2) throw new Error("failed-precondition: A group loan requires at least two active members.");

    let requestedAllocations;
    if (Array.isArray(data.requestedAllocations) && data.requestedAllocations.length) {
      requestedAllocations = await validateAllocationPlan(data.requestedAllocations, activeMembers);
      const sum = requestedAllocations.reduce((s, a) => s + a.principalUnits, 0);
      if (sum !== requestedPrincipalUnits) {
        throw new Error(`invalid-argument: Member principal allocations sum to ${sum} UGX, expected ${requestedPrincipalUnits} UGX.`);
      }
    } else {
      requestedAllocations = allocateProportionally(requestedPrincipalUnits,
        activeMembers.map(m => ({ customerId: m.customerId, weight: 1 })));
    }
    const fee = processingFeeFor(product, requestedPrincipalUnits);
    const rows = scheduleForTerms({
      principalUnits: requestedPrincipalUnits, annualRateBps: product.interestRateAnnualBps,
      termMonths: requestedTermMonths, interestMethod: product.interestMethod,
      repaymentFrequency: product.repaymentFrequency, startDate: dateToday(), processingFeeUnits: fee
    });
    const totals = scheduleTotals(rows);
    const [[id]] = await reserveNumbers(tx, [{ seriesId: "group_loan_app", prefix: "GAPP", width: 5 }]);
    tx.set(db.collection("group_loan_applications").doc(id), {
      groupId, productId, branchId: groupDoc.data().branchId || "",
      requestedPrincipalUnits, requestedTermMonths, requestedAllocations,
      purpose, notes, status: "submitted", loanIds: [],
      pricingPreview: { ...totals, processingFeeUnits: fee, instalmentCount: rows.length },
      createdBy: context.uid, updatedBy: context.uid,
      createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp()
    });
    return id;
  });

  await writeAudit({
    uid: context.uid, username: context.email, action: "group_loan_application_created", module: "group_lending",
    recordId: applicationId, newValue: { groupId, productId, requestedPrincipalUnits, requestedTermMonths },
    ip: getClientIp(request)
  });
  return { ok: true, applicationId, preview: { requestedPrincipalUnits, requestedTermMonths } };
}, { permission: "create_records" }));

const assessGroupLoanApplication = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const applicationId = requiredId(data, "applicationId");
  const riskRating = enumValue(data.riskRating, RISK_RATINGS, "Risk rating", true);
  const assessmentNotes = requiredString(data.assessmentNotes, "Assessment notes", 1000);
  const recommendedPrincipalUnits = data.recommendedPrincipalUnits !== undefined
    ? amountUnits(data.recommendedPrincipalUnits, "Recommended principal") : undefined;
  const recommendedTermMonths = data.recommendedTermMonths !== undefined
    ? termMonthsField(data.recommendedTermMonths, "Recommended term") : undefined;
  if (!applicationId) throw new Error("invalid-argument: applicationId is required.");

  const before = await db.runTransaction(async tx => {
    const appDoc = await tx.get(db.collection("group_loan_applications").doc(applicationId));
    if (!appDoc.exists) throw new Error("not-found: Group loan application not found.");
    const app = publicGroupApplication(appDoc);
    if (!["submitted", "under_review"].includes(app.status)) {
      throw new Error("failed-precondition: Only submitted or under-review applications can be assessed.");
    }
    tx.update(appDoc.ref, {
      status: "assessed",
      assessment: { riskRating, assessmentNotes, recommendedPrincipalUnits, recommendedTermMonths, assessedBy: context.uid, assessedAt: isoNow() },
      updatedBy: context.uid, updatedAt: FieldValue.serverTimestamp()
    });
    return app;
  });
  await writeAudit({
    uid: context.uid, username: context.email, action: "group_loan_application_assessed", module: "group_lending",
    recordId: applicationId, previousValue: { status: before.status },
    newValue: { status: "assessed", riskRating }, ip: getClientIp(request)
  });
  return { ok: true, applicationId, status: "assessed" };
}, { permission: "approve_transactions" }));

const approveGroupLoanApplication = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const applicationId = requiredId(data, "applicationId");
  const approvedPrincipalUnits = amountUnits(data.approvedPrincipalUnits, "Approved principal");
  const approvedTermMonths = termMonthsField(data.approvedTermMonths, "Approved term");
  const approvalNotes = optionalString(data.approvalNotes, "Approval notes", 1000);
  const interestRateAnnualBps = data.interestRateAnnualBps !== undefined
    ? rateBps(data.interestRateAnnualBps, "Annual interest rate", { max: 10000, allowZero: true }) : undefined;
  if (!applicationId) throw new Error("invalid-argument: applicationId is required.");

  const approval = await db.runTransaction(async tx => {
    const appDoc = await tx.get(db.collection("group_loan_applications").doc(applicationId));
    if (!appDoc.exists) throw new Error("not-found: Group loan application not found.");
    const app = publicGroupApplication(appDoc);
    if (app.status !== "assessed") throw new Error("failed-precondition: Application must be assessed before approval.");
    const [productDoc, groupDoc, memberSnap] = await Promise.all([
      tx.get(db.collection("loan_products").doc(app.productId)),
      tx.get(db.collection("groups").doc(app.groupId)),
      tx.get(db.collection("group_members").where("groupId", "==", app.groupId).where("status", "==", "active").limit(MAX_MEMBERS))
    ]);
    if (!productDoc.exists || !groupDoc.exists || groupDoc.data().status !== "active") {
      throw new Error("failed-precondition: Product or group is unavailable.");
    }
    const product = publicProduct(productDoc);
    validateProductTerms(product, approvedPrincipalUnits, approvedTermMonths);
    const activeMembers = memberSnap.docs.map(publicMember);
    const rate = interestRateAnnualBps !== undefined ? interestRateAnnualBps : product.interestRateAnnualBps;

    let allocations;
    if (Array.isArray(data.allocations) && data.allocations.length) {
      allocations = (await validateAllocationPlan(data.allocations, activeMembers, "Approved allocations"))
        .map(a => ({ customerId: a.customerId, principalUnits: a.principalUnits }));
      const sum = allocations.reduce((s, a) => s + a.principalUnits, 0);
      if (sum !== approvedPrincipalUnits) {
        throw new Error(`invalid-argument: Approved allocations sum to ${sum} UGX, expected ${approvedPrincipalUnits} UGX.`);
      }
    } else {
      const weights = app.requestedAllocations.length
        ? app.requestedAllocations.map(a => ({ customerId: a.customerId, weight: a.principalUnits }))
        : activeMembers.map(m => ({ customerId: m.customerId, weight: 1 }));
      allocations = allocateProportionally(approvedPrincipalUnits, weights)
        .map(a => ({ customerId: a.customerId, principalUnits: a.units }));
    }
    const fee = processingFeeFor(product, approvedPrincipalUnits);
    const feeSplits = allocateFee(fee, allocations);
    const rows = scheduleForTerms({
      principalUnits: approvedPrincipalUnits, annualRateBps: rate,
      termMonths: approvedTermMonths, interestMethod: product.interestMethod,
      repaymentFrequency: product.repaymentFrequency, startDate: dateToday(), processingFeeUnits: fee
    });
    const totals = scheduleTotals(rows);
    const payload = {
      approvedPrincipalUnits, approvedTermMonths, interestRateAnnualBps: rate,
      interestMethod: product.interestMethod, repaymentFrequency: product.repaymentFrequency,
      processingFeeUnits: fee, ...totals, instalmentCount: rows.length,
      allocations: allocations.map((a, i) => ({ ...a, processingFeeUnits: feeSplits[i].units })),
      approvalNotes, approvedBy: context.uid, approvedAt: isoNow()
    };
    tx.update(appDoc.ref, { status: "approved", approval: payload, updatedBy: context.uid, updatedAt: FieldValue.serverTimestamp() });
    return payload;
  });

  await writeAudit({
    uid: context.uid, username: context.email, action: "group_loan_application_approved", module: "group_lending",
    recordId: applicationId, newValue: approval, ip: getClientIp(request)
  });
  return { ok: true, applicationId, approval };
}, { permission: "approve_transactions" }));

const rejectGroupLoanApplication = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const applicationId = requiredId(data, "applicationId");
  const reason = requiredString(data.reason, "Rejection reason", 500);
  if (!applicationId) throw new Error("invalid-argument: applicationId is required.");
  const appDoc = await db.collection("group_loan_applications").doc(applicationId).get();
  if (!appDoc.exists) throw new Error("not-found: Group loan application not found.");
  if (!["submitted", "under_review", "assessed", "approved"].includes(appDoc.data().status)) {
    throw new Error("failed-precondition: Application cannot be rejected in its current status.");
  }
  await db.collection("group_loan_applications").doc(applicationId).update({
    status: "rejected", rejectionReason: reason, updatedBy: context.uid, updatedAt: FieldValue.serverTimestamp()
  });
  await writeAudit({
    uid: context.uid, username: context.email, action: "group_loan_application_rejected", module: "group_lending",
    recordId: applicationId, newValue: { reason }, ip: getClientIp(request), severity: "warning"
  });
  return { ok: true, applicationId };
}, { permission: "approve_transactions" }));

const searchGroupLoanApplications = onCall(runtimeOptions, onAuthorisedCall(async (data, context) => {
  const status = enumValue(data.status, APPLICATION_STATUSES, "Status");
  const groupId = cleanString(data.groupId || "", 150, "groupId");
  const pageSize = Math.min(50, Math.max(1, Math.round(Number(data.pageSize) || 20)));
  let q = db.collection("group_loan_applications").orderBy("createdAt", "desc");
  if (status) q = q.where("status", "==", status);
  if (groupId) q = q.where("groupId", "==", groupId);
  const cursor = cleanString(data.cursor || "", 150, "cursor");
  if (cursor) {
    const snap = await db.collection("group_loan_applications").doc(cursor).get();
    if (snap.exists) q = q.startAfter(snap);
  }
  const raw = await q.limit(pageSize + 1).get();
  const docs = raw.docs.slice(0, pageSize);
  const groupIds = [...new Set(docs.map(d => d.data().groupId).filter(Boolean))];
  const groups = groupIds.length
    ? Object.fromEntries((await Promise.all(groupIds.map(id => db.collection("groups").doc(id).get())))
      .filter(d => d.exists).map(d => [d.id, d.data().name]))
    : {};
  return {
    items: docs.map(d => ({ ...publicGroupApplication(d), groupName: groups[d.data().groupId] || "" })),
    hasMore: raw.docs.length > pageSize,
    nextCursor: raw.docs.length > pageSize ? docs[docs.length - 1].id : "",
    generatedAt: isoNow()
  };
}, { permission: "view_records" }));

/* -------------------------------------------------------------------------- */
/* Group loan disbursement — one immutable member loan per approved allocation */
/* -------------------------------------------------------------------------- */

const disburseGroupLoan = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const applicationId = requiredId(data, "applicationId");
  const paymentMethod = enumValue(data.paymentMethod, PAYMENT_METHODS, "Payment method") || "cash";
  const notes = optionalString(data.notes, "Notes", 500);
  const idempotencyKey = optionalString(data.idempotencyKey, "Idempotency key", 120);
  const disbursementDate = dateOnly(data.disbursementDate || "", "Disbursement date") || dateToday();
  if (!applicationId) throw new Error("invalid-argument: applicationId is required.");

  const result = await db.runTransaction(async tx => {
    const [appDoc, existing] = await Promise.all([
      tx.get(db.collection("group_loan_applications").doc(applicationId)),
      tx.get(db.collection("group_loan_allocations").where("groupApplicationId", "==", applicationId).limit(MAX_ALLOCATIONS))
    ]);
    if (!appDoc.exists) throw new Error("not-found: Group loan application not found.");
    if (!existing.empty) return { duplicate: true, loanIds: existing.docs.map(d => d.data().loanId), allocationCount: existing.docs.length };
    const app = publicGroupApplication(appDoc);
    if (app.status !== "approved" || !app.approval) {
      throw new Error("failed-precondition: Only approved group applications can be disbursed.");
    }
    const a = app.approval;
    const [groupDoc, memberSnap] = await Promise.all([
      tx.get(db.collection("groups").doc(app.groupId)),
      tx.get(db.collection("group_members").where("groupId", "==", app.groupId).where("status", "==", "active").limit(MAX_MEMBERS))
    ]);
    if (!groupDoc.exists || groupDoc.data().status !== "active") {
      throw new Error("failed-precondition: Group must be active.");
    }
    if (groupDoc.data().branchId && app.branchId !== groupDoc.data().branchId) {
      throw new Error("failed-precondition: Group branch has changed since application approval.");
    }
    const activeIds = new Set(memberSnap.docs.map(d => d.data().customerId));
    const plans = a.allocations || [];
    if (plans.length < 2 || plans.length > MAX_ALLOCATIONS) {
      throw new Error("failed-precondition: Invalid number of approved member allocations.");
    }
    const customerDocs = await Promise.all(plans.map(p => tx.get(db.collection("customers").doc(p.customerId))));
    for (let i = 0; i < customerDocs.length; i++) {
      if (!activeIds.has(plans[i].customerId) || !customerDocs[i].exists || customerDocs[i].data().status !== "active") {
        throw new Error(`failed-precondition: Member ${plans[i].customerId} is no longer an active customer/group member.`);
      }
    }
    // All reads are complete; reserve unique loan numbers atomically before writes.
    const loanIds = (await reserveNumbers(tx, [{ seriesId: "loans", prefix: "LN", width: 5, count: plans.length }]))[0];
    const now = FieldValue.serverTimestamp();
    const summary = [];
    for (let i = 0; i < plans.length; i++) {
      const plan = plans[i];
      const loanId = loanIds[i];
      const rows = scheduleForTerms({
        principalUnits: plan.principalUnits, annualRateBps: a.interestRateAnnualBps,
        termMonths: a.approvedTermMonths, interestMethod: a.interestMethod,
        repaymentFrequency: a.repaymentFrequency, startDate: disbursementDate,
        processingFeeUnits: plan.processingFeeUnits || 0
      });
      const totals = scheduleTotals(rows);
      tx.set(db.collection("loans").doc(loanId), {
        loanId, applicationId, customerId: plan.customerId,
        productId: app.productId, branchId: app.branchId,
        groupLoan: true, groupId: app.groupId, groupApplicationId: applicationId,
        principalUnits: plan.principalUnits, interestRateAnnualBps: a.interestRateAnnualBps,
        interestMethod: a.interestMethod, termMonths: a.approvedTermMonths,
        repaymentFrequency: a.repaymentFrequency, processingFeeUnits: plan.processingFeeUnits || 0,
        ...totals, penaltiesUnits: 0,
        derivedOutstandingUnits: totals.total, derivedArrearsUnits: 0, derivedOverpaymentUnits: 0,
        status: "active", disbursedAt: now, disbursementDate, paymentMethod, notes,
        idempotencyKey: idempotencyKey ? `${idempotencyKey}-${i}` : "",
        createdBy: context.uid, updatedBy: context.uid, createdAt: now, updatedAt: now
      });
      for (const row of rows) {
        tx.set(db.collection("loan_schedules").doc(`${loanId}-${String(row.instalmentNumber).padStart(3, "0")}`), {
          ...row, loanId, status: "scheduled", createdBy: context.uid, createdAt: now
        });
      }
      tx.set(db.collection("group_loan_allocations").doc(loanId), {
        groupId: app.groupId, groupApplicationId: applicationId, loanId,
        customerId: plan.customerId, principalUnits: plan.principalUnits,
        processingFeeUnits: plan.processingFeeUnits || 0,
        scheduledTotalUnits: totals.total, derivedOutstandingUnits: totals.total,
        derivedArrearsUnits: 0, status: "active",
        createdBy: context.uid, createdAt: now
      });
      summary.push({ loanId, customerId: plan.customerId, principalUnits: plan.principalUnits, scheduledTotalUnits: totals.total });
    }
    tx.update(appDoc.ref, { status: "disbursed", loanIds, updatedBy: context.uid, updatedAt: now });
    const totalPrincipal = summary.reduce((s, r) => s + r.principalUnits, 0);
    const totalScheduled = summary.reduce((s, r) => s + r.scheduledTotalUnits, 0);
    tx.update(groupDoc.ref, {
      derivedOutstandingUnits: totalScheduled, derivedArrearsUnits: 0,
      updatedBy: context.uid, updatedAt: now
    });
    return { duplicate: false, loanIds, allocationCount: plans.length, totalPrincipal, totalScheduled, allocations: summary };
  });

  if (!result.duplicate) {
    await writeAudit({
      uid: context.uid, username: context.email, action: "group_loan_disbursed", module: "group_lending",
      recordId: applicationId, newValue: { ...result, paymentMethod, disbursementDate },
      ip: getClientIp(request)
    });
  }
  return { ok: true, ...result };
}, { permission: "disburse_loans" }));

/* -------------------------------------------------------------------------- */
/* Group detail, allocations and statements                                    */
/* -------------------------------------------------------------------------- */

const getGroup = onCall(runtimeOptions, onAuthorisedCall(async (data, context) => {
  const groupId = requiredId(data, "groupId");
  if (!groupId) throw new Error("invalid-argument: groupId is required.");
  const [groupDoc, memberSnap, meetingSnap, contributionSnap, allocationSnap, appSnap] = await Promise.all([
    db.collection("groups").doc(groupId).get(),
    db.collection("group_members").where("groupId", "==", groupId).limit(MAX_MEMBERS).get(),
    db.collection("group_meetings").where("groupId", "==", groupId).orderBy("meetingDate", "desc").limit(25).get(),
    db.collection("group_savings_transactions").where("groupId", "==", groupId).orderBy("postedAt", "desc").limit(MAX_POSTINGS).get(),
    db.collection("group_loan_allocations").where("groupId", "==", groupId).limit(MAX_ALLOCATIONS).get(),
    db.collection("group_loan_applications").where("groupId", "==", groupId).orderBy("createdAt", "desc").limit(25).get()
  ]);
  if (!groupDoc.exists) throw new Error("not-found: Group not found.");
  const group = publicGroup(groupDoc);
  const members = memberSnap.docs.map(publicMember);
  const contributions = contributionSnap.docs.map(publicContribution);
  const allocations = allocationSnap.docs.map(publicAllocation);
  const { groupBalanceUnits, memberBalances } = deriveContributionBalances(contributions);
  const loanDocs = await Promise.all(allocations.map(a => db.collection("loans").doc(a.loanId).get()));
  const loansById = Object.fromEntries(loanDocs.filter(d => d.exists).map(d => [d.id, d.data()]));
  const loanPosition = deriveGroupLoanPosition(allocations, loansById);
  const customerIds = [...new Set(members.map(m => m.customerId))];
  const customerDocs = customerIds.length
    ? await Promise.all(customerIds.map(id => db.collection("customers").doc(id).get()))
    : [];
  const customerNames = Object.fromEntries(customerDocs.filter(d => d.exists).map(d => [d.id,
    [d.data().firstName, d.data().lastName].filter(Boolean).join(" ")]));

  const enrichedMembers = members.map(m => ({
    ...m, customerName: customerNames[m.customerId] || m.customerId,
    savingsBalanceUnits: memberBalances[m.customerId] || 0,
    outstandingUnits: loanPosition.rows.filter(r => r.customerId === m.customerId).reduce((s, r) => s + r.outstandingUnits, 0),
    arrearsUnits: loanPosition.rows.filter(r => r.customerId === m.customerId).reduce((s, r) => s + r.arrearsUnits, 0)
  }));
  const truncated = memberSnap.docs.length >= MAX_MEMBERS || contributionSnap.docs.length >= MAX_POSTINGS || allocationSnap.docs.length >= MAX_ALLOCATIONS;
  return {
    group,
    members: enrichedMembers,
    meetings: meetingSnap.docs.map(publicMeeting),
    contributions,
    applications: appSnap.docs.map(publicGroupApplication),
    allocations: loanPosition.rows,
    loanPosition,
    savingsBalanceUnits: groupBalanceUnits,
    mismatch: !truncated && (groupBalanceUnits !== group.derivedSavingsBalanceUnits
      || loanPosition.outstandingUnits !== group.derivedOutstandingUnits
      || loanPosition.arrearsUnits !== group.derivedArrearsUnits),
    truncated,
    generatedAt: isoNow()
  };
}, { permission: "view_records" }));

const getGroupLoanAllocations = onCall(runtimeOptions, onAuthorisedCall(async (data, context) => {
  const groupId = requiredId(data, "groupId");
  const loanId = requiredId(data, "loanId");
  let q = db.collection("group_loan_allocations");
  if (groupId) q = q.where("groupId", "==", groupId);
  if (loanId) q = q.where("loanId", "==", loanId);
  const snap = await q.limit(MAX_ALLOCATIONS).get();
  const rows = snap.docs.map(publicAllocation);
  const loans = rows.length
    ? Object.fromEntries((await Promise.all(rows.map(r => db.collection("loans").doc(r.loanId).get())))
      .filter(d => d.exists).map(d => [d.id, d.data()]))
    : {};
  const position = deriveGroupLoanPosition(rows, loans);
  return { items: position.rows, totals: position, truncated: snap.docs.length >= MAX_ALLOCATIONS, generatedAt: isoNow() };
}, { permission: "view_records" }));

const getGroupStatement = onCall(runtimeOptions, onAuthorisedCall(async (data, context) => {
  const groupId = requiredId(data, "groupId");
  const from = dateOnly(data.from || "", "From date");
  const to = dateOnly(data.to || "", "To date");
  if (!groupId) throw new Error("invalid-argument: groupId is required.");
  const groupDoc = await db.collection("groups").doc(groupId).get();
  if (!groupDoc.exists) throw new Error("not-found: Group not found.");
  const [contributionSnap, allocationSnap, orgDoc] = await Promise.all([
    db.collection("group_savings_transactions").where("groupId", "==", groupId).orderBy("postedAt", "desc").limit(MAX_POSTINGS).get(),
    db.collection("group_loan_allocations").where("groupId", "==", groupId).limit(MAX_ALLOCATIONS).get(),
    db.collection("organisation_profile").doc("public").get()
  ]);
  const contributions = contributionSnap.docs.map(publicContribution).filter(c =>
    (!from || c.postedDate >= from) && (!to || c.postedDate <= to));
  const allocations = allocationSnap.docs.map(publicAllocation);
  const loanDocs = allocations.length
    ? await Promise.all(allocations.map(a => db.collection("loans").doc(a.loanId).get()))
    : [];
  const loansById = Object.fromEntries(loanDocs.filter(d => d.exists).map(d => [d.id, d.data()]));
  const position = deriveGroupLoanPosition(allocations, loansById);
  const rows = contributions.map(c => ({
    date: c.postedDate, reference: c.reference, type: c.type,
    description: `${c.customerId ? `Member ${c.customerId} · ` : ""}${c.notes || c.paymentMethod}`,
    amountUnits: c.deltaUnits || (c.type === "deposit" ? c.amountUnits : -c.amountUnits)
  })).reverse();
  return {
    group: publicGroup(groupDoc), branding: pickPublic(orgDoc.exists ? orgDoc.data() : {}),
    from, to, rows,
    savingsBalanceUnits: deriveContributionBalances(contributionSnap.docs.map(publicContribution)).groupBalanceUnits,
    loanPosition: position,
    generatedAt: isoNow()
  };
}, { permission: "view_records" }));

module.exports = {
  createGroup, updateGroup, searchGroups,
  addGroupMember, removeGroupMember, recordGroupMeeting,
  recordGroupSavingsDeposit, recordGroupSavingsWithdrawal, reverseGroupSavingsContribution,
  createGroupLoanApplication, assessGroupLoanApplication, approveGroupLoanApplication,
  rejectGroupLoanApplication, searchGroupLoanApplications,
  disburseGroupLoan, getGroup, getGroupLoanAllocations, getGroupStatement
};
