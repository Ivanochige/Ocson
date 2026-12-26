/**
 * Ocson — customer KYC uploads and verification workflow.
 */
(function (global) {
  "use strict";

  const U = global.OcsonUtils;
  const P = global.OcsonPermissions;
  const D = global.OcsonDocuments;

  function renderKycSection(items, { onReviewed, onRemoved } = {}) {
    const canReview = P.has("edit_records");
    const canRemove = P.has("archive_records");
    const host = U.qs("#profile-kyc-list");
    if (!host) return;
    host.innerHTML = D.renderKycTable(items, { canReview, canRemove });
    D.bindDocumentActions(host, {
      onRemoved,
      onReview: (documentId, status, notes) => openReviewDialog(documentId, status, notes, onReviewed)
    });
    U.refreshIcons(host);
  }

  function openReviewDialog(documentId, currentStatus, currentNotes, onReviewed) {
    let host = U.qs("#modal-host");
    if (!host) { host = document.createElement("div"); host.id = "modal-host"; document.body.appendChild(host); }
    host.innerHTML = `<div class="modal-backdrop" data-role="backdrop">
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="kyc-profile-review-title">
        <div class="modal__header"><h2 id="kyc-profile-review-title">Review KYC document</h2></div>
        <form data-role="form">
          <div class="modal__body">
            <div class="form-group"><label for="kyc-verdict">Verification status</label>
              <select id="kyc-verdict" required>
                ${["pending", "submitted", "under_review", "verified", "rejected", "expired"].map(s =>
                  `<option value="${s}" ${s === currentStatus ? "selected" : ""}>${s.replace(/_/g, " ")}</option>`).join("")}
              </select>
            </div>
            <div class="form-group"><label for="kyc-review-notes">Verification notes</label>
              <textarea id="kyc-review-notes" rows="3">${U.escapeHtml(currentNotes || "")}</textarea>
            </div>
          </div>
          <div class="modal__footer">
            <button type="button" class="btn btn--ghost" data-role="cancel">Cancel</button>
            <button type="submit" class="btn btn--primary">Save review</button>
          </div>
        </form>
      </div>
    </div>`;
    const close = () => { host.innerHTML = ""; };
    host.querySelector('[data-role="cancel"]').addEventListener("click", close);
    host.querySelector('[data-role="backdrop"]').addEventListener("click", e => { if (e.target.dataset.role === "backdrop") close(); });
    host.querySelector('[data-role="form"]').addEventListener("submit", async e => {
      e.preventDefault();
      try {
        await global.OcsonAPI.reviewKycDocument({
          documentId,
          verificationStatus: host.querySelector("#kyc-verdict").value,
          notes: host.querySelector("#kyc-review-notes").value.trim()
        });
        close();
        U.toast("KYC verification status updated and audited.", "success");
        if (onReviewed) onReviewed();
      } catch (err) { U.toast(U.friendlyError(err), "error"); }
    });
  }

  function initUpload({ customerId, onUploaded }) {
    const input = U.qs("#kyc-file");
    const camera = U.qs("#kyc-camera");
    const preview = U.qs("#kyc-preview");
    const progress = U.qs("#kyc-progress");
    const form = U.qs("#kyc-upload-form");
    if (!form) return;

    const onSelect = file => {
      try {
        global.OcsonUploads.validateFile(file);
        global.OcsonUploads.showPreview(file, preview);
        U.qs("#kyc-upload-error").hidden = true;
      } catch (err) {
        U.qs("#kyc-upload-error").textContent = err.message;
        U.qs("#kyc-upload-error").hidden = false;
        if (input) input.value = "";
        if (camera) camera.value = "";
      }
    };
    input?.addEventListener("change", e => onSelect(e.target.files[0]));
    camera?.addEventListener("change", e => onSelect(e.target.files[0]));

    form.addEventListener("submit", async e => {
      e.preventDefault();
      const file = (camera?.files?.[0] || input?.files?.[0]);
      const errEl = U.qs("#kyc-upload-error");
      errEl.hidden = true;
      try {
        global.OcsonUploads.validateFile(file);
        const btn = U.qs("#kyc-upload-submit");
        btn.disabled = true; btn.textContent = "Uploading…";
        progress.hidden = false;
        await global.OcsonUploads.upload({
          folder: "customer-kyc",
          relatedId: customerId,
          file,
          purpose: "kyc",
          documentCategory: U.qs("#kyc-category").value,
          expiryDate: U.qs("#kyc-expiry").value || ""
        });
        global.OcsonUploads.showPreview(null, preview);
        if (input) input.value = "";
        if (camera) camera.value = "";
        form.reset();
        U.toast("KYC document uploaded and recorded in Firestore.", "success");
        if (onUploaded) onUploaded();
      } catch (err) {
        errEl.textContent = U.friendlyError(err);
        errEl.hidden = false;
        U.toast(U.friendlyError(err), "error");
      } finally {
        const btn = U.qs("#kyc-upload-submit");
        btn.disabled = false; btn.textContent = "Upload document";
      }
    });
  }

  global.OcsonKyc = { renderKycSection, initUpload, openReviewDialog };
})(window);
