"use strict";

/**
 * Ocson — pure loan schedule, repayment allocation, arrears and position calculations.
 * All monetary values are integer UGX whole shillings. Posting records are immutable;
 * positions are derived from the immutable plan plus posted repayment/reversal entries.
 */

const { roundUgx, allocatePayment, flatInterest, reducingBalanceInstalment } = require("../utilities/finance");

const INTEREST_METHODS = ["reducing_balance", "flat"];
const REPAYMENT_FREQUENCIES = ["monthly", "weekly", "biweekly"];
const BUCKETS = ["penalties", "fees", "interest", "principal"];

const FREQUENCY_CONFIG = {
  monthly: { periodsPerYear: 12, stepDays: 0 },
  biweekly: { periodsPerYear: 26, stepDays: 14 },
  weekly: { periodsPerYear: 52, stepDays: 7 }
};

function addPeriod(baseDate, k, frequency) {
  const base = new Date(baseDate);
  if (frequency === "monthly") {
    const d = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + k, base.getUTCDate()));
    return d.toISOString().slice(0, 10);
  }
  const step = FREQUENCY_CONFIG[frequency].stepDays * k;
  return new Date(base.getTime() + step * 86400000).toISOString().slice(0, 10);
}

/**
 * Generate an immutable instalment plan.
 * The final instalment absorbs accumulated integer rounding so total scheduled
 * principal equals the approved principal exactly.
 */
function buildSchedule({
  principalUnits, annualRateBps, termMonths, interestMethod = "reducing_balance",
  startDate, repaymentFrequency = "monthly", processingFeeUnits = 0
}) {
  const principal = roundUgx(principalUnits);
  const months = Math.round(Number(termMonths) || 0);
  if (principal <= 0 || months <= 0) throw new Error("Invalid schedule parameters.");
  if (!INTEREST_METHODS.includes(interestMethod)) throw new Error("Invalid interest method.");
  if (!FREQUENCY_CONFIG[repaymentFrequency]) throw new Error("Invalid repayment frequency.");

  const freq = FREQUENCY_CONFIG[repaymentFrequency];
  const periods = Math.round(months * freq.periodsPerYear / 12);
  const periodRate = (Number(annualRateBps) || 0) / (10000 * freq.periodsPerYear);
  const base = startDate ? new Date(startDate + "T00:00:00Z") : new Date();
  const fee = roundUgx(processingFeeUnits || 0);
  const feePer = periods > 0 ? Math.round(fee / periods) : 0;

  let balance = principal;
  const rows = [];
  let interestAccrued = 0;
  let expectedInterest = 0;

  if (interestMethod === "flat") {
    expectedInterest = roundUgx(principal * (Number(annualRateBps) || 0) / 10000 * (months / 12));
  } else if (periodRate > 0) {
    const factor = Math.pow(1 + periodRate, periods);
    expectedInterest = Math.max(0, roundUgx(principal * periodRate * factor / (factor - 1)) * periods - principal);
  }

  for (let k = 1; k <= periods; k++) {
    const opening = balance;
    let interestDue;
    if (interestMethod === "flat") {
      interestDue = k === periods
        ? Math.max(0, expectedInterest - interestAccrued)
        : Math.round(expectedInterest / periods);
    } else {
      interestDue = periodRate > 0 ? roundUgx(opening * periodRate) : 0;
      if (k === periods) interestDue = Math.max(0, expectedInterest - interestAccrued);
    }
    interestAccrued += interestDue;
    const principalDue = k === periods ? opening : Math.min(opening, Math.max(0, Math.round(principal / periods)));
    const fees = k === periods ? Math.max(0, fee - feePer * (periods - 1)) : feePer;
    balance = Math.max(0, opening - principalDue);
    rows.push({
      instalmentNumber: k,
      dueDate: addPeriod(base, k, repaymentFrequency),
      openingPrincipal: opening,
      principalDue,
      interestDue,
      fees,
      totalDue: principalDue + interestDue + fees,
      status: "scheduled"
    });
  }
  return rows;
}

/** Monthly helper aligned with the tested primitives in utilities/finance.js. */
function buildMonthlySchedule({ principalUnits, annualRateBps, termMonths, interestMethod, startDate, processingFeeUnits = 0 }) {
  const args = {
    principalUnits,
    annualRatePercent: (Number(annualRateBps) || 0) / 100,
    termMonths,
    startDate
  };
  const raw = interestMethod === "flat"
    ? require("../utilities/finance").flatSchedule(args)
    : require("../utilities/finance").reducingBalanceSchedule(args);
  const fee = roundUgx(processingFeeUnits || 0);
  return raw.map((r, idx) => {
    const fees = (r.fees || 0) + (idx === raw.length - 1 ? fee : 0);
    return {
      instalmentNumber: r.instalmentNumber,
      dueDate: r.dueDate,
      openingPrincipal: r.openingPrincipal,
      principalDue: r.principalDue,
      interestDue: r.interestDue,
      fees,
      totalDue: r.principalDue + r.interestDue + fees,
      status: "scheduled"
    };
  });
}

/** Sum posted repayment allocations (payments minus reversals). */
function repaymentTotals(repayments) {
  const totals = { penalties: 0, fees: 0, interest: 0, principal: 0, overpayment: 0, paymentCount: 0, reversalCount: 0 };
  for (const r of repayments || []) {
    if (r.status && r.status !== "posted") continue;
    const alloc = r.allocations || {};
    const sign = r.type === "reversal" ? -1 : 1;
    for (const bucket of BUCKETS) totals[bucket] += sign * Math.round(Number(alloc[bucket]) || 0);
    totals.overpayment += sign * Math.round(Number(r.overpaymentUnits) || 0);
    if (r.type === "reversal") totals.reversalCount++;
    else totals.paymentCount++;
  }
  return totals;
}

/** Derive outstanding amounts and per-instalment paid amounts from posted records. */
function computeLoanPosition(schedule, repayments, { penaltiesUnits = 0 } = {}) {
  const rows = (schedule || []).slice().sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)) || a.instalmentNumber - b.instalmentNumber);
  const scheduled = rows.reduce((acc, r) => {
    acc.principal += r.principalDue;
    acc.interest += r.interestDue;
    acc.fees += r.fees || 0;
    acc.total += r.totalDue;
    return acc;
  }, { principal: 0, interest: 0, fees: 0, total: 0 });
  const paid = repaymentTotals(repayments);
  const penalties = roundUgx(penaltiesUnits || 0);
  const outstanding = {
    penalties: Math.max(0, penalties - paid.penalties),
    fees: Math.max(0, scheduled.fees - paid.fees),
    interest: Math.max(0, scheduled.interest - paid.interest),
    principal: Math.max(0, scheduled.principal - paid.principal)
  };
  outstanding.totalUnits = outstanding.penalties + outstanding.fees + outstanding.interest + outstanding.principal;
  const overpaymentUnits = Math.max(0, paid.overpayment);

  // Attribute posted bucket payments to scheduled instalments in due-date order.
  const byInstalment = new Map(rows.map(r => [r.instalmentNumber, { principal: 0, interest: 0, fees: 0 }]));
  for (const r of repayments || []) {
    if (r.status && r.status !== "posted") continue;
    const sign = r.type === "reversal" ? -1 : 1;
    for (const applied of r.appliedToInstalments || []) {
      const row = byInstalment.get(applied.instalmentNumber);
      if (!row) continue;
      for (const bucket of ["principal", "interest", "fees"]) {
        row[bucket] += sign * Math.round(Number(applied[bucket]) || 0);
      }
    }
  }
  const instalments = rows.map(r => {
    const p = byInstalment.get(r.instalmentNumber);
    const amountPaid = p.principal + p.interest + p.fees;
    return {
      ...r,
      principalApplied: p.principal,
      interestApplied: p.interest,
      feesApplied: p.fees,
      amountPaid,
      outstandingUnits: Math.max(0, r.totalDue - amountPaid),
      status: amountPaid >= r.totalDue && r.totalDue > 0 ? "paid" : (amountPaid > 0 ? "partial" : "scheduled")
    };
  });
  return { scheduled, paid, outstanding, overpaymentUnits, instalments, instalmentCount: rows.length };
}

/** Compute arrears from past-due instalments as of a YYYY-MM-DD date. */
function computeArrears(instalments, asOfDate) {
  let arrearsUnits = 0;
  let overdueInstalments = 0;
  let oldestDueDate = "";
  for (const row of instalments || []) {
    if (row.dueDate < asOfDate && row.outstandingUnits > 0) {
      arrearsUnits += row.outstandingUnits;
      overdueInstalments++;
      if (!oldestDueDate || row.dueDate < oldestDueDate) oldestDueDate = row.dueDate;
    }
  }
  const daysOverdue = oldestDueDate
    ? Math.max(0, Math.round((new Date(asOfDate + "T00:00:00Z") - new Date(oldestDueDate + "T00:00:00Z")) / 86400000))
    : 0;
  return { arrearsUnits, overdueInstalments, oldestDueDate, daysOverdue };
}

/** Allocate an incoming payment across outstanding buckets and due instalments. */
function allocateRepayment(amountUnits, position, order = ["penalties", "fees", "interest", "principal"]) {
  const allocation = allocatePayment(amountUnits, position.outstanding, order);
  const appliedToInstalments = [];
  let remainingByBucket = { ...allocation };
  for (const row of position.instalments) {
    if (remainingByBucket.overpayment <= 0 && !["penalties", "fees", "interest", "principal"].some(b => remainingByBucket[b] > 0)) break;
    const entry = { instalmentNumber: row.instalmentNumber, principal: 0, interest: 0, fees: 0 };
    for (const bucket of ["penalties", "fees", "interest", "principal"]) {
      if (bucket === "penalties" || remainingByBucket[bucket] <= 0) continue;
      const due = Math.max(0, bucket === "fees" ? (row.fees || 0) - (row.feesApplied || 0)
        : bucket === "interest" ? row.interestDue - (row.interestApplied || 0)
          : row.principalDue - (row.principalApplied || 0));
      // Track cumulative applied per bucket per instalment via the position's instalment rows.
      const applied = Math.min(remainingByBucket[bucket], due);
      if (applied > 0) {
        entry[bucket] = applied;
        remainingByBucket[bucket] -= applied;
      }
    }
    if (entry.principal || entry.interest || entry.fees) appliedToInstalments.push(entry);
  }
  return { allocations: allocation, appliedToInstalments };
}

module.exports = {
  INTEREST_METHODS, REPAYMENT_FREQUENCIES, BUCKETS,
  buildSchedule, buildMonthlySchedule, repaymentTotals, computeLoanPosition,
  computeArrears, allocateRepayment
};
