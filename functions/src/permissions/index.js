"use strict";

const { getFirestore } = require("firebase-admin/firestore");
const { DEFAULT_ROLES, PERMISSIONS } = require("../config");
const { signedReadUrl } = require("../utilities/documents");

/**
 * Effective permissions are computed on the server from the authoritative
 * `users/{uid}` document (maintained by Admin SDK / privileged functions),
 * with Firebase Auth custom claims used as a secondary signal.
 * Client-side UI hiding is never treated as enforcement.
 */
async function getUserContext(uid, authToken = {}) {
  const db = getFirestore();
  const doc = await db.collection("users").doc(uid).get();
  if (!doc.exists) {
    return {
      uid,
      active: false,
      role: null,
      permissions: [],
      custom: false,
      email: authToken.email || "",
      displayName: "",
      branchId: null
    };
  }
  const user = doc.data();
  const role = user.role || authToken.role || null;
  let rolePerms = DEFAULT_ROLES[role] ? DEFAULT_ROLES[role].permissions : [];
  if (!DEFAULT_ROLES[role] && role) {
    const roleDoc = await db.collection("roles").doc(role).get();
    if (roleDoc.exists && Array.isArray(roleDoc.data().permissions)) {
      rolePerms = roleDoc.data().permissions.filter(p => PERMISSIONS.includes(p));
    }
  }
  const customPerms = Array.isArray(user.permissions) ? user.permissions.filter(p => PERMISSIONS.includes(p)) : [];
  const useCustom = user.customPermissions === true && (role !== "super_admin");
  const permissions = role === "super_admin" ? [...PERMISSIONS] : (useCustom ? customPerms : rolePerms);

  return {
    uid,
    active: user.active !== false,
    role,
    permissions,
    custom: useCustom,
    email: user.email || authToken.email || "",
    displayName: [user.firstName, user.lastName].filter(Boolean).join(" ") || user.email || "",
    branchId: user.branchId || null,
    user
  };
}

function hasPermission(context, permission) {
  if (!context || context.active === false) return false;
  if (context.role === "super_admin") return true;
  return Array.isArray(context.permissions) && context.permissions.includes(permission);
}

async function publicContext(context) {
  let profilePhotoUrl = "";
  if (context.user?.profilePhotoPath) {
    try { profilePhotoUrl = await signedReadUrl(context.user.profilePhotoPath, 5); } catch (_) {}
  }
  return {
    uid: context.uid,
    role: context.role,
    permissions: context.permissions,
    custom: context.custom,
    active: context.active,
    branchId: context.branchId,
    user: {
      uid: context.uid,
      firstName: context.user?.firstName || "",
      lastName: context.user?.lastName || "",
      email: context.user?.email || context.email || "",
      role: context.role,
      branchId: context.branchId || null,
      active: context.active,
      profilePhotoUrl
    }
  };
}

module.exports = { DEFAULT_ROLES, PERMISSIONS, getUserContext, hasPermission, publicContext };
