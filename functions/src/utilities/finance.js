"use strict";

/**
 * Ocson — authoritative financial calculation primitives.
 *
 * Monetary representation: integer UGX whole shillings (UGX has no circulating
 * sub-unit). `toAmountUnits` applies controlled half-up rounding to whole UGX.
 * Floating-point arithmetic is confined to interest computations with explicit
 * rounding at each posting boundary.
 */

const AMOUNT_SCALE = 1;

function toAmountUnits(value) {
  const num = Number(String(value == null ? "" : value).replace(/,/g, "").trim());
  if (!Number.isFinite(num)) throw new Error("Invalid monetary amount.");
  return Math.round(num * AMOUNT_SCALE) / AMOUNT_SCALE;
}

function roundUgx(value) {
  return Math.round(Number(value) || 0);
}

/**
 * Flat interest: Interest = Principal * annualRate * termYears.
 * ratePercent is expressed as an annual percentage (e.g. 12 for 12% p.a.).
 */
function flatInterest(principalUnits, annualRatePercent, termMonths) {
  const p = toAmountUnits(principalUnits);
  const r = Number(annualRatePercent) || 0;
  const t = Number(termMonths) || 0;
  if (p < 0 || r < 0 || t <= 0) throw new Error("Invalid flat interest parameters.");
  return roundUgx(p * (r / 100) * (t / 12));
}

/**
 * Reducing-balance instalment (annuity):
 * P * i * (1 + i)^n / ((1 + i)^n - 1), where i = annualRate / 12 / 100.
 * Returns 0 for 0% interest.
 */
function reducingBalanceInstalment(principalUnits, annualRatePercent, termMonths) {
  const p = toAmountUnits(principalUnits);
  const n = Math.round(Number(termMonths) || 0);
  const i = (Number(annualRatePercent) || 0) / 1200;
  if (p < 0 || n <= 0 || i < 0) throw new Error("Invalid reducing balance parameters.");
  if (i === 0) return roundUgx(p / n);
  const factor = Math.pow(1 + i, n);
  return roundUgx(p * i * factor / (factor - 1));
}

/**
 * Generate a reducing-balance repayment schedule with integer UGX rounding.
 * The final instalment absorbs accumulated rounding differences so that total
 * principal repaid equals the exact principal.
 */
function reducingBalanceSchedule({ principalUnits, annualRatePercent, termMonths, startDate, frequency = "monthly" }) {
  const principal = toAmountUnits(principalUnits);
  const months = Math.round(Number(termMonths) || 0);
  const instalment = reducingBalanceInstalment(principal, annualRatePercent, months);
  const monthlyRate = (Number(annualRatePercent) || 0) / 1200;
  const stepMonths = frequency === "weekly" ? 0.25 : frequency === "biweekly" ? 0.5 : 1;
  const base = startDate ? new Date(startDate) : new Date();
  let balance = principal;
  const rows = [];

  for (let k = 1; k <= months; k++) {
    const opening = balance;
    const interest = roundUgx(opening * monthlyRate);
    let principalDue = instalment - interest;
    let totalDue = instalment;
    if (k === months || principalDue >= opening) {
      principalDue = opening;
      totalDue = principalDue + interest;
    }
    balance = Math.max(0, opening - principalDue);
    const due = new Date(base);
    due.setUTCMonth(due.getUTCMonth() + Math.round(k * stepMonths));
    rows.push({
      instalmentNumber: k,
      dueDate: due.toISOString().slice(0, 10),
      openingPrincipal: opening,
      principalDue,
      interestDue: interest,
      fees: 0,
      totalDue,
      amountPaid: 0,
      outstanding: balance,
      status: "pending"
    });
  }
  return rows;
}

/**
 * Flat-interest schedule: equal principal + equal interest per instalment.
 */
function flatSchedule({ principalUnits, annualRatePercent, termMonths, startDate, frequency = "monthly" }) {
  const principal = toAmountUnits(principalUnits);
  const months = Math.round(Number(termMonths) || 0);
  const totalInterest = flatInterest(principal, annualRatePercent, months);
  const principalPer = roundUgx(principal / months);
  const interestPer = roundUgx(totalInterest / months);
  const stepMonths = frequency === "weekly" ? 0.25 : frequency === "biweekly" ? 0.5 : 1;
  const base = startDate ? new Date(startDate) : new Date();
  const rows = [];
  let balance = principal;

  for (let k = 1; k <= months; k++) {
    const opening = balance;
    let principalDue = k === months ? opening : Math.min(opening, principalPer);
    const interestDue = k === months
      ? Math.max(0, totalInterest - interestPer * (months - 1))
      : interestPer;
    balance = Math.max(0, opening - principalDue);
    const due = new Date(base);
    due.setUTCMonth(due.getUTCMonth() + Math.round(k * stepMonths));
    rows.push({
      instalmentNumber: k,
      dueDate: due.toISOString().slice(0, 10),
      openingPrincipal: opening,
      principalDue,
      interestDue,
      fees: 0,
      totalDue: principalDue + interestDue,
      amountPaid: 0,
      outstanding: balance,
      status: "pending"
    });
  }
  return rows;
}

/**
 * Configurable repayment allocation sequence (default: penalties, fees, interest, principal).
 * Returns integer allocations whose sum equals the payment (capped at outstanding).
 */
function allocatePayment(paymentUnits, outstanding, order = ["penalties", "fees", "interest", "principal"]) {
  let remaining = toAmountUnits(paymentUnits);
  const result = { penalties: 0, fees: 0, interest: 0, principal: 0, overpayment: 0 };
  for (const bucket of order) {
    if (remaining <= 0) break;
    const due = Math.max(0, toAmountUnits(outstanding[bucket] || 0));
    const applied = Math.min(remaining, due);
    result[bucket] = applied;
    remaining -= applied;
  }
  result.overpayment = remaining;
  return result;
}

module.exports = {
  AMOUNT_SCALE, toAmountUnits, roundUgx, flatInterest,
  reducingBalanceInstalment, reducingBalanceSchedule, flatSchedule, allocatePayment
};
