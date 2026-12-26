#!/usr/bin/env node
/**
 * Ocson — owner-run, read-only Firestore + Storage metadata backup.
 *
 * Prerequisites:
 *   - Node.js 20+, `npm install` inside `functions/`
 *   - Service account key stored OUTSIDE the repository, referenced via
 *     GOOGLE_APPLICATION_CREDENTIALS (never commit the key file).
 *   - OCSON_BACKUP_DIR pointing to a secure location OUTSIDE the repository.
 *
 * Example (PowerShell):
 *   $env:GOOGLE_APPLICATION_CREDENTIALS="C:\secure\ocson-sa.json"
 *   $env:OCSON_BACKUP_DIR="C:\secure\ocson-backups"
 *   node scripts/backup-firestore.js
 *
 * Output: one NDJSON file per Firestore collection, a Storage object metadata
 * listing, and a SHA-256 manifest. Backup files contain confidential data and
 * must be encrypted and access-controlled by the organisation.
 *
 * This script never writes to Firestore or Storage. Restores are a separate,
 * manual, audited operation performed by an authorised administrator.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { initializeApp } = require(path.resolve(__dirname, "../functions/node_modules/firebase-admin/app"));
const { getFirestore } = require(path.resolve(__dirname, "../functions/node_modules/firebase-admin/firestore"));
const { getStorage } = require(path.resolve(__dirname, "../functions/node_modules/firebase-admin/storage"));

const PROJECT_ROOT = path.resolve(__dirname, "..");

function serialise(value) {
  if (value && typeof value.toDate === "function") return value.toDate().toISOString();
  if (value && typeof value.toMillis === "function") return new Date(value.toMillis()).toISOString();
  if (value && typeof value.path === "string" && typeof value.id === "string") return value.path;
  if (Array.isArray(value)) return value.map(serialise);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, serialise(v)]));
  }
  return value;
}

async function main() {
  const backupDir = (process.env.OCSON_BACKUP_DIR || "").trim();
  if (!backupDir) throw new Error("Set OCSON_BACKUP_DIR to a secure directory outside the repository.");
  const resolved = path.resolve(backupDir);
  if (resolved === PROJECT_ROOT || resolved.startsWith(PROJECT_ROOT + path.sep)) {
    throw new Error("OCSON_BACKUP_DIR must be outside the Ocson project directory to avoid accidental publication.");
  }
  fs.mkdirSync(resolved, { recursive: true, mode: 0o700 });

  initializeApp();
  const db = getFirestore();
  const bucket = getStorage().bucket();
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const target = path.join(resolved, `ocson-backup-${stamp}`);
  fs.mkdirSync(target, { recursive: true, mode: 0o700 });

  const collections = await db.listCollections();
  const manifest = {
    application: "Ocson",
    createdAt: new Date().toISOString(),
    collections: [],
    storageObjects: 0,
    files: []
  };

  for (const collection of collections) {
    const snapshot = await collection.get();
    const file = `${collection.id}.ndjson`;
    const lines = snapshot.docs.map(doc => JSON.stringify({ id: doc.id, data: serialise(doc.data()) }));
    fs.writeFileSync(path.join(target, file), lines.join("\n") + (lines.length ? "\n" : ""), { mode: 0o600 });
    manifest.collections.push({ name: collection.id, documents: snapshot.size });
    manifest.files.push(file);
  }

  const [objects] = await bucket.getFiles();
  const storageFile = "storage-metadata.ndjson";
  fs.writeFileSync(path.join(target, storageFile),
    objects.map(f => JSON.stringify({
      name: f.name,
      size: f.metadata && f.metadata.size,
      contentType: f.metadata && f.metadata.contentType,
      updated: f.metadata && f.metadata.updated,
      generation: f.metadata && f.metadata.generation
    })).join("\n") + (objects.length ? "\n" : ""), { mode: 0o600 });
  manifest.storageObjects = objects.length;
  manifest.files.push(storageFile);

  for (const file of manifest.files) {
    const bytes = fs.readFileSync(path.join(target, file));
    manifest[`sha256:${file}`] = crypto.createHash("sha256").update(bytes).digest("hex");
  }
  fs.writeFileSync(path.join(target, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", { mode: 0o600 });
  console.log(`Ocson backup complete: ${target} (${manifest.collections.length} collections, ${manifest.storageObjects} storage objects).`);
}

main().catch(err => { console.error("Backup failed:", err.message); process.exitCode = 1; });
