"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const Module = require("node:module");

const ROOT = path.resolve(__dirname, "..");

/** In-memory Firestore/Storage double used to smoke-test callable handlers for runtime faults. */
function fakeBackend() {
  const store = new Map();
  let autoId = 0;
  const now = new Date("2026-12-25T10:00:00.000Z");
  const stamp = () => ({
    toDate: () => now,
    toMillis: () => now.getTime(),
    toISOString: () => now.toISOString()
  });
  const isSentinel = v => v && typeof v === "object" && v.__sentinel === true;
  const materialise = value => isSentinel(value) ? stamp() : value;
  const docData = (collectionName, id) => {
    const key = `${collectionName}/${id}`;
    return store.has(key) ? { ...store.get(key) } : undefined;
  };
  const writeDoc = (collectionName, id, data, options = {}) => {
    const key = `${collectionName}/${id}`;
    const next = {};
    for (const [k, v] of Object.entries(data)) next[k] = materialise(v);
    store.set(key, options.merge ? { ...(store.get(key) || {}), ...next } : next);
  };
  const makeDoc = (collectionName, id) => ({
    id,
    path: `${collectionName}/${id}`,
    get: async () => ({ id, exists: store.has(`${collectionName}/${id}`), data: () => docData(collectionName, id) }),
    set: async (data, options) => writeDoc(collectionName, id, data, options),
    update: async data => {
      const key = `${collectionName}/${id}`;
      if (!store.has(key)) throw new Error(`not-found: Missing document ${key}`);
      writeDoc(collectionName, id, data, { merge: true });
    },
    delete: async () => { store.delete(`${collectionName}/${id}`); }
  });
  const makeQuery = (collectionName, clauses = []) => ({
    where: (field, op, value) => makeQuery(collectionName, [...clauses, { type: "where", field, op, value }]),
    orderBy: (field, direction = "asc") => makeQuery(collectionName, [...clauses, { type: "orderBy", field, direction }]),
    limit: n => makeQuery(collectionName, [...clauses, { type: "limit", n }]),
    startAt: (...values) => makeQuery(collectionName, [...clauses, { type: "startAt", values }]),
    endAt: (...values) => makeQuery(collectionName, [...clauses, { type: "endAt", values }]),
    get: async () => {
      let docs = [...store.entries()]
        .filter(([key]) => key.startsWith(`${collectionName}/`) && !key.slice(collectionName.length + 1).includes("/"))
        .map(([key, data]) => ({ id: key.slice(collectionName.length + 1), data: () => ({ ...data }) }));
      for (const c of clauses) {
        if (c.type === "where") {
          docs = docs.filter(d => {
            const actual = d.data()[c.field];
            if (c.op === "==") return actual === c.value;
            if (c.op === "!=") return actual !== c.value;
            if (c.op === "in") return Array.isArray(c.value) && c.value.includes(actual);
            if (c.op === ">=") return actual != null && actual >= c.value;
            if (c.op === "<=") return actual != null && actual <= c.value;
            if (c.op === ">") return actual != null && actual > c.value;
            if (c.op === "<") return actual != null && actual < c.value;
            return true;
          });
        } else if (c.type === "orderBy") {
          docs.sort((a, b) => {
            const x = a.data()[c.field], y = b.data()[c.field];
            const cmp = x === y ? 0 : (x == null ? -1 : y == null ? 1 : String(x).localeCompare(String(y)));
            return c.direction === "desc" ? -cmp : cmp;
          });
        } else if (c.type === "limit") {
          docs = docs.slice(0, c.n);
        } else if (c.type === "endAt") {
          const bound = String(c.values[0] ?? "");
          docs = docs.filter(d => String(d.data()[clauses.find(k => k.type === "orderBy")?.field] ?? "") <= bound);
        }
      }
      return { docs, empty: docs.length === 0, size: docs.length };
    }
  });
  const db = {
    collection: name => ({
      ...makeQuery(name),
      doc: id => makeDoc(name, id || `auto-${++autoId}`),
      add: async data => {
        const id = `auto-${++autoId}`;
        writeDoc(name, id, data);
        return { id };
      }
    }),
    runTransaction: async fn => {
      const tx = {
        get: ref => ref.get(),
        set: (ref, data, options) => ref.set(data, options),
        update: (ref, data) => ref.update(data),
        delete: ref => ref.delete()
      };
      return fn(tx);
    }
  };
  const storage = {
    getStorage: () => ({
      bucket: () => ({
        file: () => ({
          exists: async () => [true],
          getSignedUrl: async () => ["https://storage.example.test/signed"],
          delete: async () => []
        })
      })
    })
  };
  return { db, storage, stamp, store };
}

const DOMAIN_ERRORS = /^(unauthenticated|permission-denied|invalid-argument|not-found|already-exists|failed-precondition|resource-exhausted|deadline-exceeded|aborted|unavailable|internal):/;

test("all 122 callable handlers execute against in-memory backend without runtime ReferenceErrors", async () => {
  const { db, storage } = fakeBackend();
  const fakeFirestore = {
    getFirestore: () => db,
    FieldValue: {
      serverTimestamp: () => ({ __sentinel: "serverTimestamp" }),
      increment: n => ({ __sentinel: "increment", n }),
      arrayUnion: (...v) => ({ __sentinel: "arrayUnion", v }),
      delete: () => ({ __sentinel: "delete" })
    },
    Timestamp: {
      fromMillis: ms => ({ toDate: () => new Date(ms), toMillis: () => ms }),
      fromDate: d => ({ toDate: () => d, toMillis: () => d.getTime() }),
      now: () => ({ toDate: () => new Date(), toMillis: () => Date.now() })
    }
  };
  const silentLogger = { warn() {}, error() {}, info() {}, debug() {}, log() {} };
  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === "firebase-admin/firestore") return fakeFirestore;
    if (request === "firebase-admin/storage") return storage;
    if (request === "firebase-functions/logger") return silentLogger;
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    // Ensure every Ocson backend module uses the fake Admin SDK.
    for (const key of Object.keys(require.cache)) {
      if (key.startsWith(path.join(ROOT, "functions", "src"))) delete require.cache[key];
    }
    const entry = require("../functions/src/index.js");
    await db.collection("users").doc("qa-admin").set({
      active: true, role: "super_admin", email: "qa@ocson.local", firstName: "QA", lastName: "Admin"
    });
    await db.collection("organisation_profile").doc("public").set({ name: "Ocson", currency: "UGX" });
    await db.collection("system_settings").doc("general").set({ timezone: "Africa/Kampala" });

    const names = Object.keys(entry);
    assert.equal(names.length, 122);
    const unexpected = [];
    for (const name of names) {
      assert.equal(typeof entry[name], "function", `${name} must be a callable function`);
      assert.equal(typeof entry[name].run, "function", `${name} must expose callable .run()`);
      try {
        await entry[name].run({ auth: { uid: "qa-admin", email: "qa@ocson.local" }, data: {} });
      } catch (err) {
        const msg = String(err && err.message || err);
        const expectedUnconfigured = /Bootstrap secret is not configured|Transactional email provider is not configured|googleDocs\.configured|Google Docs/i.test(msg);
        if (err instanceof ReferenceError || /is not defined|Cannot read properties of undefined|Cannot read property/.test(msg)
          || (!DOMAIN_ERRORS.test(msg) && !expectedUnconfigured && !/Document reference|not found|does not exist/i.test(msg))) {
          unexpected.push(`${name}: ${msg}`);
        }
      }
    }
    assert.deepEqual(unexpected, [], `Unexpected runtime faults in callables:\n${unexpected.join("\n")}`);
  } finally {
    Module._load = originalLoad;
    for (const key of Object.keys(require.cache)) {
      if (key.startsWith(path.join(ROOT, "functions", "src"))) delete require.cache[key];
    }
  }
});
