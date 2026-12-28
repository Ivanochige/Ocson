"use strict";

/**
 * Ocson — atomic double-entry journal and central transaction register writer.
 * Callers must complete all transaction reads before invoking writeJournalInTx,
 * because it reserves sequential references using reserveNumbers.
 */
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { reserveNumbers } = require("../utilities/numbering");
const { normaliseJournalLines } = require("./ledger");

const db = getFirestore();

async function writeJournalInTx(tx, {
  lines, postingDate, description = "", type = "journal",
  reversalOf = "", reversalReason = "", relatedType = "", relatedId = "",
  idempotencyKey = "", context, reservedRefs = null
}) {
  const normalised = normaliseJournalLines(lines);
  const [[journalRef], txnRefs] = reservedRefs || await reserveNumbers(tx, [
    { seriesId: "journal_entry", prefix: "JE", width: 6 },
    { seriesId: "transactions", prefix: "TXN", width: 6, count: normalised.length }
  ]);
  const now = FieldValue.serverTimestamp();
  const debitUnits = normalised.reduce((s, l) => s + l.debitUnits, 0);
  const creditUnits = normalised.reduce((s, l) => s + l.creditUnits, 0);
  const entryData = {
    reference: journalRef, postingDate, description, type,
    reversalOf, reversalReason, relatedType, relatedId, idempotencyKey,
    debitUnits, creditUnits, currency: "UGX", status: "posted",
    createdBy: context.uid, createdAt: now, postedAt: now, postedDate: postingDate
  };
  tx.set(db.collection("journal_entries").doc(journalRef), entryData);
  const postedLines = [];
  for (let i = 0; i < normalised.length; i++) {
    const line = normalised[i];
    const lineId = `${journalRef}-${String(i + 1).padStart(3, "0")}`;
    const lineData = {
      journalEntryId: journalRef, lineNumber: i + 1,
      accountId: line.accountId, debitUnits: line.debitUnits, creditUnits: line.creditUnits,
      memo: line.memo || description, postingDate, type, status: "posted",
      relatedType, relatedId, createdBy: context.uid, createdAt: now
    };
    tx.set(db.collection("journal_lines").doc(lineId), lineData);
    const direction = line.debitUnits > 0 ? "debit" : "credit";
    tx.set(db.collection("transactions").doc(txnRefs[i]), {
      reference: txnRefs[i], journalEntryId: journalRef, journalLineId: lineId,
      accountId: line.accountId, direction, amountUnits: line.debitUnits || line.creditUnits,
      postingDate, postedDate: postingDate, description: line.memo || description,
      type, currency: "UGX", relatedType, relatedId,
      reversalOf, status: "posted", createdBy: context.uid,
      createdAt: now, postedAt: now
    });
    postedLines.push({ journalLineId: lineId, ...lineData });
  }
  return { journalEntryId: journalRef, reference: journalRef, debitUnits, creditUnits, lines: postedLines };
}

module.exports = { writeJournalInTx };
