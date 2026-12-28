"use strict";

/**
 * Ocson — pure report aggregation and bounded CSV/PDF serialisation helpers.
 * All monetary figures are integer UGX whole shillings derived from posted
 * records only. No report invents or extrapolates financial figures.
 */

const AGING_BUCKETS = ["current", "1-30", "31-60", "61-90", "90+"];

function agingBucket(daysOverdue) {
  const d = Math.max(0, Math.round(Number(daysOverdue) || 0));
  if (d === 0) return "current";
  if (d <= 30) return "1-30";
  if (d <= 60) return "31-60";
  if (d <= 90) return "61-90";
  return "90+";
}

function sumUnits(rows, key) {
  return (rows || []).reduce((s, r) => s + (Math.round(Number(r[key]) || 0)), 0);
}

/** Collection rate in basis points (10000 = 100%); zero scheduled => null. */
function collectionRateBps(collectedUnits, scheduledUnits) {
  const scheduled = Math.round(Number(scheduledUnits) || 0);
  if (scheduled <= 0) return null;
  return Math.round((Math.round(Number(collectedUnits) || 0) / scheduled) * 10000);
}

function buildArrearsAging(rows) {
  const buckets = Object.fromEntries(AGING_BUCKETS.map(k => [k, { bucket: k, count: 0, arrearsUnits: 0 }]));
  for (const r of rows || []) {
    const b = buckets[agingBucket(r.daysOverdue)];
    b.count++;
    b.arrearsUnits += Math.round(Number(r.arrearsUnits) || 0);
  }
  return {
    buckets: AGING_BUCKETS.map(k => buckets[k]),
    totalArrearsUnits: sumUnits(rows, "arrearsUnits"),
    totalAccounts: (rows || []).length
  };
}

/** RFC 4180 CSV escaping with spreadsheet formula-injection guard. */
function csvCell(value) {
  if (value === null || value === undefined) return "";
  let text = String(value);
  if (/^[=+@]/.test(text) || (/^-/.test(text) && !/^-?\d+(\.\d+)?$/.test(text))) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function toCSV(columns, rows) {
  const header = (columns || []).map(c => csvCell(typeof c === "string" ? c : c.label)).join(",");
  const lines = (rows || []).map(r => (columns || []).map(c => {
    const key = typeof c === "string" ? c : c.key;
    return csvCell(r[key]);
  }).join(","));
  return [header, ...lines].join("\r\n") + "\r\n";
}

/** Bounded, plain-text row representation consumed by client-side PDF generation. */
function toPdfTable(title, columns, rows, { maxRows = 200 } = {}) {
  const cols = (columns || []).map(c => (typeof c === "string" ? { key: c, label: c } : c));
  const limited = (rows || []).slice(0, maxRows);
  return {
    title,
    headers: cols.map(c => c.label),
    rows: limited.map(r => cols.map(c => csvCell(r[c.key]).replace(/^'/, ""))),
    rowCount: (rows || []).length,
    truncated: (rows || []).length > limited.length
  };
}

module.exports = {
  AGING_BUCKETS, agingBucket, sumUnits, collectionRateBps,
  buildArrearsAging, csvCell, toCSV, toPdfTable
};
