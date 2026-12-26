"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  toAmountUnits, roundUgx, flatInterest, reducingBalanceInstalment,
  reducingBalanceSchedule, flatSchedule, allocatePayment
} = require("../functions/src/utilities/finance");

test("UGX amounts use integer whole-shilling representation with controlled rounding", () => {
  assert.equal(toAmountUnits("120,500.4"), 120500);
  assert.equal(toAmountUnits("120,500.5"), 120501);
  assert.equal(roundUgx(1000.49), 1000);
  assert.throws(() => toAmountUnits("not-a-number"));
});

test("flat interest calculation", () => {
  // 1,000,000 UGX at 12% p.a. for 12 months = 120,000 UGX
  assert.equal(flatInterest(1000000, 12, 12), 120000);
  // 500,000 at 10% for 6 months = 25,000
  assert.equal(flatInterest(500000, 10, 6), 25000);
});

test("reducing balance instalment and schedule amortise to zero", () => {
  const p = 1000000, rate = 12, months = 12;
  const instalment = reducingBalanceInstalment(p, rate, months);
  assert.ok(instalment > 80000 && instalment < 95000);
  const schedule = reducingBalanceSchedule({ principalUnits: p, annualRatePercent: rate, termMonths: months });
  assert.equal(schedule.length, months);
  assert.equal(schedule[schedule.length - 1].outstanding, 0);
  const totalPrincipal = schedule.reduce((s, r) => s + r.principalDue, 0);
  assert.equal(totalPrincipal, p);
  const totalInterest = schedule.reduce((s, r) => s + r.interestDue, 0);
  assert.ok(totalInterest > 60000 && totalInterest < 70000);
});

test("flat schedule amortises exactly with integer UGX rounding", () => {
  const schedule = flatSchedule({ principalUnits: 1000000, annualRatePercent: 12, termMonths: 7 });
  assert.equal(schedule.length, 7);
  assert.equal(schedule.reduce((s, r) => s + r.principalDue, 0), 1000000);
  assert.equal(schedule[6].outstanding, 0);
  assert.equal(schedule.reduce((s, r) => s + r.interestDue, 0), 70000);
});

test("repayment allocation follows configurable priority order", () => {
  const allocation = allocatePayment(50000, { penalties: 5000, fees: 3000, interest: 12000, principal: 100000 });
  assert.deepEqual(allocation, { penalties: 5000, fees: 3000, interest: 12000, principal: 30000, overpayment: 0 });
  const principalFirst = allocatePayment(50000, { penalties: 5000, fees: 3000, interest: 12000, principal: 100000 }, ["principal", "interest", "fees", "penalties"]);
  assert.equal(principalFirst.principal, 50000);
  assert.equal(principalFirst.overpayment, 0);
});

test("overpayments are isolated rather than silently applied", () => {
  const allocation = allocatePayment(200000, { penalties: 0, fees: 0, interest: 5000, principal: 100000 });
  assert.equal(allocation.principal, 100000);
  assert.equal(allocation.overpayment, 95000);
});
