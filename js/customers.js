/**
 * Ocson — customer register, search, registration and KYC review queue.
 */
(function (global) {
  "use strict";

  const U = global.OcsonUtils;
  const P = global.OcsonPermissions;
  const D = global.OcsonDocuments;
  let cursorStack = [null];
  let page = 0;
  let hasMore = false;

  function statusBadge(status) {
    const cls = { active: "badge--success", inactive: "badge--subtle", suspended: "badge--danger", archived: "badge--warning" }[status] || "badge--subtle";
    return `<span class="badge ${cls}">${U.escapeHtml(status || "active")}</span>`;
  }

  function renderList(items) {
    const host = U.qs("#customer-list");
    if (!host) return;
    if (!items.length) {
      host.innerHTML = U.emptyState("No customers found", "Register a customer or adjust your search filters.", "users");
      return;
    }
    host.innerHTML = `<div class="table-wrap"><table class="data-table">
      <thead><tr><th>Photo</th><th>Customer ID</th><th>Name</th><th>Phone</th><th>District</th><th>Status</th><th>Registered</th><th>Action</th></tr></thead>
      <tbody>${items.map(c => `<tr>
        <td>${c.profilePhotoUrl ? `<img src="${U.escapeHtml(c.profilePhotoUrl)}" alt="${U.escapeHtml(c.fullName)}" class="avatar-img">` : `<span class="avatar" aria-hidden="true">${U.escapeHtml((c.firstName[0] || "") + (c.lastName[0] || ""))}</span>`}</td>
        <td><code>${U.escapeHtml(c.customerId)}</code></td>
        <td><a href="customer-profile.html?id=${encodeURIComponent(c.customerId)}"><strong>${U.escapeHtml(c.fullName)}</strong></a></td>
        <td>${U.escapeHtml(c.phone)}</td>
        <td>${U.escapeHtml(c.district || "—")}</td>
        <td>${statusBadge(c.status)}</td>
        <td>${U.escapeHtml(U.formatDate(c.registrationDate))}</td>
        <td><a class="btn btn--sm btn--ghost" href="customer-profile.html?id=${encodeURIComponent(c.customerId)}">Open profile</a></td>
      </tr>`).join("")}</tbody></table></div>`;
    U.refreshIcons(host);
  }

  async function load() {
    const host = U.qs("#customer-list");
    U.setLoading(host, true, "Loading customers…");
    try {
      const res = await global.OcsonAPI.searchCustomers({
        query: U.qs("#q")?.value || "",
        status: U.qs("#f-status")?.value || "",
        district: U.qs("#f-district")?.value || "",
        assignedOfficerId: U.qs("#f-officer")?.value || "",
        cursor: cursorStack[page] || "",
        pageSize: 15
      });
      U.setLoading(host, false);
      hasMore = Boolean(res.hasMore);
      if (hasMore && cursorStack.length <= page + 1) cursorStack.push(res.nextCursor);
      renderList(res.items || []);
      const count = U.qs("#customer-count");
      if (count) count.textContent = `Customers · page ${page + 1}`;
      U.qs("#prev-page").disabled = page === 0;
      U.qs("#next-page").disabled = !hasMore;
    } catch (err) {
      U.setLoading(host, false);
      host.innerHTML = U.emptyState("Unable to load customers", U.friendlyError(err), "alert-circle");
      U.toast(U.friendlyError(err), "error");
    }
  }

  function toggleRegister(open) {
    const section = U.qs("#register-section");
    section.hidden = !open;
    if (open) {
      section.scrollIntoView({ behavior: "smooth", block: "start" });
      U.qs("#c-first").focus();
    } else {
      U.qs("#customer-form").reset();
      global.OcsonValidation.clearErrors(U.qs("#customer-form"));
    }
  }

  function collectCustomerForm() {
    const form = U.qs("#customer-form");
    const values = {};
    U.qsa("[name]", form).forEach(el => { values[el.name] = el.value.trim(); });
    return values;
  }

  async function submitCustomer(e) {
    e.preventDefault();
    const form = U.qs("#customer-form");
    const btn = U.qs("#customer-submit");
    U.clearErrors(form);
    if (!global.OcsonValidation.validateForm(form)) return;
    btn.disabled = true; btn.textContent = "Saving…";
    try {
      const res = await global.OcsonAPI.createCustomer(collectCustomerForm());
      U.toast(`Customer ${res.customerId} registered. Upload a photo and KYC documents on the profile.`, "success", 7000);
      toggleRegister(false);
      cursorStack = [null]; page = 0;
      await load();
      location.href = `customer-profile.html?id=${encodeURIComponent(res.customerId)}`;
    } catch (err) {
      U.toast(U.friendlyError(err), "error");
    } finally {
      btn.disabled = false; btn.textContent = "Save customer";
    }
  }

  function toggleKycQueue(open) {
    U.qs("#kyc-queue-section").hidden = !open;
    U.qs("#register-section").hidden = true;
    if (open) loadKycQueue();
  }

  async function loadKycQueue() {
    const host = U.qs("#kyc-queue-body");
    U.setLoading(host, true, "Loading KYC queue…");
    try {
      const res = await global.OcsonAPI.getKycQueue({ status: U.qs("#kyc-status").value, limit: 50 });
      U.setLoading(host, false);
      const items = (res.items || []).map(d => ({ ...d, id: d.documentId || d.id }));
      host.innerHTML = D.renderKycTable(items, { canReview: P.has("edit_records"), canRemove: P.has("archive_records") });
      D.bindDocumentActions(host, { onReview: openReviewDialog, onRemoved: loadKycQueue });
      U.refreshIcons(host);
    } catch (err) {
      U.setLoading(host, false);
      host.innerHTML = U.emptyState("Unable to load KYC queue", U.friendlyError(err), "alert-circle");
    }
  }

  function openReviewDialog(documentId, currentStatus, currentNotes) {
    let host = U.qs("#modal-host");
    if (!host) { host = document.createElement("div"); host.id = "modal-host"; document.body.appendChild(host); }
    host.innerHTML = `<div class="modal-backdrop" data-role="backdrop">
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="kyc-review-title">
        <div class="modal__header"><h2 id="kyc-review-title">Review KYC document</h2></div>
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
        U.toast("KYC status updated and audited.", "success");
        loadKycQueue();
      } catch (err) { U.toast(U.friendlyError(err), "error"); }
    });
  }

  function init() {
    U.qs("#open-register")?.addEventListener("click", () => toggleRegister(true));
    U.qs("#close-register")?.addEventListener("click", () => toggleRegister(false));
    U.qs("#cancel-register")?.addEventListener("click", () => toggleRegister(false));
    U.qs("#customer-form")?.addEventListener("submit", submitCustomer);
    U.qs("#customer-filters")?.addEventListener("submit", e => { e.preventDefault(); cursorStack = [null]; page = 0; load(); });
    U.qs("#q")?.addEventListener("input", U.debounce(() => { cursorStack = [null]; page = 0; load(); }, 350));
    U.qs("#clear-filters")?.addEventListener("click", () => {
      U.qs("#customer-filters").reset(); cursorStack = [null]; page = 0; load();
    });
    U.qs("#prev-page")?.addEventListener("click", () => { if (page > 0) { page--; load(); } });
    U.qs("#next-page")?.addEventListener("click", () => { if (hasMore) { page++; load(); } });
    U.qs("#show-kyc-queue")?.addEventListener("click", () => toggleKycQueue(U.qs("#kyc-queue-section").hidden));
    U.qs("#close-kyc-queue")?.addEventListener("click", () => toggleKycQueue(false));
    U.qs("#kyc-refresh")?.addEventListener("click", loadKycQueue);
    U.qs("#kyc-status")?.addEventListener("change", loadKycQueue);
    load();
  }

  global.OcsonCustomers = { init, load, openReviewDialog };
})(window);
