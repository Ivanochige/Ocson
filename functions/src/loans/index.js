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
const {
  INTEREST_METHODS, REPAYMENT_FREQUENCIES, computeLoanPosition,
  computeArrears, allocateRepayment
} = require("./calculations");
const { scheduleForTerms, scheduleTotals } = require("./schedule");
const { agreementConfig, buildAgreementPayload } = require("./agreement");

const db = getFirestore();
const PAYMENT_METHODS = ["cash", "bank_transfer", "mobile_money", "cheque", "other"];
const PRODUCT_STATUSES = ["active", "inactive"];
const APPLICATION_STATUSES = ["submitted", "under_review", "assessed", "approved", "rejected", "disbursed"];
const LOAN_STATUSES = ["active", "closed", "written_off"];
const COLLATERAL_STATUSES = ["held", "released"];
const MAX_SCHEDULE = 240;
const MAX_REPAYMENTS = 500;

function isoOf(value) {
  if (!value) return null;
  return value.toDate ? value.toDate().toISOString() : (value instanceof Date ? value.toISOString() : value);
}
function dateToday() { return dateKey(new Date()); }
function requiredId(data, field) { return cleanString(data[field] || "", 150, field); }

function publicProduct(doc) {
  const v = doc.data();
  return {
    productId: doc.id, code: v.code || "", name: v.name || "", description: v.description || "",
    currency: "UGX", minPrincipalUnits: v.minPrincipalUnits || 0, maxPrincipalUnits: v.maxPrincipalUnits || 0,
    minTermMonths: v.minTermMonths || 1, maxTermMonths: v.maxTermMonths || 12,
    interestRateAnnualBps: v.interestRateAnnualBps || 0,
    interestMethod: v.interestMethod || "reducing_balance",
    repaymentFrequency: v.repaymentFrequency || "monthly",
    processingFeeBps: v.processingFeeBps || 0,
    processingFeeFlatUnits: v.processingFeeFlatUnits || 0,
    requireGuarantor: v.requireGuarantor === true,
    requireCollateral: v.requireCollateral === true,
    status: v.status || "active",
    createdAt: isoOf(v.createdAt), updatedAt: isoOf(v.updatedAt)
  };
}

function publicApplication(doc) {
  const v = doc.data();
  return {
    applicationId: doc.id, customerId: v.customerId || "", productId: v.productId || "",
    branchId: v.branchId || "", requestedPrincipalUnits: v.requestedPrincipalUnits || 0,
    requestedTermMonths: v.requestedTermMonths || 0, purpose: v.purpose || "", notes: v.notes || "",
    status: v.status || "submitted", loanId: v.loanId || "",
    assessment: v.assessment || null, approval: v.approval || null,
    pricingPreview: v.pricingPreview || null,
    createdBy: v.createdBy || "", updatedBy: v.updatedBy || "",
    createdAt: isoOf(v.createdAt), updatedAt: isoOf(v.updatedAt)
  };
}

function publicLoan(doc) {
  const v = doc.data();
  return {
    loanId: doc.id, applicationId: v.applicationId || "", customerId: v.customerId || "",
    productId: v.productId || "", branchId: v.branchId || "",
    principalUnits: v.principalUnits || 0,
    interestRateAnnualBps: v.interestRateAnnualBps || 0,
    interestMethod: v.interestMethod || "reducing_balance",
    termMonths: v.termMonths || 0, repaymentFrequency: v.repaymentFrequency || "monthly",
    processingFeeUnits: v.processingFeeUnits || 0,
    scheduledPrincipalUnits: v.scheduledPrincipalUnits || 0,
    scheduledInterestUnits: v.scheduledInterestUnits || 0,
    scheduledFeesUnits: v.scheduledFeesUnits || 0,
    scheduledTotalUnits: v.scheduledTotalUnits || 0,
    penaltiesUnits: v.penaltiesUnits || 0,
    derivedOutstandingUnits: v.derivedOutstandingUnits || 0,
    derivedArrearsUnits: v.derivedArrearsUnits || 0,
    derivedOverpaymentUnits: v.derivedOverpaymentUnits || 0,
    status: v.status || "active",
    disbursedAt: isoOf(v.disbursedAt), disbursementDate: v.disbursementDate || "",
    paymentMethod: v.paymentMethod || "", lastRepaymentAt: isoOf(v.lastRepaymentAt),
    closedAt: isoOf(v.closedAt), notes: v.notes || "",
    createdBy: v.createdBy || "", updatedBy: v.updatedBy || "",
    createdAt: isoOf(v.createdAt), updatedAt: isoOf(v.updatedAt)
  };
}

function publicSchedule(doc) {
  const v = doc.data();
  return {
    instalmentNumber: v.instalmentNumber, loanId: v.loanId, dueDate: v.dueDate,
    openingPrincipal: v.openingPrincipal, principalDue: v.principalDue,
    interestDue: v.interestDue, fees: v.fees || 0, totalDue: v.totalDue, status: v.status || "scheduled"
  };
}

function publicRepayment(doc) {
  const v = doc.data();
  return {
    repaymentId: doc.id, reference: v.reference || "", loanId: v.loanId, customerId: v.customerId || "",
    type: v.type || "payment", amountUnits: v.amountUnits || 0,
    allocations: v.allocations || { penalties: 0, fees: 0, interest: 0, principal: 0 },
    overpaymentUnits: v.overpaymentUnits || 0,
    appliedToInstalments: v.appliedToInstalments || [],
    paymentMethod: v.paymentMethod || "", notes: v.notes || "",
    postedAt: isoOf(v.postedAt), postedAtIso: v.postedAtIso || "", postedDate: v.postedDate || "",
    reversalOf: v.reversalOf || "", reversalReason: v.reversalReason || "",
    idempotencyKey: v.idempotencyKey || "", status: v.status || "posted", createdBy: v.createdBy || ""
  };
}

function publicGuarantor(doc) {
  const v = doc.data();
  return {
    guarantorId: doc.id, customerId: v.customerId || "", loanId: v.loanId || "",
    applicationId: v.applicationId || "", fullName: v.fullName, phone: v.phone || "",
    nationalId: v.nationalId || "", relationship: v.relationship || "", address: v.address || "",
    incomeUnits: v.incomeUnits || 0, commitmentUnits: v.commitmentUnits || 0,
    status: v.status || "active", createdAt: isoOf(v.createdAt), createdBy: v.createdBy || ""
  };
}

function publicCollateral(doc) {
  const v = doc.data();
  return {
    collateralId: doc.id, customerId: v.customerId || "", loanId: v.loanId || "",
    applicationId: v.applicationId || "", collateralType: v.collateralType,
    description: v.description || "", serialNumber: v.serialNumber || "",
    valuationUnits: v.valuationUnits || 0, valuationDate: v.valuationDate || "",
    location: v.location || "", status: v.status || "held",
    releasedReason: v.releasedReason || "", releasedBy: v.releasedBy || "", releasedAt: isoOf(v.releasedAt),
    createdAt: isoOf(v.createdAt), createdBy: v.createdBy || ""
  };
}

function buildProductFields(data, { partial = false } = {}) {
  const fields = {};
  const check = (key, fn) => { if (data[key] !== undefined || !partial) fields[key] = fn(data[key]); };
  check("code", v => requiredString(v, "Product code", 20).toUpperCase().replace(/[^A-Z0-9_-]/g, ""));
  check("name", v => requiredString(v, "Product name", 100));
  check("description", v => optionalString(v, "Description", 500));
  check("minPrincipalUnits", v => amountUnits(v == null || v === "" ? 10000 : v, "Minimum principal", { allowZero: true }));
  check("maxPrincipalUnits", v => amountUnits(v == null || v === "" ? 10000000 : v, "Maximum principal"));
  check("minTermMonths", v => Math.round(Number(v == null || v === "" ? 1 : v)));
  check("maxTermMonths", v => Math.round(Number(v == null || v === "" ? 48 : v)));
  check("interestRateAnnualBps", v => rateBps(v == null || v === "" ? 0 : v, "Annual interest rate"));
  check("interestMethod", v => enumValue(v, INTEREST_METHODS, "Interest method") || "reducing_balance");
  check("repaymentFrequency", v => enumValue(v, REPAYMENT_FREQUENCIES, "Repayment frequency") || "monthly");
  check("processingFeeBps", v => rateBps(v == null || v === "" ? 0 : v, "Processing fee rate"));
  check("processingFeeFlatUnits", v => amountUnits(v == null || v === "" ? 0 : v, "Processing fee", { allowZero: true }));
  check("status", v => enumValue(v, PRODUCT_STATUSES, "Product status") || "active");
  if (data.requireGuarantor !== undefined || !partial) fields.requireGuarantor = data.requireGuarantor === true;
  if (data.requireCollateral !== undefined || !partial) fields.requireCollateral = data.requireCollateral === true;
  if (!Number.isInteger(fields.minTermMonths) || fields.minTermMonths < 1 || fields.minTermMonths > 240) {
    throw new Error("invalid-argument: Minimum term must be between 1 and 240 months.");
  }
  if (!Number.isInteger(fields.maxTermMonths) || fields.maxTermMonths < fields.minTermMonths || fields.maxTermMonths > 240) {
    throw new Error("invalid-argument: Maximum term must be between minimum term and 240 months.");
  }
  if (fields.maxPrincipalUnits < fields.minPrincipalUnits) {
    throw new Error("invalid-argument: Maximum principal cannot be below minimum principal.");
  }
  return fields;
}

async function readLoanBundle(loanId) {
  const loanDoc = await db.collection("loans").doc(loanId).get();
  if (!loanDoc.exists) throw new Error("not-found: Loan not found.");
  const loan = publicLoan(loanDoc);
  const [customer, product, schedule, repayments, guarantors, collateral] = await Promise.all([
    db.collection("customers").doc(loan.customerId).get(),
    db.collection("loan_products").doc(loan.productId).get(),
    db.collection("loan_schedules").where("loanId", "==", loanId).orderBy("instalmentNumber").limit(MAX_SCHEDULE).get(),
    db.collection("loan_repayments").where("loanId", "==", loanId).where("status", "==", "posted").limit(MAX_REPAYMENTS).get(),
    db.collection("guarantors").where("loanId", "==", loanId).limit(50).get(),
    db.collection("collateral").where("loanId", "==", loanId).limit(50).get()
  ]);
  const scheduleRows = schedule.docs.map(publicSchedule);
  const repaymentRows = repayments.docs.map(publicRepayment).sort((a, b) =>
    String(a.postedAtIso).localeCompare(String(b.postedAtIso)));
  const position = computeLoanPosition(scheduleRows, repaymentRows, { penaltiesUnits: loan.penaltiesUnits });
  const arrears = computeArrears(position.instalments, dateToday());
  return {
    loan,
    customer: customer.exists ? { customerId: customer.id, fullName: [customer.data().firstName, customer.data().lastName].filter(Boolean).join(" "), phone: customer.data().phone || "" } : null,
    product: product.exists ? publicProduct(product) : null,
    schedule: position.instalments,
    repayments: repaymentRows,
    position,
    arrears,
    guarantors: guarantors.docs.map(publicGuarantor),
    collateral: collateral.docs.map(publicCollateral),
    truncated: schedule.docs.length >= MAX_SCHEDULE || repayments.docs.length >= MAX_REPAYMENTS,
    mismatch: !schedule.docs.length || scheduleRows.reduce((s, r) => s + r.principalDue, 0) !== loan.scheduledPrincipalUnits
  };
}

/* -------------------------------------------------------------------------- */
/* Loan products                                                               */
/* -------------------------------------------------------------------------- */

const createLoanProduct = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const fields = buildProductFields(data);
  const existing = await db.collection("loan_products").where("code", "==", fields.code).limit(1).get();
  if (!existing.empty) throw new Error("already-exists: A loan product with this code already exists.");
  const ref = db.collection("loan_products").doc();
  const now = FieldValue.serverTimestamp();
  await ref.set({ ...fields, currency: "UGX", createdBy: context.uid, updatedBy: context.uid, createdAt: now, updatedAt: now });
  await writeAudit({ uid: context.uid, username: context.email, action: "loan_product_created", module: "loans", recordId: ref.id, newValue: fields, ip: getClientIp(request) });
  return { productId: ref.id, ok: true };
}, { permission: "change_settings" }));

const updateLoanProduct = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const productId = requiredId(data, "productId");
  if (!productId) throw new Error("invalid-argument: productId is required.");
  const ref = db.collection("loan_products").doc(productId);
  const doc = await ref.get();
  if (!doc.exists) throw new Error("not-found: Loan product not found.");
  const patch = buildProductFields(data, { partial: true });
  if (!Object.keys(patch).length) throw new Error("invalid-argument: No valid fields to update.");
  await ref.update({ ...patch, updatedBy: context.uid, updatedAt: FieldValue.serverTimestamp() });
  await writeAudit({
    uid: context.uid, username: context.email, action: "loan_product_updated", module: "loans",
    recordId: productId, previousValue: publicProduct(doc), newValue: patch, ip: getClientIp(request)
  });
  return { ok: true, productId };
}, { permission: "change_settings" }));

const listLoanProducts = onCall(runtimeOptions, onAuthorisedCall(async () => {
  const snap = await db.collection("loan_products").orderBy("name").limit(100).get();
  return { items: snap.docs.map(publicProduct), generatedAt: isoNow() };
}, { permission: "view_records" }));

/* -------------------------------------------------------------------------- */
/* Application lifecycle                                                       */
/* -------------------------------------------------------------------------- */

const createLoanApplication = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const customerId = requiredId(data, "customerId");
  const productId = requiredId(data, "productId");
  const requestedPrincipalUnits = amountUnits(data.requestedPrincipalUnits, "Requested principal");
  const requestedTermMonths = Math.round(Number(data.termMonths));
  const purpose = requiredString(data.purpose, "Loan purpose", 300);
  const notes = optionalString(data.notes, "Notes", 500);
  const branchId = optionalString(data.branchId, "Branch", 100);
  if (!customerId || !productId) throw new Error("invalid-argument: customerId and productId are required.");
  if (!Number.isInteger(requestedTermMonths) || requestedTermMonths < 1 || requestedTermMonths > 240) {
    throw new Error("invalid-argument: Term must be between 1 and 240 months.");
  }

  const result = await db.runTransaction(async tx => {
    const [customer, product] = await Promise.all([
      tx.get(db.collection("customers").doc(customerId)),
      tx.get(db.collection("loan_products").doc(productId))
    ]);
    const [[applicationId]] = await reserveNumbers(tx, [{ seriesId: "loan_app", prefix: "APP", width: 5 }]);
    if (!customer.exists || customer.data().status !== "active") throw new Error("failed-precondition: Customer must be active.");
    if (!product.exists || product.data().status !== "active") throw new Error("failed-precondition: Loan product must be active.");
    const p = publicProduct(product);
    if (requestedPrincipalUnits < p.minPrincipalUnits || requestedPrincipalUnits > p.maxPrincipalUnits) {
      throw new Error(`failed-precondition: Principal must be between ${p.minPrincipalUnits} and ${p.maxPrincipalUnits} UGX.`);
    }
    if (requestedTermMonths < p.minTermMonths || requestedTermMonths > p.maxTermMonths) {
      throw new Error(`failed-precondition: Term must be between ${p.minTermMonths} and ${p.maxTermMonths} months.`);
    }
    const rows = scheduleForTerms({
      principalUnits: requestedPrincipalUnits, annualRateBps: p.interestRateAnnualBps,
      termMonths: requestedTermMonths, interestMethod: p.interestMethod,
      repaymentFrequency: p.repaymentFrequency, startDate: dateToday(),
      processingFeeUnits: p.processingFeeFlatUnits + Math.round(requestedPrincipalUnits * p.processingFeeBps / 10000)
    });
    const totals = scheduleTotals(rows);
    const preview = {
      instalmentCount: rows.length, firstInstalmentUnits: rows[0]?.totalDue || 0,
      ...totals, generatedAt: isoNow(), indicativeOnly: true
    };
    const ref = db.collection("loan_applications").doc(applicationId);
    const now = FieldValue.serverTimestamp();
    tx.set(ref, {
      applicationId, customerId, productId, branchId, requestedPrincipalUnits,
      requestedTermMonths, purpose, notes, status: "submitted",
      assessment: null, approval: null, pricingPreview: preview,
      createdBy: context.uid, updatedBy: context.uid, createdAt: now, updatedAt: now
    });
    return { applicationId, preview };
  });

  await writeAudit({
    uid: context.uid, username: context.email, action: "loan_application_created",
    module: "loans", recordId: result.applicationId,
    newValue: { customerId, productId, requestedPrincipalUnits, requestedTermMonths, purpose },
    ip: getClientIp(request)
  });
  return { ok: true, ...result };
}, { permission: "create_records" }));

const assessLoanApplication = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const applicationId = requiredId(data, "applicationId");
  const riskRating = enumValue(data.riskRating, ["low", "medium", "high"], "Risk rating", true);
  const assessmentNotes = requiredString(data.assessmentNotes, "Assessment notes", 1000);
  const recommendedPrincipalUnits = data.recommendedPrincipalUnits != null && data.recommendedPrincipalUnits !== ""
    ? amountUnits(data.recommendedPrincipalUnits, "Recommended principal") : null;
  const recommendedTermMonths = data.recommendedTermMonths != null && data.recommendedTermMonths !== ""
    ? Math.round(Number(data.recommendedTermMonths)) : null;
  if (!applicationId) throw new Error("invalid-argument: applicationId is required.");

  const ref = db.collection("loan_applications").doc(applicationId);
  const doc = await ref.get();
  if (!doc.exists) throw new Error("not-found: Loan application not found.");
  const app = publicApplication(doc);
  if (!["submitted", "under_review", "assessed"].includes(app.status)) {
    throw new Error("failed-precondition: Application is not open for assessment.");
  }
  const assessment = {
    riskRating, assessmentNotes, recommendedPrincipalUnits, recommendedTermMonths,
    assessedBy: context.uid, assessedAt: isoNow()
  };
  await ref.update({ status: "assessed", assessment, updatedBy: context.uid, updatedAt: FieldValue.serverTimestamp() });
  await writeAudit({
    uid: context.uid, username: context.email, action: "loan_application_assessed",
    module: "loans", recordId: applicationId, previousValue: { status: app.status },
    newValue: assessment, ip: getClientIp(request)
  });
  return { ok: true, applicationId, assessment };
}, { permission: "approve_transactions" }));

const approveLoanApplication = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const applicationId = requiredId(data, "applicationId");
  const approvedPrincipalUnits = amountUnits(data.approvedPrincipalUnits, "Approved principal");
  const approvedTermMonths = Math.round(Number(data.approvedTermMonths));
  const approvalNotes = optionalString(data.approvalNotes, "Approval notes", 1000);
  const overrideRateBps = data.interestRateAnnualBps != null && data.interestRateAnnualBps !== ""
    ? rateBps(data.interestRateAnnualBps, "Approved interest rate") : null;
  if (!applicationId) throw new Error("invalid-argument: applicationId is required.");
  if (!Number.isInteger(approvedTermMonths) || approvedTermMonths < 1 || approvedTermMonths > 240) {
    throw new Error("invalid-argument: Approved term must be between 1 and 240 months.");
  }

  const ref = db.collection("loan_applications").doc(applicationId);
  const doc = await ref.get();
  if (!doc.exists) throw new Error("not-found: Loan application not found.");
  const app = publicApplication(doc);
  if (app.status !== "assessed" && app.status !== "under_review") {
    throw new Error("failed-precondition: Assess the application before approval.");
  }
  const product = await db.collection("loan_products").doc(app.productId).get();
  if (!product.exists || product.data().status !== "active") throw new Error("failed-precondition: Loan product is inactive.");
  const p = publicProduct(product);
  if (approvedPrincipalUnits < p.minPrincipalUnits || approvedPrincipalUnits > p.maxPrincipalUnits) {
    throw new Error(`failed-precondition: Approved principal must be between ${p.minPrincipalUnits} and ${p.maxPrincipalUnits} UGX.`);
  }
  if (approvedTermMonths < p.minTermMonths || approvedTermMonths > p.maxTermMonths) {
    throw new Error(`failed-precondition: Approved term must be between ${p.minTermMonths} and ${p.maxTermMonths} months.`);
  }
  const rate = overrideRateBps != null ? overrideRateBps : p.interestRateAnnualBps;
  const feeUnits = p.processingFeeFlatUnits + Math.round(approvedPrincipalUnits * p.processingFeeBps / 10000);
  const rows = scheduleForTerms({
    principalUnits: approvedPrincipalUnits, annualRateBps: rate, termMonths: approvedTermMonths,
    interestMethod: p.interestMethod, repaymentFrequency: p.repaymentFrequency,
    startDate: dateToday(), processingFeeUnits: feeUnits
  });
  const totals = scheduleTotals(rows);
  const approval = {
    approvedPrincipalUnits, approvedTermMonths, interestRateAnnualBps: rate,
    interestMethod: p.interestMethod, repaymentFrequency: p.repaymentFrequency,
    processingFeeUnits: feeUnits, ...totals, instalmentCount: rows.length,
    firstInstalmentUnits: rows[0]?.totalDue || 0, approvalNotes,
    approvedBy: context.uid, approvedAt: isoNow()
  };
  await ref.update({ status: "approved", approval, updatedBy: context.uid, updatedAt: FieldValue.serverTimestamp() });
  await writeAudit({
    uid: context.uid, username: context.email, action: "loan_application_approved",
    module: "loans", recordId: applicationId, previousValue: { status: app.status },
    newValue: approval, ip: getClientIp(request)
  });
  return { ok: true, applicationId, approval };
}, { permission: "approve_transactions" }));

const rejectLoanApplication = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const applicationId = requiredId(data, "applicationId");
  const reason = cleanString(data.reason || "", 500, "reason");
  if (!applicationId || !reason) throw new Error("invalid-argument: applicationId and reason are required.");
  const ref = db.collection("loan_applications").doc(applicationId);
  const doc = await ref.get();
  if (!doc.exists) throw new Error("not-found: Loan application not found.");
  if (["disbursed", "rejected"].includes(publicApplication(doc).status)) {
    throw new Error("failed-precondition: Application cannot be rejected in its current status.");
  }
  await ref.update({
    status: "rejected", rejectionReason: reason, rejectedBy: context.uid,
    updatedBy: context.uid, updatedAt: FieldValue.serverTimestamp()
  });
  await writeAudit({
    uid: context.uid, username: context.email, action: "loan_application_rejected",
    module: "loans", recordId: applicationId, reason, ip: getClientIp(request), severity: "warning"
  });
  return { ok: true, applicationId };
}, { permission: "approve_transactions" }));

const searchLoanApplications = onCall(runtimeOptions, onAuthorisedCall(async (data, context) => {
  const pageSize = Math.min(25, Math.max(1, Number(data.pageSize) || 15));
  const status = cleanString(data.status || "", 40, "status");
  const customerId = cleanString(data.customerId || "", 100, "customerId");
  let query = db.collection("loan_applications").orderBy("createdAt", "desc");
  if (status) query = query.where("status", "==", status);
  if (customerId) query = query.where("customerId", "==", customerId);
  const cursor = cleanString(data.cursor || "", 150, "cursor");
  if (cursor) {
    const c = await db.collection("loan_applications").doc(cursor).get();
    if (c.exists) query = query.startAfter(c);
  }
  const raw = await query.limit(pageSize + 1).get();
  const hasMore = raw.docs.length > pageSize;
  const docs = raw.docs.slice(0, pageSize);
  const ids = [...new Set(docs.map(d => d.data().customerId).filter(Boolean))];
  const custDocs = ids.length ? await Promise.all(ids.map(id => db.collection("customers").doc(id).get())) : [];
  const names = Object.fromEntries(custDocs.filter(d => d.exists).map(d => [d.id,
    [d.data().firstName, d.data().lastName].filter(Boolean).join(" ")]));
  return {
    items: docs.map(d => ({ ...publicApplication(d), customerName: names[d.data().customerId] || "" })),
    hasMore, nextCursor: hasMore ? docs[docs.length - 1].id : null, generatedAt: isoNow()
  };
}, { permission: "view_records" }));

/* -------------------------------------------------------------------------- */
/* Guarantors & collateral                                                     */
/* -------------------------------------------------------------------------- */

async function verifyRelatedEntity(data) {
  const loanId = cleanString(data.loanId || "", 150, "loanId");
  const applicationId = cleanString(data.applicationId || "", 150, "applicationId");
  const customerId = cleanString(data.customerId || "", 150, "customerId");
  if (!loanId && !applicationId && !customerId) {
    throw new Error("invalid-argument: Provide customerId, applicationId or loanId.");
  }
  if (loanId && !(await db.collection("loans").doc(loanId).get()).exists) throw new Error("not-found: Loan not found.");
  if (applicationId && !(await db.collection("loan_applications").doc(applicationId).get()).exists) {
    throw new Error("not-found: Loan application not found.");
  }
  if (customerId && !(await db.collection("customers").doc(customerId).get()).exists) {
    throw new Error("not-found: Customer not found.");
  }
  return { loanId, applicationId, customerId };
}

const addGuarantor = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const related = await verifyRelatedEntity(data);
  const fullName = requiredString(data.fullName, "Guarantor full name", 200);
  const phone = optionalString(data.phone, "Guarantor telephone", 30);
  const nationalId = optionalString(data.nationalId, "Guarantor national ID", 40);
  const relationship = optionalString(data.relationship, "Relationship", 100);
  const address = optionalString(data.address, "Address", 300);
  const incomeUnits = data.incomeUnits == null || data.incomeUnits === "" ? 0 : amountUnits(data.incomeUnits, "Income", { allowZero: true });
  const commitmentUnits = data.commitmentUnits == null || data.commitmentUnits === "" ? 0 : amountUnits(data.commitmentUnits, "Commitment", { allowZero: true });
  const ref = db.collection("guarantors").doc();
  const payload = {
    ...related, fullName, phone, nationalId, relationship, address, incomeUnits, commitmentUnits,
    status: "active", createdBy: context.uid, createdAt: FieldValue.serverTimestamp()
  };
  await ref.set(payload);
  await writeAudit({
    uid: context.uid, username: context.email, action: "guarantor_added",
    module: "loans", recordId: ref.id, newValue: payload, ip: getClientIp(request)
  });
  return { ok: true, guarantorId: ref.id };
}, { permission: "create_records" }));

const addCollateral = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const related = await verifyRelatedEntity(data);
  const collateralType = requiredString(data.collateralType, "Collateral type", 100);
  const description = requiredString(data.description, "Collateral description", 500);
  const valuationUnits = amountUnits(data.valuationUnits, "Valuation");
  const serialNumber = optionalString(data.serialNumber, "Serial / registration number", 120);
  const valuationDate = dateOnly(data.valuationDate || "", "Valuation date") || dateToday();
  const location = optionalString(data.location, "Location", 300);
  const ref = db.collection("collateral").doc();
  const payload = {
    ...related, collateralType, description, serialNumber, valuationUnits, valuationDate,
    location, status: "held", createdBy: context.uid, createdAt: FieldValue.serverTimestamp()
  };
  await ref.set(payload);
  await writeAudit({
    uid: context.uid, username: context.email, action: "collateral_recorded",
    module: "loans", recordId: ref.id, newValue: payload, ip: getClientIp(request)
  });
  return { ok: true, collateralId: ref.id };
}, { permission: "create_records" }));

const releaseCollateral = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const collateralId = requiredId(data, "collateralId");
  const reason = cleanString(data.reason || "", 500, "reason");
  if (!collateralId || !reason) throw new Error("invalid-argument: collateralId and reason are required.");
  const ref = db.collection("collateral").doc(collateralId);
  const doc = await ref.get();
  if (!doc.exists) throw new Error("not-found: Collateral record not found.");
  const c = publicCollateral(doc);
  if (c.status !== "held") throw new Error("failed-precondition: Collateral is already released.");
  if (c.loanId) {
    const loan = await db.collection("loans").doc(c.loanId).get();
    if (loan.exists && loan.data().derivedOutstandingUnits > 0) {
      throw new Error("failed-precondition: Cannot release collateral while the loan has an outstanding balance.");
    }
  }
  await ref.update({
    status: "released", releasedReason: reason, releasedBy: context.uid,
    releasedAt: FieldValue.serverTimestamp()
  });
  await writeAudit({
    uid: context.uid, username: context.email, action: "collateral_released",
    module: "loans", recordId: collateralId, previousValue: { status: c.status },
    newValue: { status: "released" }, reason, ip: getClientIp(request), severity: "warning"
  });
  return { ok: true, collateralId };
}, { permission: "approve_transactions" }));

const getLoanCollateralAndGuarantors = onCall(runtimeOptions, onAuthorisedCall(async (data, context) => {
  const loanId = requiredId(data, "loanId");
  if (!loanId) throw new Error("invalid-argument: loanId is required.");
  const [guarantors, collateral] = await Promise.all([
    db.collection("guarantors").where("loanId", "==", loanId).limit(50).get(),
    db.collection("collateral").where("loanId", "==", loanId).limit(50).get()
  ]);
  return {
    guarantors: guarantors.docs.map(publicGuarantor),
    collateral: collateral.docs.map(publicCollateral),
    generatedAt: isoNow()
  };
}, { permission: "view_records" }));

/* -------------------------------------------------------------------------- */
/* Disbursement                                                                */
/* -------------------------------------------------------------------------- */

const disburseLoan = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const applicationId = requiredId(data, "applicationId");
  const paymentMethod = enumValue(data.paymentMethod, PAYMENT_METHODS, "Payment method") || "cash";
  const notes = optionalString(data.notes, "Notes", 500);
  const idempotencyKey = optionalString(data.idempotencyKey, "Idempotency key", 120);
  const disbursementDate = dateOnly(data.disbursementDate || "", "Disbursement date") || dateToday();
  if (!applicationId) throw new Error("invalid-argument: applicationId is required.");

  const result = await db.runTransaction(async tx => {
    const [appDoc, existing] = await Promise.all([
      tx.get(db.collection("loan_applications").doc(applicationId)),
      tx.get(db.collection("loans").where("applicationId", "==", applicationId).limit(1))
    ]);
    if (!appDoc.exists) throw new Error("not-found: Loan application not found.");
    const app = publicApplication(appDoc);
    if (!existing.empty) {
      return { duplicate: true, loanId: existing.docs[0].id };
    }
    if (app.status !== "approved" || !app.approval) {
      throw new Error("failed-precondition: Only approved applications can be disbursed.");
    }
    const [customer, product] = await Promise.all([
      tx.get(db.collection("customers").doc(app.customerId)),
      tx.get(db.collection("loan_products").doc(app.productId))
    ]);
    if (!customer.exists || customer.data().status !== "active") throw new Error("failed-precondition: Customer must be active.");
    if (!product.exists || product.data().status !== "active") throw new Error("failed-precondition: Loan product must be active.");
    const [[loanId]] = await reserveNumbers(tx, [{ seriesId: "loans", prefix: "LN", width: 5 }]);
    const a = app.approval;
    const rows = scheduleForTerms({
      principalUnits: a.approvedPrincipalUnits, annualRateBps: a.interestRateAnnualBps,
      termMonths: a.approvedTermMonths, interestMethod: a.interestMethod,
      repaymentFrequency: a.repaymentFrequency, startDate: disbursementDate,
      processingFeeUnits: a.processingFeeUnits || 0
    });
    const totals = scheduleTotals(rows);
    const loanRef = db.collection("loans").doc(loanId);
    const now = FieldValue.serverTimestamp();
    tx.set(loanRef, {
      loanId, applicationId, customerId: app.customerId, productId: app.productId, branchId: app.branchId,
      principalUnits: a.approvedPrincipalUnits, interestRateAnnualBps: a.interestRateAnnualBps,
      interestMethod: a.interestMethod, termMonths: a.approvedTermMonths,
      repaymentFrequency: a.repaymentFrequency, processingFeeUnits: a.processingFeeUnits || 0,
      ...totals,
      penaltiesUnits: 0, derivedOutstandingUnits: totals.total, derivedArrearsUnits: 0, derivedOverpaymentUnits: 0,
      status: "active", disbursedAt: now, disbursementDate, paymentMethod, notes,
      idempotencyKey, createdBy: context.uid, updatedBy: context.uid, createdAt: now, updatedAt: now
    });
    for (const row of rows) {
      tx.set(db.collection("loan_schedules").doc(`${loanId}-${String(row.instalmentNumber).padStart(3, "0")}`), {
        ...row, loanId, status: "scheduled", createdBy: context.uid, createdAt: now
      });
    }
    tx.update(db.collection("loan_applications").doc(applicationId), {
      status: "disbursed", loanId, updatedBy: context.uid, updatedAt: now
    });
    return { duplicate: false, loanId, instalmentCount: rows.length, ...totals };
  });

  if (!result.duplicate) {
    await writeAudit({
      uid: context.uid, username: context.email, action: "loan_disbursed",
      module: "loans", recordId: result.loanId,
      newValue: { applicationId, paymentMethod, disbursementDate, ...result },
      ip: getClientIp(request)
    });
  }
  return { ok: true, ...result };
}, { permission: "disburse_loans" }));

/* -------------------------------------------------------------------------- */
/* Repayments & reversals                                                      */
/* -------------------------------------------------------------------------- */

async function loadPositionInTransaction(tx, loanId) {
  const [loanDoc, scheduleSnap, repaySnap] = await Promise.all([
    tx.get(db.collection("loans").doc(loanId)),
    tx.get(db.collection("loan_schedules").where("loanId", "==", loanId).orderBy("instalmentNumber").limit(MAX_SCHEDULE)),
    tx.get(db.collection("loan_repayments").where("loanId", "==", loanId).where("status", "==", "posted").limit(MAX_REPAYMENTS))
  ]);
  if (!loanDoc.exists) throw new Error("not-found: Loan not found.");
  const loan = publicLoan(loanDoc);
  const schedule = scheduleSnap.docs.map(publicSchedule);
  const repayments = repaySnap.docs.map(publicRepayment);
  const position = computeLoanPosition(schedule, repayments, { penaltiesUnits: loan.penaltiesUnits });
  return { loanDoc, loan, position, truncated: scheduleSnap.docs.length >= MAX_SCHEDULE || repaySnap.docs.length >= MAX_REPAYMENTS };
}

const recordLoanRepayment = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const loanId = requiredId(data, "loanId");
  const amountUnitsValue = amountUnits(data.amountUnits, "Repayment amount");
  const paymentMethod = enumValue(data.paymentMethod, PAYMENT_METHODS, "Payment method") || "cash";
  const notes = optionalString(data.notes, "Notes", 500);
  const idempotencyKey = optionalString(data.idempotencyKey, "Idempotency key", 120);
  if (!loanId) throw new Error("invalid-argument: loanId is required.");

  const result = await db.runTransaction(async tx => {
    const duplicate = idempotencyKey
      ? await tx.get(db.collection("loan_repayments").where("idempotencyKey", "==", idempotencyKey).limit(1))
      : null;
    if (duplicate && !duplicate.empty) {
      return { duplicate: true, repayment: publicRepayment(duplicate.docs[0]) };
    }
    const { loanDoc, loan, position, truncated } = await loadPositionInTransaction(tx, loanId);
    if (loan.status !== "active") throw new Error("failed-precondition: Loan is not active.");
    if (truncated) throw new Error("failed-precondition: Loan history exceeds posting safety limit; contact an administrator.");
    const [[reference]] = await reserveNumbers(tx, [{ seriesId: "loan_repayment", prefix: "RPY", width: 6 }]);
    const { allocations, appliedToInstalments } = allocateRepayment(amountUnitsValue, position);
    const arrears = computeArrears(position.instalments, dateToday());
    const allocatedTotal = allocations.penalties + allocations.fees + allocations.interest + allocations.principal;
    const overpaymentUnits = amountUnitsValue - allocatedTotal;
    const ref = db.collection("loan_repayments").doc();
    const nowIso = isoNow();
    const postedDate = dateToday();
    const payload = {
      repaymentId: ref.id, reference, loanId, customerId: loan.customerId,
      type: "payment", amountUnits: amountUnitsValue,
      allocations, overpaymentUnits, appliedToInstalments,
      paymentMethod, notes, postedAt: FieldValue.serverTimestamp(),
      postedAtIso: nowIso, postedDate, valueDate: postedDate,
      reversalOf: "", reversalReason: "", idempotencyKey,
      status: "posted", createdBy: context.uid
    };
    tx.set(ref, payload);
    const newOutstanding = {
      penalties: position.outstanding.penalties - allocations.penalties,
      fees: position.outstanding.fees - allocations.fees,
      interest: position.outstanding.interest - allocations.interest,
      principal: position.outstanding.principal - allocations.principal
    };
    const totalOutstanding = newOutstanding.penalties + newOutstanding.fees + newOutstanding.interest + newOutstanding.principal;
    const patch = {
      derivedOutstandingUnits: totalOutstanding,
      derivedArrearsUnits: arrears.arrearsUnits,
      derivedOverpaymentUnits: position.overpaymentUnits + overpaymentUnits,
      lastRepaymentAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
      updatedBy: context.uid
    };
    if (totalOutstanding === 0 && position.overpaymentUnits + overpaymentUnits === 0) {
      patch.status = "closed";
      patch.closedAt = FieldValue.serverTimestamp();
    }
    tx.update(loanDoc.ref, patch);
    return { duplicate: false, repayment: { ...payload, postedAt: nowIso }, totalOutstanding, totalPaid: allocatedTotal, overpaymentUnits };
  });

  if (!result.duplicate) {
    await writeAudit({
      uid: context.uid, username: context.email, action: "loan_repayment_posted",
      module: "loans", recordId: result.repayment.repaymentId,
      newValue: {
        loanId, reference: result.repayment.reference, amountUnits: amountUnitsValue,
        allocations: result.repayment.allocations, overpaymentUnits: result.overpaymentUnits
      },
      ip: getClientIp(request)
    });
  }
  return { ok: true, ...result };
}, { permission: "receive_repayments" }));

const reverseLoanRepayment = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const repaymentId = requiredId(data, "repaymentId");
  const reason = cleanString(data.reason || "", 500, "reason");
  if (!repaymentId || !reason) throw new Error("invalid-argument: repaymentId and reason are required.");

  const result = await db.runTransaction(async tx => {
    const [origDoc, existing] = await Promise.all([
      tx.get(db.collection("loan_repayments").doc(repaymentId)),
      tx.get(db.collection("loan_repayments").where("reversalOf", "==", repaymentId).limit(1))
    ]);
    if (!origDoc.exists || origDoc.data().status !== "posted") throw new Error("not-found: Posted repayment not found.");
    const orig = publicRepayment(origDoc);
    if (orig.type === "reversal") throw new Error("failed-precondition: A reversal cannot itself be reversed.");
    if (!existing.empty) throw new Error("failed-precondition: This repayment has already been reversed.");
    const { loanDoc, loan, position, truncated } = await loadPositionInTransaction(tx, orig.loanId);
    if (loan.status === "written_off") throw new Error("failed-precondition: Written-off loan cannot be reversed here.");
    if (truncated) throw new Error("failed-precondition: Loan history exceeds posting safety limit.");
    const [[reference]] = await reserveNumbers(tx, [{ seriesId: "loan_reversal", prefix: "REV", width: 6 }]);
    const ref = db.collection("loan_repayments").doc();
    const nowIso = isoNow();
    const postedDate = dateToday();
    const payload = {
      repaymentId: ref.id, reference, loanId: orig.loanId, customerId: orig.customerId,
      type: "reversal", amountUnits: orig.amountUnits,
      allocations: orig.allocations, overpaymentUnits: orig.overpaymentUnits,
      appliedToInstalments: orig.appliedToInstalments,
      paymentMethod: orig.paymentMethod,
      notes: `Reversal of ${orig.reference}: ${reason}`,
      postedAt: FieldValue.serverTimestamp(), postedAtIso: nowIso, postedDate, valueDate: postedDate,
      reversalOf: orig.repaymentId, reversalReason: reason,
      idempotencyKey: "", status: "posted", createdBy: context.uid
    };
    tx.set(ref, payload);
    const arrears = computeArrears(position.instalments, dateToday());
    tx.update(loanDoc.ref, {
      derivedOutstandingUnits: position.outstanding.totalUnits,
      derivedArrearsUnits: arrears.arrearsUnits,
      derivedOverpaymentUnits: Math.max(0, position.overpaymentUnits - orig.overpaymentUnits),
      status: "active",
      updatedAt: FieldValue.serverTimestamp(),
      updatedBy: context.uid
    });
    return { reversal: { ...payload, postedAt: nowIso }, totalOutstanding: position.outstanding.totalUnits };
  });

  await writeAudit({
    uid: context.uid, username: context.email, action: "loan_repayment_reversed",
    module: "loans", recordId: repaymentId, previousValue: { status: "posted" },
    newValue: { reversalId: result.reversal.repaymentId, reference: result.reversal.reference },
    reason, ip: getClientIp(request), severity: "warning"
  });
  return { ok: true, ...result };
}, { permission: "reverse_transactions" }));

/* -------------------------------------------------------------------------- */
/* Reads, statements, receipts, agreement                                      */
/* -------------------------------------------------------------------------- */

const getLoan = onCall(runtimeOptions, onAuthorisedCall(async (data, context) => {
  const loanId = requiredId(data, "loanId");
  if (!loanId) throw new Error("invalid-argument: loanId is required.");
  const bundle = await readLoanBundle(loanId);
  const app = await db.collection("loan_applications").doc(bundle.loan.applicationId).get().catch(() => null);
  return {
    ...bundle,
    application: app && app.exists ? publicApplication(app) : null,
    generatedAt: isoNow()
  };
}, { permission: "view_records" }));

const searchLoans = onCall(runtimeOptions, onAuthorisedCall(async (data, context) => {
  const pageSize = Math.min(25, Math.max(1, Number(data.pageSize) || 15));
  const status = cleanString(data.status || "", 40, "status");
  const customerId = cleanString(data.customerId || "", 100, "customerId");
  const productId = cleanString(data.productId || "", 100, "productId");
  const arrearsOnly = data.arrearsOnly === true;
  const term = cleanString(data.query || "", 120, "query").toLowerCase();
  const cursor = cleanString(data.cursor || "", 150, "cursor");

  let query = db.collection("loans").orderBy("createdAt", "desc");
  if (status) query = query.where("status", "==", status);
  if (customerId) query = query.where("customerId", "==", customerId);
  if (productId) query = query.where("productId", "==", productId);
  if (cursor) {
    const c = await db.collection("loans").doc(cursor).get();
    if (c.exists) query = query.startAfter(c);
  }
  const raw = await query.limit(pageSize + 1).get();
  const hasMore = raw.docs.length > pageSize;
  const docs = raw.docs.slice(0, pageSize);
  const customerIds = [...new Set(docs.map(d => d.data().customerId).filter(Boolean))];
  const custDocs = customerIds.length ? await Promise.all(customerIds.map(id => db.collection("customers").doc(id).get())) : [];
  const names = Object.fromEntries(custDocs.filter(d => d.exists).map(d => [d.id,
    [d.data().firstName, d.data().lastName].filter(Boolean).join(" ")]));
  let items = docs.map(d => ({
    ...publicLoan(d),
    customerName: names[d.data().customerId] || "",
    customerPhone: custDocs.find(c => c.id === d.data().customerId)?.data()?.phone || ""
  }));
  if (term) items = items.filter(l => l.loanId.toLowerCase().includes(term) || l.customerId.toLowerCase().includes(term) || l.customerName.toLowerCase().includes(term));
  if (arrearsOnly) items = items.filter(l => l.derivedArrearsUnits > 0);
  return { items, hasMore, nextCursor: hasMore ? docs[docs.length - 1].id : null, generatedAt: isoNow() };
}, { permission: "view_records" }));

const getLoanStatement = onCall(runtimeOptions, onAuthorisedCall(async (data, context) => {
  const loanId = requiredId(data, "loanId");
  const from = dateOnly(data.from || "", "From date");
  const to = dateOnly(data.to || "", "To date");
  if (!loanId) throw new Error("invalid-argument: loanId is required.");
  const [bundle, org] = await Promise.all([
    readLoanBundle(loanId),
    db.collection("organisation_profile").doc("public").get()
  ]);
  const rows = [
    {
      date: bundle.loan.disbursementDate || (bundle.loan.disbursedAt ? bundle.loan.disbursedAt.slice(0, 10) : ""),
      reference: bundle.loan.loanId, type: "disbursement", description: "Loan principal disbursed",
      amountUnits: bundle.loan.principalUnits, balanceUnits: bundle.loan.scheduledTotalUnits, status: "posted"
    },
    ...bundle.repayments.map(r => ({
      date: r.postedDate, reference: r.reference,
      type: r.type, description: r.notes || `Repayment (P: ${r.allocations.principal}, I: ${r.allocations.interest}, F: ${r.allocations.fees})`,
      amountUnits: -r.amountUnits, balanceUnits: 0, status: r.status
    }))
  ].filter(r => (!from || r.date >= from) && (!to || r.date <= to));
  return {
    loan: bundle.loan, customer: bundle.customer, product: bundle.product,
    branding: pickPublic(org.exists ? org.data() : {}),
    from, to, rows,
    outstandingUnits: bundle.position.outstanding.totalUnits,
    arrears: bundle.arrears,
    generatedAt: isoNow()
  };
}, { permission: "view_records" }));

const getLoanRepaymentReceipt = onCall(runtimeOptions, onAuthorisedCall(async (data, context) => {
  const repaymentId = requiredId(data, "repaymentId");
  if (!repaymentId) throw new Error("invalid-argument: repaymentId is required.");
  const [doc, org] = await Promise.all([
    db.collection("loan_repayments").doc(repaymentId).get(),
    db.collection("organisation_profile").doc("public").get()
  ]);
  if (!doc.exists) throw new Error("not-found: Repayment not found.");
  const repayment = publicRepayment(doc);
  const [loan, customer] = await Promise.all([
    db.collection("loans").doc(repayment.loanId).get(),
    db.collection("customers").doc(repayment.customerId).get()
  ]);
  return {
    repayment,
    loan: loan.exists ? publicLoan(loan) : null,
    customer: customer.exists ? { customerId: customer.id, fullName: [customer.data().firstName, customer.data().lastName].filter(Boolean).join(" "), phone: customer.data().phone || "" } : null,
    branding: pickPublic(org.exists ? org.data() : {}),
    generatedAt: isoNow()
  };
}, { permission: "view_records" }));

const searchLoanRepayments = onCall(runtimeOptions, onAuthorisedCall(async (data, context) => {
  const loanId = cleanString(data.loanId || "", 150, "loanId");
  const type = cleanString(data.type || "", 40, "type");
  let query = db.collection("loan_repayments").where("status", "==", "posted").orderBy("postedAt", "desc");
  if (loanId) query = query.where("loanId", "==", loanId);
  if (type) query = query.where("type", "==", type);
  const snap = await query.limit(100).get();
  const loanIds = [...new Set(snap.docs.map(d => d.data().loanId).filter(Boolean))];
  const custIds = [...new Set(snap.docs.map(d => d.data().customerId).filter(Boolean))];
  const [loanDocs, custDocs] = await Promise.all([
    loanIds.length ? Promise.all(loanIds.map(id => db.collection("loans").doc(id).get())) : [],
    custIds.length ? Promise.all(custIds.map(id => db.collection("customers").doc(id).get())) : []
  ]);
  const loans = Object.fromEntries(loanDocs.filter(d => d.exists).map(d => [d.id, d.data()]));
  const names = Object.fromEntries(custDocs.filter(d => d.exists).map(d => [d.id,
    [d.data().firstName, d.data().lastName].filter(Boolean).join(" ")]));
  return {
    items: snap.docs.map(d => {
      const r = publicRepayment(d);
      return {
        ...r,
        loanCustomerName: names[r.customerId] || "",
        principalUnits: loans[r.loanId]?.principalUnits || 0
      };
    }),
    truncated: snap.docs.length >= 100,
    generatedAt: isoNow()
  };
}, { permission: "view_records" }));

const getLoanAgreementData = onCall(runtimeOptions, onAuthorisedCall(async (data, context) => {
  const loanId = requiredId(data, "loanId");
  if (!loanId) throw new Error("invalid-argument: loanId is required.");
  const payload = await buildAgreementPayload(loanId);
  if (!payload) throw new Error("not-found: Loan not found.");
  return { agreement: payload, generatedAt: isoNow() };
}, { permission: "view_records" }));

/**
 * Explicit Google Docs generation gate. Does not create or fabricate a document
 * until the organisation authorises Google Docs API access and supplies a template.
 */
const createGoogleDocsLoanAgreement = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const loanId = requiredId(data, "loanId");
  if (!loanId) throw new Error("invalid-argument: loanId is required.");
  const config = await agreementConfig();
  if (!config.configured) {
    throw new Error("failed-precondition: Google Docs API authorisation and an approved template ID are not configured. Use getLoanAgreementData for a printable agreement until external authorisation is provided.");
  }
  await writeAudit({
    uid: context.uid, username: context.email, action: "google_docs_agreement_requested",
    module: "loans", recordId: loanId, newValue: { configured: true }, ip: getClientIp(request)
  });
  throw new Error("failed-precondition: Google Docs API credentials must be provisioned in Secret Manager before document generation is enabled.");
}, { permission: "approve_transactions" }));

module.exports = {
  createLoanProduct, updateLoanProduct, listLoanProducts,
  createLoanApplication, assessLoanApplication, approveLoanApplication,
  rejectLoanApplication, searchLoanApplications,
  addGuarantor, addCollateral, releaseCollateral, getLoanCollateralAndGuarantors,
  disburseLoan, recordLoanRepayment, reverseLoanRepayment,
  getLoan, searchLoans, getLoanStatement, getLoanRepaymentReceipt,
  searchLoanRepayments, getLoanAgreementData, createGoogleDocsLoanAgreement
};
