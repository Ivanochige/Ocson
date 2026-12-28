"use strict";

const logger = require("firebase-functions/logger");
const { getFirestore } = require("firebase-admin/firestore");
const { hasPermission, getUserContext } = require("../permissions");

class AppError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function requireAuth(request) {
  if (!request.auth || !request.auth.uid) {
    throw new AppError("unauthenticated", "Authentication is required.", 401);
  }
  return request.auth.uid;
}

function requirePermission(context, permission) {
  if (!hasPermission(context, permission)) {
    throw new AppError("permission-denied", `Permission '${permission}' is required.`, 403);
  }
}

function cleanString(value, maxLength = 500, field = "value") {
  const text = String(value == null ? "" : value).trim();
  if (text.length > maxLength) throw new AppError("invalid-argument", `${field} exceeds ${maxLength} characters.`);
  // Strip control characters except common whitespace.
  return text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
}

function getClientIp(request) {
  const raw = request.rawRequest || {};
  const forwarded = raw.headers && raw.headers["x-forwarded-for"];
  if (forwarded) return String(forwarded).split(",")[0].trim();
  return raw.ip || raw.socket?.remoteAddress || "";
}

/**
 * Standardised callable wrapper: auth validation, server-side RBAC,
 * structured error mapping and audit-ready context.
 */
function onAuthorisedCall(handler, options = {}) {
  return async request => {
    try {
      const uid = requireAuth(request);
      const context = await getUserContext(uid, request.auth);
      if (context.active === false) {
        throw new AppError("permission-denied", "Account is deactivated.", 403);
      }
      if (options.permission) requirePermission(context, options.permission);
      return await handler(request.data || {}, context, request);
    } catch (err) {
      if (err instanceof AppError) {
        logger.warn("Ocson request rejected:", err.code, err.message);
        throw new Error(`${err.code}: ${err.message}`);
      }
      logger.error("Ocson request failed:", err);
      throw new Error(err.message && !/internal/i.test(err.message)
        ? err.message
        : "internal: An unexpected server error occurred.");
    }
  };
}

function serverTimestamp() {
  return require("firebase-admin/firestore").FieldValue.serverTimestamp();
}

function isoNow() { return new Date().toISOString(); }

async function audit(entry) {
  const db = getFirestore();
  const payload = {
    ...entry,
    createdAt: serverTimestamp(),
    createdAtIso: isoNow()
  };
  await db.collection("audit_logs").add(payload);
}

module.exports = {
  AppError, requireAuth, requirePermission, cleanString, getClientIp,
  onAuthorisedCall, serverTimestamp, isoNow, audit
};
