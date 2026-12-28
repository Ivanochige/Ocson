"use strict";

const { getFirestore } = require("firebase-admin/firestore");
const { pickPublic } = require("../settings");

/**
 * Google Docs loan agreement integration is gated on external authorisation.
 * Until a Google API service account/OAuth credential and an approved template ID
 * are configured by the organisation in Secret Manager and system_settings/google_docs,
 * no document is created or fabricated. The agreement payload remains available for
 * local print/PDF generation from authoritative Firestore records.
 */
async function agreementConfig() {
  const snap = await getFirestore().collection("system_settings").doc("google_docs").get();
  const data = snap.exists ? snap.data() : {};
  return {
    configured: Boolean(data.enabled && data.templateId && data.serviceAccountSecretName),
    templateId: data.templateId || "",
    serviceAccountSecretName: data.serviceAccountSecretName || ""
  };
}

async function buildAgreementPayload(loanId) {
  const db = getFirestore();
  const [loan, org] = await Promise.all([
    db.collection("loans").doc(loanId).get(),
    db.collection("organisation_profile").doc("public").get()
  ]);
  if (!loan.exists) return null;
  const v = loan.data();
  const [customer, product, guarantors, collateral, schedule] = await Promise.all([
    db.collection("customers").doc(v.customerId).get(),
    db.collection("loan_products").doc(v.productId).get(),
    db.collection("guarantors").where("loanId", "==", loanId).limit(20).get(),
    db.collection("collateral").where("loanId", "==", loanId).limit(20).get(),
    db.collection("loan_schedules").where("loanId", "==", loanId).orderBy("instalmentNumber").limit(200).get()
  ]);
  return {
    loanId,
    applicationId: v.applicationId || "",
    branding: pickPublic(org.exists ? org.data() : {}),
    customer: customer.exists ? {
      customerId: customer.id,
      fullName: [customer.data().firstName, customer.data().middleName, customer.data().lastName].filter(Boolean).join(" "),
      nin: customer.data().nin || "",
      phone: customer.data().phone || "",
      address: customer.data().residentialAddress || "",
      district: customer.data().district || ""
    } : null,
    product: product.exists ? { name: product.data().name || "", code: product.data().code || "" } : null,
    terms: {
      principalUnits: v.principalUnits || 0,
      annualRateBps: v.interestRateAnnualBps || 0,
      interestMethod: v.interestMethod || "reducing_balance",
      termMonths: v.termMonths || 0,
      repaymentFrequency: v.repaymentFrequency || "monthly",
      processingFeeUnits: v.processingFeeUnits || 0,
      totalInterestUnits: v.scheduledInterestUnits || 0,
      totalRepayableUnits: v.scheduledTotalUnits || 0,
      disbursedAt: v.disbursedAt ? (v.disbursedAt.toDate ? v.disbursedAt.toDate().toISOString() : v.disbursedAt) : null
    },
    guarantors: guarantors.docs.map(d => d.data()),
    collateral: collateral.docs.map(d => d.data()),
    schedule: schedule.docs.map(d => d.data()),
    googleDocs: await agreementConfig()
  };
}

module.exports = { agreementConfig, buildAgreementPayload };
