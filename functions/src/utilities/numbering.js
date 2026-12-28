"use strict";

const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { TIMEZONE } = require("../config");

const YEAR_FMT = new Intl.DateTimeFormat("en-CA", { timeZone: TIMEZONE, year: "numeric" });

/**
 * Atomic sequential reference generation using a Firestore transaction.
 * Series documents are partitioned by year to avoid rollover collisions.
 * All reads are performed before all writes to satisfy Firestore transaction rules.
 */
async function reserveNumbers(tx, specs) {
  const db = getFirestore();
  const year = YEAR_FMT.format(new Date());
  const entries = specs.map(({ seriesId, prefix, width = 5, count = 1 }) => ({
    seriesId, prefix, width, count,
    ref: db.collection("numbering_series").doc(`${seriesId}-${year}`)
  }));
  const snaps = await Promise.all(entries.map(e => tx.get(e.ref)));
  const allocations = entries.map((e, i) => {
    const snap = snaps[i];
    const start = (snap.exists ? Number(snap.data().lastNumber || 0) : 0) + 1;
    tx.set(e.ref, {
      seriesId: e.seriesId, prefix: e.prefix, year, lastNumber: start + e.count - 1,
      updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });
    return Array.from({ length: e.count }, (_, k) =>
      `${e.prefix}-${year}-${String(start + k).padStart(e.width, "0")}`);
  });
  return allocations;
}

async function allocateNumber(tx, seriesId, prefix, width = 5) {
  return (await reserveNumbers(tx, [{ seriesId, prefix, width }]))[0][0];
}

async function allocateNumbers(tx, seriesId, prefix, width = 5, count = 1) {
  return (await reserveNumbers(tx, [{ seriesId, prefix, width, count }]))[0];
}

async function nextNumber(seriesId, prefix, width = 5) {
  const db = getFirestore();
  return db.runTransaction(tx => allocateNumber(tx, seriesId, prefix, width));
}

module.exports = { nextNumber, allocateNumber, allocateNumbers, reserveNumbers };
