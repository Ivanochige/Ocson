/**
 * Ocson — permission-checked file uploads with validation, image compression,
 * preview, progress reporting and failure handling.
 *
 * Upload flow:
 *  1. createUploadTicket (Cloud Function, server RBAC + path/type/size policy)
 *  2. direct upload to the exact Storage path in the ticket (Storage Rules verified)
 *  3. completeUpload (Cloud Function verifies object, writes Firestore metadata + audit)
 */
(function (global) {
  "use strict";

  const U = global.OcsonUtils;
  const ALLOWED = ["image/jpeg", "image/png", "image/webp", "application/pdf"];
  const MAX_IMAGE = 3 * 1024 * 1024;
  const MAX_PDF = 5 * 1024 * 1024;

  function validateFile(file) {
    if (!file) throw new Error("Select a file to upload.");
    const type = file.type || "";
    if (!ALLOWED.includes(type)) {
      throw new Error("Unsupported file type. Use JPG, PNG, WebP or PDF.");
    }
    const max = type === "application/pdf" ? MAX_PDF : MAX_IMAGE;
    if (file.size <= 0 || file.size > max) {
      throw new Error(`File must be smaller than ${Math.round(max / 1024 / 1024)} MB.`);
    }
    return true;
  }

  async function compressImage(file, maxDimension = 1400, quality = 0.82) {
    if (!file.type.startsWith("image/")) return { blob: file, contentType: file.type, name: file.name };
    try {
      const bitmap = await createImageBitmap(file);
      const scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height));
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = width; canvas.height = height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(bitmap, 0, 0, width, height);
      bitmap.close();
      const outputType = file.type === "image/png" ? "image/png" : "image/jpeg";
      const blob = await new Promise((resolve, reject) => {
        canvas.toBlob(b => b ? resolve(b) : reject(new Error("Image compression failed.")), outputType, quality);
      });
      if (blob.size >= file.size) return { blob: file, contentType: file.type, name: file.name };
      const ext = outputType === "image/png" ? ".png" : ".jpg";
      const name = file.name.replace(/\.[^.]+$/, "") + ext;
      return { blob, contentType: outputType, name };
    } catch (_) {
      return { blob: file, contentType: file.type, name: file.name };
    }
  }

  function showPreview(file, container) {
    if (!container) return;
    if (file && file.type && file.type.startsWith("image/")) {
      const url = URL.createObjectURL(file);
      container.innerHTML = `<img src="${url}" alt="Selected file preview" class="upload-preview__img">`;
      container.dataset.objectUrl = url;
    } else if (file) {
      container.innerHTML = `<div class="upload-preview__file"><i data-lucide="file-text" aria-hidden="true"></i> ${U.escapeHtml(file.name)}</div>`;
    } else {
      if (container.dataset.objectUrl) URL.revokeObjectURL(container.dataset.objectUrl);
      delete container.dataset.objectUrl;
      container.innerHTML = "";
    }
    U.refreshIcons(container);
  }

  function setProgress(percent, text) {
    U.qsa("[data-upload-progress]").forEach(el => {
      const bar = el.querySelector(".progress-bar__fill") || el;
      bar.style.width = `${Math.round(percent)}%`;
      el.setAttribute("aria-valuenow", String(Math.round(percent)));
      if (text) {
        const label = el.querySelector(".progress-bar__label");
        if (label) label.textContent = text;
      }
    });
  }

  async function upload({ folder, relatedId, file, purpose = "attachment", documentCategory = "", expiryDate = "" }) {
    validateFile(file);
    const prepared = await compressImage(file);
    const { storage } = global.OcsonFirebase.initFirebase();
    const ticket = await global.OcsonAPI.createUploadTicket({
      folder, relatedId, fileName: prepared.name,
      contentType: prepared.contentType, size: prepared.blob.size, purpose
    });
    return new Promise((resolve, reject) => {
      const task = storage.ref(ticket.uploadPath).put(prepared.blob, { contentType: prepared.contentType });
      task.on("state_changed",
        snap => setProgress((snap.bytesTransferred / snap.totalBytes) * 100, "Uploading…"),
        err => reject(new Error("Storage upload failed: " + U.friendlyError(err))),
        async () => {
          try {
            const result = await global.OcsonAPI.completeUpload({
              ticketId: ticket.ticketId, documentCategory, expiryDate
            });
            setProgress(100, "Upload complete");
            resolve(result);
          } catch (err) { reject(err); }
        });
    });
  }

  async function openDocument(documentId) {
    const res = await global.OcsonAPI.getDocumentDownloadUrl(documentId);
    window.open(res.url, "_blank", "noopener,noreferrer");
  }

  global.OcsonUploads = { ALLOWED, MAX_IMAGE, MAX_PDF, validateFile, compressImage, showPreview, upload, openDocument, setProgress };
})(window);
