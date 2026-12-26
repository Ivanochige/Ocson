/**
 * Ocson — staff profile photograph and confidential identification documents.
 * User account administration is delivered with the Users & Roles module.
 */
(function (global) {
  "use strict";

  const U = global.OcsonUtils;
  const P = global.OcsonPermissions;
  const D = global.OcsonDocuments;
  let uid = "";

  function bindFileSelection(inputId, cameraId, previewId, errorId) {
    const onSelect = file => {
      const errEl = U.qs(errorId);
      errEl.hidden = true;
      try {
        global.OcsonUploads.validateFile(file);
        global.OcsonUploads.showPreview(file, U.qs(previewId));
      } catch (err) {
        errEl.textContent = err.message;
        errEl.hidden = false;
        if (U.qs(inputId)) U.qs(inputId).value = "";
        if (U.qs(cameraId)) U.qs(cameraId).value = "";
      }
    };
    U.qs(inputId)?.addEventListener("change", e => onSelect(e.target.files[0]));
    U.qs(cameraId)?.addEventListener("change", e => onSelect(e.target.files[0]));
  }

  function renderDocuments(items) {
    const host = U.qs("#staff-documents");
    if (!items.length) {
      host.innerHTML = U.emptyState("No staff documents uploaded", "Upload your national ID, staff ID or supporting documents above.", "file-check-2");
      return;
    }
    host.innerHTML = `<div class="table-wrap"><table class="data-table">
      <thead><tr><th>Category</th><th>File</th><th>Uploaded</th><th>Status</th><th>Actions</th></tr></thead>
      <tbody>${items.map(d => `<tr>
        <td>${U.escapeHtml(D.categoryLabel(d.documentCategory))}</td>
        <td>${U.escapeHtml(d.fileName || "—")}</td>
        <td>${U.escapeHtml(U.formatDate(d.uploadedAt))}</td>
        <td>${D.statusBadge(d.verificationStatus)}</td>
        <td>
          <button type="button" class="btn btn--sm btn--ghost" data-doc-open="${U.escapeHtml(d.id)}">View</button>
          ${P.has("archive_records") || P.has("access_confidential_documents")
            ? `<button type="button" class="btn btn--sm btn--ghost" data-doc-remove="${U.escapeHtml(d.id)}">Remove</button>` : ""}
        </td>
      </tr>`).join("")}</tbody></table></div>`;
    D.bindDocumentActions(host, { onRemoved: load });
    U.refreshIcons(host);
  }

  async function load() {
    const host = U.qs("#staff-documents");
    U.setLoading(host, true, "Loading staff documents…");
    try {
      const res = await global.OcsonAPI.getStaffDocuments();
      U.setLoading(host, false);
      const current = U.qs("#staff-photo-current");
      current.innerHTML = res.profilePhotoUrl
        ? `<img src="${U.escapeHtml(res.profilePhotoUrl)}" alt="Current profile photograph" class="profile-photo">`
        : `<p class="muted">No profile photograph uploaded yet.</p>`;
      renderDocuments(res.documents || []);
    } catch (err) {
      U.setLoading(host, false);
      host.innerHTML = U.emptyState("Unable to load documents", U.friendlyError(err), "alert-circle");
      U.toast(U.friendlyError(err), "error");
    }
  }

  function init() {
    const session = global.OcsonAuth.getSession();
    uid = session?.uid || "";
    if (!uid) { U.toast("Your session could not be determined.", "error"); return; }

    bindFileSelection("#staff-photo", "#staff-camera", "#staff-photo-preview", "#staff-photo-error");
    bindFileSelection("#staff-doc-file", "#staff-doc-camera", "#staff-doc-preview", "#staff-doc-error");

    U.qs("#staff-photo-form").addEventListener("submit", async e => {
      e.preventDefault();
      const errEl = U.qs("#staff-photo-error");
      errEl.hidden = true;
      const file = U.qs("#staff-camera")?.files?.[0] || U.qs("#staff-photo")?.files?.[0];
      try {
        global.OcsonUploads.validateFile(file);
        const btn = U.qs("#staff-photo-submit");
        btn.disabled = true; btn.textContent = "Uploading…";
        U.qs("#staff-photo-progress").hidden = false;
        await global.OcsonUploads.upload({ folder: "staff-profiles", relatedId: uid, file, purpose: "profile_photo" });
        global.OcsonUploads.showPreview(null, U.qs("#staff-photo-preview"));
        e.target.reset();
        U.toast("Profile photograph updated.", "success");
        await load();
      } catch (err) {
        errEl.textContent = U.friendlyError(err); errEl.hidden = false;
        U.toast(U.friendlyError(err), "error");
      } finally {
        const btn = U.qs("#staff-photo-submit");
        btn.disabled = false; btn.textContent = "Upload photograph";
      }
    });

    U.qs("#staff-doc-form").addEventListener("submit", async e => {
      e.preventDefault();
      const errEl = U.qs("#staff-doc-error");
      errEl.hidden = true;
      const file = U.qs("#staff-doc-camera")?.files?.[0] || U.qs("#staff-doc-file")?.files?.[0];
      try {
        global.OcsonUploads.validateFile(file);
        const btn = U.qs("#staff-doc-submit");
        btn.disabled = true; btn.textContent = "Uploading…";
        U.qs("#staff-doc-progress").hidden = false;
        await global.OcsonUploads.upload({
          folder: "staff-documents", relatedId: uid, file, purpose: "staff_document",
          documentCategory: U.qs("#staff-doc-category").value,
          expiryDate: U.qs("#staff-doc-expiry").value || ""
        });
        global.OcsonUploads.showPreview(null, U.qs("#staff-doc-preview"));
        e.target.reset();
        U.toast("Staff document uploaded and recorded.", "success");
        await load();
      } catch (err) {
        errEl.textContent = U.friendlyError(err); errEl.hidden = false;
        U.toast(U.friendlyError(err), "error");
      } finally {
        const btn = U.qs("#staff-doc-submit");
        btn.disabled = false; btn.textContent = "Upload document";
      }
    });

    U.qs("#staff-refresh")?.addEventListener("click", load);
    load();
  }

  global.OcsonStaff = { init, load };
})(window);
