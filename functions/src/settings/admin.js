"use strict";

/**
 * Ocson — System Settings, dynamic branding, roles/users and audit administration.
 * All writes are server-side, permission-checked and appended to the audit trail.
 * Currency (UGX), timezone (Africa/Kampala) and date format (DD/MM/YYYY) are
 * fixed invariants and cannot be altered through settings.
 */
const { onCall } = require("firebase-functions/v2/https");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { runtimeOptions, PERMISSIONS, DEFAULT_ROLES, CURRENCY, TIMEZONE, DATE_FORMAT } = require("../config");
const { onAuthorisedCall, cleanString, getClientIp, isoNow } = require("../utilities/http");
const { requiredString, optionalString, email, phone, enumValue } = require("../utilities/validation");
const { writeAudit } = require("../audit");
const { pickPublic } = require("./index");

const db = getFirestore();
const ROLE_ID = /^[a-z][a-z0-9_]{2,39}$/;
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const RESERVED_PERMISSIONS = ["manage_users", "change_settings"];
const SETTABLE_BRANCHES = ["active", "inactive"];

function isoOf(v) {
  if (!v) return null;
  return v.toDate ? v.toDate().toISOString() : (v instanceof Date ? v.toISOString() : v);
}

async function ensureLastSuperAdmin(uid, nextRole, nextActive) {
  const target = await db.collection("users").doc(uid).get();
  if (!target.exists) throw new Error("not-found: User record not found.");
  const current = target.data();
  if (current.role !== "super_admin" || current.active === false) return current;
  if (nextRole && nextRole !== "super_admin") {
    const supers = await db.collection("users").where("role", "==", "super_admin").where("active", "==", true).get();
    if (supers.size <= 1) throw new Error("failed-precondition: Cannot remove the last active Super Administrator.");
  }
  if (nextActive === false) {
    const supers = await db.collection("users").where("role", "==", "super_admin").where("active", "==", true).get();
    if (supers.size <= 1) throw new Error("failed-precondition: Cannot deactivate the last active Super Administrator.");
  }
  return current;
}

const getSystemSettings = onCall(runtimeOptions, onAuthorisedCall(async () => {
  const [profileDoc, generalDoc, rolesSnap, catalogDoc, branchesSnap, seriesSnap] = await Promise.all([
    db.collection("organisation_profile").doc("public").get(),
    db.collection("system_settings").doc("general").get(),
    db.collection("roles").get(),
    db.collection("permissions").doc("catalog").get(),
    db.collection("branches").limit(200).get(),
    db.collection("numbering_series").limit(200).get()
  ]);
  return {
    profile: pickPublic(profileDoc.exists ? profileDoc.data() : {}),
    general: {
      ...(generalDoc.exists ? generalDoc.data() : {}),
      applicationName: "Ocson", currency: CURRENCY, timezone: TIMEZONE, dateFormat: DATE_FORMAT
    },
    roles: rolesSnap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => a.id.localeCompare(b.id)),
    permissions: catalogDoc.exists ? catalogDoc.data().items || PERMISSIONS : PERMISSIONS,
    branches: branchesSnap.docs.map(d => ({ branchId: d.id, ...d.data() })).sort((a, b) => a.id.localeCompare(b.id)),
    numberingSeries: seriesSnap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => a.id.localeCompare(b.id)),
    generatedAt: isoNow()
  };
}, { permission: "change_settings" }));

const updateOrganisationBranding = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const patch = { updatedAt: FieldValue.serverTimestamp(), updatedBy: context.uid };
  const before = (await db.collection("organisation_profile").doc("public").get()).data() || {};
  if (data.displayName !== undefined) patch.displayName = requiredString(data.displayName, "Display name", 80);
  if (data.tagline !== undefined) patch.tagline = optionalString(data.tagline, "Tagline", 160);
  for (const key of ["primaryColor", "secondaryColor", "accentColor"]) {
    if (data[key] !== undefined) {
      const color = String(data[key] || "").trim();
      if (!HEX_COLOR.test(color)) throw new Error(`invalid-argument: ${key} must be a 6-digit hex colour.`);
      patch[key] = color;
    }
  }
  // Logos are uploaded exclusively via server-issued organisation-branding tickets.
  await db.collection("organisation_profile").doc("public").set(patch, { merge: true });
  await writeAudit({
    uid: context.uid, username: context.email, action: "branding_updated", module: "settings",
    recordId: "public", previousValue: before, newValue: patch, ip: getClientIp(request)
  });
  return { ok: true, profile: pickPublic({ ...before, ...patch }) };
}, { permission: "change_settings" }));

const clearOrganisationLogo = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const patch = {
    logoPath: "", logoUrl: "", darkLogoPath: "", darkLogoUrl: "",
    logoClearedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(), updatedBy: context.uid
  };
  const before = (await db.collection("organisation_profile").doc("public").get()).data() || {};
  await db.collection("organisation_profile").doc("public").set(patch, { merge: true });
  await writeAudit({
    uid: context.uid, username: context.email, action: "branding_logo_cleared", module: "settings",
    recordId: "public", previousValue: { logoPath: before.logoPath || "", darkLogoPath: before.darkLogoPath || "" },
    newValue: { logoPath: "", darkLogoPath: "" }, ip: getClientIp(request)
  });
  return { ok: true, profile: pickPublic({ ...before, ...patch }) };
}, { permission: "change_settings" }));

const updateSystemSettings = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const patch = { updatedAt: FieldValue.serverTimestamp(), updatedBy: context.uid };
  const before = (await db.collection("system_settings").doc("general").get()).data() || {};
  if (data.defaultBranchId !== undefined) patch.defaultBranchId = optionalString(data.defaultBranchId, "Default branch", 100);
  if (data.supportEmail !== undefined) patch.supportEmail = email(data.supportEmail, false);
  if (data.supportPhone !== undefined) patch.supportPhone = phone(data.supportPhone, "Support phone", false);
  if (data.defaultTheme !== undefined) patch.defaultTheme = enumValue(data.defaultTheme, ["light", "dark", "system"], "Default theme") || "light";
  if (data.sessionTimeoutMinutes !== undefined) {
    const minutes = Math.round(Number(data.sessionTimeoutMinutes));
    if (!Number.isFinite(minutes) || minutes < 30 || minutes > 480) {
      throw new Error("invalid-argument: Session timeout must be between 30 and 480 minutes.");
    }
    patch.sessionTimeoutMinutes = minutes;
  }
  await db.collection("system_settings").doc("general").set(patch, { merge: true });
  await writeAudit({
    uid: context.uid, username: context.email, action: "system_settings_updated", module: "settings",
    recordId: "general", previousValue: before, newValue: patch, ip: getClientIp(request)
  });
  return { ok: true, general: { applicationName: "Ocson", currency: CURRENCY, timezone: TIMEZONE, dateFormat: DATE_FORMAT, ...before, ...patch } };
}, { permission: "change_settings" }));

function parsePermissions(value) {
  if (!Array.isArray(value) || !value.length) {
    throw new Error("invalid-argument: Provide at least one permission.");
  }
  const unique = [...new Set(value.map(p => cleanString(p, 60, "permission")))];
  for (const p of unique) {
    if (!PERMISSIONS.includes(p)) throw new Error(`invalid-argument: Unknown permission '${p}'.`);
    if (RESERVED_PERMISSIONS.includes(p)) {
      throw new Error("permission-denied: Custom roles cannot grant user or settings administration permissions.");
    }
  }
  return unique.sort();
}

const createCustomRole = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const roleId = requiredString(data.roleId, "Role ID", 40).toLowerCase();
  if (!ROLE_ID.test(roleId)) throw new Error("invalid-argument: Role ID must be 3-40 lowercase letters, digits or underscores.");
  if (DEFAULT_ROLES[roleId]) throw new Error("already-exists: Default roles cannot be replaced.");
  const ref = db.collection("roles").doc(roleId);
  if ((await ref.get()).exists) throw new Error("already-exists: This custom role already exists.");
  const payload = {
    id: roleId, label: requiredString(data.label, "Role label", 80),
    permissions: parsePermissions(data.permissions), system: false,
    createdBy: context.uid, updatedAt: FieldValue.serverTimestamp()
  };
  await ref.set(payload);
  await writeAudit({
    uid: context.uid, username: context.email, action: "custom_role_created", module: "security",
    recordId: roleId, newValue: payload, ip: getClientIp(request)
  });
  return { ok: true, role: payload };
}, { permission: "manage_users" }));

const updateCustomRole = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const roleId = requiredString(data.roleId, "Role ID", 40).toLowerCase();
  const ref = db.collection("roles").doc(roleId);
  const snap = await ref.get();
  if (!snap.exists) throw new Error("not-found: Role not found.");
  const before = snap.data();
  if (before.system) throw new Error("permission-denied: Default roles cannot be modified.");
  const patch = { updatedAt: FieldValue.serverTimestamp() };
  if (data.label !== undefined) patch.label = requiredString(data.label, "Role label", 80);
  if (data.permissions !== undefined) patch.permissions = parsePermissions(data.permissions);
  await ref.set(patch, { merge: true });
  await writeAudit({
    uid: context.uid, username: context.email, action: "custom_role_updated", module: "security",
    recordId: roleId, previousValue: before, newValue: patch, ip: getClientIp(request)
  });
  return { ok: true, role: { ...before, ...patch } };
}, { permission: "manage_users" }));

const deleteCustomRole = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const roleId = requiredString(data.roleId, "Role ID", 40).toLowerCase();
  const ref = db.collection("roles").doc(roleId);
  const snap = await ref.get();
  if (!snap.exists) throw new Error("not-found: Role not found.");
  const before = snap.data();
  if (before.system) throw new Error("permission-denied: Default roles cannot be deleted.");
  const assigned = await db.collection("users").where("role", "==", roleId).limit(1).get();
  if (!assigned.empty) throw new Error("failed-precondition: Reassign all users before deleting this role.");
  await ref.delete();
  await writeAudit({
    uid: context.uid, username: context.email, action: "custom_role_deleted", module: "security",
    recordId: roleId, previousValue: before, ip: getClientIp(request)
  });
  return { ok: true, roleId };
}, { permission: "manage_users" }));

const listUsers = onCall(runtimeOptions, onAuthorisedCall(async data => {
  const limit = Math.min(200, Math.max(1, Math.round(Number(data.limit) || 100)));
  const snap = await db.collection("users").limit(limit).get();
  const items = snap.docs.map(d => {
    const v = d.data();
    return {
      uid: d.id, email: v.email || "", role: v.role || "", active: v.active !== false,
      customPermissions: Boolean(v.customPermissions), branchId: v.branchId || "",
      lastLoginAt: isoOf(v.lastLoginAt), createdAt: isoOf(v.createdAt)
    };
  }).sort((a, b) => (a.email || a.uid).localeCompare(b.email || b.uid));
  return { items, truncated: snap.size >= limit, generatedAt: isoNow() };
}, { permission: "manage_users" }));

const updateUserRole = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const uid = requiredString(data.uid, "User ID", 150);
  const role = requiredString(data.role, "Role", 40);
  const roleDoc = await db.collection("roles").doc(role).get();
  if (!roleDoc.exists) throw new Error("not-found: Selected role does not exist.");
  const before = await ensureLastSuperAdmin(uid, role, null);
  const patch = { role, updatedAt: FieldValue.serverTimestamp(), updatedBy: context.uid };
  await db.collection("users").doc(uid).set(patch, { merge: true });
  await getAuth().setCustomUserClaims(uid, { role, active: before.active !== false, branchId: before.branchId || null });
  await writeAudit({
    uid: context.uid, username: context.email, action: "user_role_updated", module: "security",
    recordId: uid, previousValue: { role: before.role }, newValue: patch, ip: getClientIp(request)
  });
  return { ok: true, uid, role };
}, { permission: "manage_users" }));

const setUserActive = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const uid = requiredString(data.uid, "User ID", 150);
  const active = data.active === true;
  const before = await ensureLastSuperAdmin(uid, null, active ? true : false);
  const patch = { active, updatedAt: FieldValue.serverTimestamp(), updatedBy: context.uid };
  await db.collection("users").doc(uid).set(patch, { merge: true });
  await getAuth().setCustomUserClaims(uid, { role: before.role, active, branchId: before.branchId || null });
  await writeAudit({
    uid: context.uid, username: context.email, action: active ? "user_activated" : "user_deactivated",
    module: "security", recordId: uid, previousValue: { active: before.active !== false },
    newValue: patch, ip: getClientIp(request), severity: active ? "info" : "warning"
  });
  return { ok: true, uid, active };
}, { permission: "manage_users" }));

const getBranches = onCall(runtimeOptions, onAuthorisedCall(async () => {
  const snap = await db.collection("branches").limit(200).get();
  return {
    items: snap.docs.map(d => ({ branchId: d.id, ...d.data() })).sort((a, b) => a.id.localeCompare(b.id)),
    generatedAt: isoNow()
  };
}, { permission: "view_records" }));

const createBranch = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const code = requiredString(data.code, "Branch code", 40).toUpperCase();
  if (!/^[A-Z0-9_-]{2,40}$/.test(code)) throw new Error("invalid-argument: Branch code may contain uppercase letters, digits, underscore or hyphen.");
  const ref = db.collection("branches").doc(code);
  if ((await ref.get()).exists) throw new Error("already-exists: Branch code already exists.");
  const payload = {
    name: requiredString(data.name, "Branch name", 120),
    district: optionalString(data.district, "District", 100),
    phone: phone(data.phone, "Branch phone", false),
    status: "active", createdBy: context.uid, createdAt: FieldValue.serverTimestamp()
  };
  await ref.set(payload);
  await writeAudit({
    uid: context.uid, username: context.email, action: "branch_created", module: "settings",
    recordId: code, newValue: payload, ip: getClientIp(request)
  });
  return { ok: true, branchId: code };
}, { permission: "manage_branches" }));

const updateBranch = onCall(runtimeOptions, onAuthorisedCall(async (data, context, request) => {
  const code = requiredString(data.code, "Branch code", 40).toUpperCase();
  const ref = db.collection("branches").doc(code);
  const snap = await ref.get();
  if (!snap.exists) throw new Error("not-found: Branch not found.");
  const before = snap.data();
  const patch = { updatedAt: FieldValue.serverTimestamp(), updatedBy: context.uid };
  if (data.name !== undefined) patch.name = requiredString(data.name, "Branch name", 120);
  if (data.district !== undefined) patch.district = optionalString(data.district, "District", 100);
  if (data.phone !== undefined) patch.phone = phone(data.phone, "Branch phone", false);
  if (data.status !== undefined) patch.status = enumValue(data.status, SETTABLE_BRANCHES, "Branch status", true);
  await ref.set(patch, { merge: true });
  await writeAudit({
    uid: context.uid, username: context.email, action: "branch_updated", module: "settings",
    recordId: code, previousValue: before, newValue: patch, ip: getClientIp(request)
  });
  return { ok: true, branchId: code };
}, { permission: "manage_branches" }));

const getNumberingSeries = onCall(runtimeOptions, onAuthorisedCall(async () => {
  const snap = await db.collection("numbering_series").limit(200).get();
  return {
    items: snap.docs.map(d => ({ seriesId: d.id, ...d.data() })).sort((a, b) => a.id.localeCompare(b.id)),
    note: "Prefixes and widths are enforced in server-side atomic allocation; series state is read-only.",
    generatedAt: isoNow()
  };
}, { permission: "view_records" }));

const getAuditLogs = onCall(runtimeOptions, onAuthorisedCall(async data => {
  const limit = Math.min(200, Math.max(1, Math.round(Number(data.limit) || 100)));
  const clauses = [];
  if (data.action) clauses.push(["action", "==", cleanString(data.action, 80, "action")]);
  if (data.module) clauses.push(["module", "==", cleanString(data.module, 80, "module")]);
  if (data.severity) clauses.push(["severity", "==", cleanString(data.severity, 40, "severity")]);
  if (data.uid) clauses.push(["uid", "==", cleanString(data.uid, 150, "uid")]);
  if (data.from) clauses.push(["dateKey", ">=", cleanString(data.from, 10, "from")]);
  if (data.to) clauses.push(["dateKey", "<=", cleanString(data.to, 10, "to")]);
  let q = db.collection("audit_logs");
  for (const [f, op, v] of clauses) q = q.where(f, op, v);
  const snap = await q.orderBy("createdAt", "desc").limit(limit).get();
  return {
    items: snap.docs.map(d => {
      const v = d.data();
      return {
        id: d.id, uid: v.uid || "", username: v.username || "", action: v.action || "",
        module: v.module || "", recordId: v.recordId || "", severity: v.severity || "info",
        previousValue: v.previousValue || null, newValue: v.newValue || null,
        reason: v.reason || "", ip: v.ip || "", createdAt: isoOf(v.createdAt)
      };
    }),
    generatedAt: isoNow()
  };
}, { permission: "view_audit_logs" }));

module.exports = {
  getSystemSettings, updateOrganisationBranding, clearOrganisationLogo, updateSystemSettings,
  createCustomRole, updateCustomRole, deleteCustomRole,
  listUsers, updateUserRole, setUserActive,
  getBranches, createBranch, updateBranch,
  getNumberingSeries, getAuditLogs,
  ROLE_ID, HEX_COLOR, RESERVED_PERMISSIONS
};
