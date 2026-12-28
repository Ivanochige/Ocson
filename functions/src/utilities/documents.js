"use strict";

const { getStorage } = require("firebase-admin/storage");

function bucket() {
  const name = process.env.OCSON_STORAGE_BUCKET || undefined;
  return getStorage().bucket(name);
}

async function objectExists(path) {
  const [exists] = await bucket().file(path).exists();
  return exists;
}

async function signedReadUrl(path, minutes = 5) {
  const [url] = await bucket().file(path).getSignedUrl({
    action: "read",
    expires: Date.now() + minutes * 60 * 1000
  });
  return url;
}

async function deleteObject(path) {
  try {
    await bucket().file(path).delete({ ignoreNotFound: true });
    return true;
  } catch (err) {
    console.warn("Ocson Storage deletion failed:", path, err.message);
    return false;
  }
}

module.exports = { bucket, objectExists, signedReadUrl, deleteObject };
