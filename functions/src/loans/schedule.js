"use strict";

/**
 * Shared immutable schedule construction for individual and group lending.
 * All monetary values are integer UGX whole shillings.
 */
const { buildSchedule, buildMonthlySchedule } = require("./calculations");

function scheduleForTerms({
  principalUnits, annualRateBps, termMonths, interestMethod,
  repaymentFrequency, startDate, processingFeeUnits = 0
}) {
  if (repaymentFrequency === "monthly") {
    return buildMonthlySchedule({ principalUnits, annualRateBps, termMonths, interestMethod, startDate, processingFeeUnits });
  }
  return buildSchedule({
    principalUnits, annualRateBps, termMonths, interestMethod, repaymentFrequency,
    startDate, processingFeeUnits
  });
}

function scheduleTotals(rows) {
  return (rows || []).reduce((acc, r) => {
    acc.principal += r.principalDue;
    acc.interest += r.interestDue;
    acc.fees += r.fees || 0;
    acc.total += r.totalDue;
    return acc;
  }, { principal: 0, interest: 0, fees: 0, total: 0 });
}

module.exports = { scheduleForTerms, scheduleTotals };
