/**
 * Ocson — document list rendering and permission-checked actions.
 */
(function (global) {
  "use strict";

  const U = global.OcsonUtils;
  const CATEGORY_LABELS = {
    national_id: "National ID", passport: "Passport",
    business_registration: "Business registration", employment: "Employment",
    proof_of_address: "Proof of address", bank_statement: "Bank statement",
    guarantor_document: "Guarantor document", other: "Other"
  };

  function categoryLabel(key) { return CATEGORY_LABELS[key] || key || "Document"; }

  function statusBadge(status) {
    const s = String(status || "pending");
    const cls = { verified: "badge--success", rejected: "badge--danger", expired: "badge--warning", under_review: "badge--info" }[s] || "badge--subtle";
    return `<span class="badge ${cls}">${U.escapeHtml(s.replace(/_/g, " "))}</span>`;
  }

  function renderKycTable(items, { canReview = false, canRemove = false } = {}) {
    if (!items || !items.length) {
      return U.emptyState("No KYC documents", "Upload national IDs, passports and supporting documents on the customer profile.", "file-check-2");
    }
    return `<div class="table-wrap"><table class="data-table">
      <thead><tr><th>Category</th><th>File</th><th>Uploaded</th><th>Expiry</th><th>Status</th><th>Actions</th></tr></thead>
      <tbody>${items.map(d => `<tr>
        <td>${U.escapeHtml(categoryLabel(d.documentCategory))}</td>
        <td>${U.escapeHtml(d.fileName || "—")}</td>
        <td>${U.escapeHtml(U.formatDate(d.uploadedAt))}</td>
        <td>${U.escapeHtml(U.formatDate(d.expiryDate))}</td>
        <td>${statusBadge(d.verificationStatus)}</td>
        <td>
          <button type="button" class="btn btn--sm btn--ghost" data-doc-open="${U.escapeHtml(d.id)}">View</button>
          ${canReview ? `<button type="button" class="btn btn--sm btn--secondary" data-kyc-review="${U.escapeHtml(d.id)}" data-kyc-status="${U.escapeHtml(d.verificationStatus || "pending")}" data-kyc-notes="${U.escapeHtml(d.verificationNotes || "")}">Review</button>` : ""}
          ${canRemove ? `<button type="button" class="btn btn--sm btn--ghost" data-doc-remove="${U.escapeHtml(d.id)}">Remove</button>` : ""}
        </td>
      </tr>`).join("")}</tbody></table></div>`;
  }

  function bindDocumentActions(root, { onReview, onRemoved } = {}) {
    U.qsa("[data-doc-open]", root).forEach(btn => {
      btn.addEventListener("click", async () => {
        try { await global.OcsonUploads.openDocument(btn.dataset.docOpen); }
        catch (err) { U.toast(U.friendlyError(err), "error"); }
      });
    });
    U.qsa("[data-doc-remove]", root).forEach(btn => {
      btn.addEventListener("click", async () => {
        const reason = await U.promptDialog({
          title: "Remove document", label: "Reason (recorded in the audit log)",
          placeholder: "Describe why this document is being removed", confirmLabel: "Continue", danger: true
        });
        if (!reason) return;
        if (!(await U.confirmDialog({ title: "Remove document", message: "The file will be deleted and its metadata archived. Continue?", confirmLabel: "Remove", danger: true }))) return;
        try {
          await global.OcsonAPI.removeDocument({ documentId: btn.dataset.docRemove, reason });
          U.toast("Document removed and archived.", "success");
          if (onRemoved) onRemoved();
        } catch (err) { U.toast(U.friendlyError(err), "error"); }
      });
    });
    U.qsa("[data-kyc-review]", root).forEach(btn => {
      btn.addEventListener("click", () => {
        if (onReview) onReview(btn.dataset.kycReview, btn.dataset.kycStatus, btn.dataset.kycNotes);
      });
    });
  }

  global.OcsonDocuments = { CATEGORY_LABELS, categoryLabel, statusBadge, renderKycTable, bindDocumentActions };
})(window);
