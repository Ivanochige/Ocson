"use strict";

/**
 * Ocson — pure group-lending allocation and derived position calculations.
 * Every allocation uses the largest-remainder (Hamilton) method so integer UGX
 * shares always sum exactly to the approved or requested total.
 */

function allocateProportionally(totalUnits, entries) {
  const total = Math.round(Number(totalUnits) || 0);
  if (!Number.isSafeInteger(total) || total < 0) throw new Error("Invalid allocation total.");
  const items = (entries || []).map(e => ({
    ...e,
    weight: Math.max(0, Math.round(Number(e.weight == null ? e.units : e.weight) || 0))
  }));
  if (!items.length) return [];
  const weightSum = items.reduce((s, e) => s + e.weight, 0);
  if (weightSum <= 0) throw new Error("Allocation weights must include at least one positive share.");

  const exact = items.map(e => total * e.weight / weightSum);
  const floors = exact.map(Math.floor);
  const remainder = total - floors.reduce((s, n) => s + n, 0);
  const order = exact
    .map((v, i) => ({ i, frac: v - floors[i] }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (let k = 0; k < remainder; k++) floors[order[k % order.length].i] += 1;

  return items.map((e, i) => ({
    customerId: e.customerId,
    weight: e.weight,
    units: floors[i]
  }));
}

/** Split a total fee proportionally across member principal shares, summing exactly. */
function allocateFee(totalFeeUnits, allocations) {
  return allocateProportionally(totalFeeUnits, allocations.map(a => ({ customerId: a.customerId, weight: a.principalUnits })));
}

/** Derive member-level and group-level savings balances from immutable postings. */
function deriveContributionBalances(postings) {
  const byMember = new Map();
  let groupBalance = 0;
  for (const p of postings || []) {
    if (p.status && p.status !== "posted") continue;
    const amount = p.deltaUnits !== undefined
      ? Math.round(Number(p.deltaUnits) || 0)
      : Math.round(Number(p.amountUnits) || 0) * (p.type === "deposit" ? 1 : -1);
    groupBalance += amount;
    if (p.customerId) {
      byMember.set(p.customerId, (byMember.get(p.customerId) || 0) + amount);
    }
  }
  return {
    groupBalanceUnits: Math.max(0, groupBalance),
    memberBalances: Object.fromEntries([...byMember.entries()].map(([id, v]) => [id, Math.max(0, v)]))
  };
}

/** Aggregate group loan allocations with live derived loan positions. */
function deriveGroupLoanPosition(allocations, loansById = {}) {
  const rows = (allocations || []).map(a => {
    const loan = loansById[a.loanId] || {};
    return {
      ...a,
      derivedOutstandingUnits: loan.derivedOutstandingUnits || 0,
      derivedArrearsUnits: loan.derivedArrearsUnits || 0,
      outstandingUnits: loan.derivedOutstandingUnits || 0,
      arrearsUnits: loan.derivedArrearsUnits || 0,
      overpaymentUnits: loan.derivedOverpaymentUnits || 0,
      loanStatus: loan.status || ""
    };
  });
  return {
    rows,
    principalUnits: rows.reduce((s, r) => s + (r.principalUnits || 0), 0),
    scheduledTotalUnits: rows.reduce((s, r) => s + (r.scheduledTotalUnits || 0), 0),
    outstandingUnits: rows.reduce((s, r) => s + r.outstandingUnits, 0),
    arrearsUnits: rows.reduce((s, r) => s + r.arrearsUnits, 0),
    overpaymentUnits: rows.reduce((s, r) => s + r.overpaymentUnits, 0),
    activeCount: rows.filter(r => r.loanStatus === "active").length
  };
}

module.exports = {
  allocateProportionally, allocateFee, deriveContributionBalances, deriveGroupLoanPosition
};
