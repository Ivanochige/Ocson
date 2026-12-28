"use strict";

/**
 * Pure savings balance and interest calculations.
 * Balances are always derived from posted transactions; no mutable balance field
 * is stored on savings accounts.
 */

const SIGNED_TYPES = { deposit: 1, interest: 1, withdrawal: -1, fee: -1 };
const POSTING_TYPES = ["deposit", "withdrawal", "interest", "fee"];

function signedAmount(txn) {
  if (txn.status && txn.status !== "posted") return 0;
  const sign = txn.reversalOf ? -SIGNED_TYPES[txn.type] : (SIGNED_TYPES[txn.type] || 0);
  return sign * Math.round(Number(txn.amountUnits) || 0);
}

function computeSavingsBalance(transactions) {
  let balanceUnits = 0;
  const totals = {
    depositsUnits: 0, withdrawalsUnits: 0, interestUnits: 0, feesUnits: 0, reversalsUnits: 0
  };
  for (const txn of transactions || []) {
    const amount = Math.round(Number(txn.amountUnits) || 0);
    if (txn.status && txn.status !== "posted") continue;
    if (!POSTING_TYPES.includes(txn.type)) continue;
    balanceUnits += signedAmount(txn);
    if (txn.reversalOf) {
      totals.reversalsUnits += amount;
    } else if (txn.type === "deposit") totals.depositsUnits += amount;
    else if (txn.type === "withdrawal") totals.withdrawalsUnits += amount;
    else if (txn.type === "interest") totals.interestUnits += amount;
    else if (txn.type === "fee") totals.feesUnits += amount;
  }
  return { balanceUnits, ...totals };
}

/**
 * Simple interest for a period using posted balance and annual rate in basis points.
 * 100 bps = 1% per annum; year basis 365 days. Result is integer UGX.
 */
function interestForPeriod(balanceUnits, annualRateBps, days) {
  if (balanceUnits <= 0 || annualRateBps <= 0 || days <= 0) return 0;
  return Math.round((balanceUnits * annualRateBps * days) / (10000 * 365));
}

/** Statement rows with running balance in chronological order. */
function statementRows(transactions, openingBalanceUnits = 0) {
  const sorted = [...(transactions || [])]
    .filter(t => !t.status || t.status === "posted")
    .sort((a, b) => String(a.postedAtIso || a.postedAt || "").localeCompare(String(b.postedAtIso || b.postedAt || "")));
  let running = openingBalanceUnits;
  return sorted.map(t => {
    const signed = signedAmount(t);
    running += signed;
    return {
      transactionId: t.transactionId || t.id || "",
      reference: t.reference || t.transactionId || t.id || "",
      date: t.valueDate || t.postedDate || (t.postedAtIso ? t.postedAtIso.slice(0, 10) : ""),
      type: t.type,
      description: t.notes || t.description || "",
      paymentMethod: t.paymentMethod || "",
      amountUnits: signed,
      balanceUnits: running,
      reversalOf: t.reversalOf || "",
      status: t.status || "posted"
    };
  });
}

module.exports = { SIGNED_TYPES, POSTING_TYPES, signedAmount, computeSavingsBalance, interestForPeriod, statementRows };
