/**
 * Ocson — individual lending UI: products, applications, approval workflow,
 * disbursement, schedules, posted repayments, reversals, security and agreements.
 * All postings are immutable server-side entries; corrections use audited reversals.
 */
(function (global) {
  "use strict";

  const U = global.OcsonUtils;
  const P = global.OcsonPermissions;
  const API = global.OcsonAPI;
  let products = [];
  let appCursorStack = [null], appPage = 0, appHasMore = false;
  let loanCursorStack = [null], loanPage = 0, loanHasMore = false;
  let activeLoanId = "";
  let activeBundle = null;

  function modalHost() {
    let host = U.qs("#modal-host");
    if (!host) { host = document.createElement("div"); host.id = "modal-host"; document.body.appendChild(host); }
    return host;
  }
  function closeModal() { U.qs("#modal-host")?.replaceChildren(); }

  function openModal({ title, body, footer = "", wide = false, onSubmit = null, onReady = null }) {
    const host = modalHost();
    host.innerHTML = `<div class="modal-backdrop" data-role="backdrop">
      <div class="modal ${wide ? "modal--wide" : ""}" role="dialog" aria-modal="true" aria-labelledby="ocson-modal-title">
        <div class="modal__header"><h2 id="ocson-modal-title">${U.escapeHtml(title)}</h2></div>
        ${onSubmit ? `<form data-role="form">` : ""}
          <div class="modal__body">${body}</div>
          <div class="modal__footer">
            <button type="button" class="btn btn--ghost" data-role="cancel">Close</button>
            ${footer}
          </div>
        ${onSubmit ? `</form>` : ""}
      </div>
    </div>`;
    host.querySelector('[data-role="cancel"]').addEventListener("click", closeModal);
    host.querySelector('[data-role="backdrop"]').addEventListener("click", e => {
      if (e.target.dataset.role === "backdrop") closeModal();
    });
    if (onSubmit) host.querySelector('[data-role="form"]').addEventListener("submit", onSubmit);
    if (onReady) onReady(host);
    return host;
  }

  function idempotencyKey() {
    return global.crypto && global.crypto.randomUUID
      ? global.crypto.randomUUID()
      : `ocson-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }
  function parseAmount(value, label) {
    const raw = String(value || "").replace(/,/g, "").trim();
    if (!/^\d+$/.test(raw)) throw new Error(`${label} must be a whole UGX amount (no decimals).`);
    const num = Number(raw);
    if (!Number.isSafeInteger(num) || num <= 0) throw new Error(`${label} must be greater than zero.`);
    return num;
  }
  function badge(status) {
    const cls = {
      active: "badge--success", approved: "badge--success", posted: "badge--success", closed: "badge--subtle",
      paid: "badge--success", submitted: "badge--info", assessed: "badge--info", disbursed: "badge--info",
      under_review: "badge--warning", partial: "badge--warning", rejected: "badge--danger", reversal: "badge--warning"
    }[status] || "badge--subtle";
    return `<span class="badge ${cls}">${U.escapeHtml(status || "")}</span>`;
  }
  function productName(id) { return products.find(p => p.productId === id)?.name || id || "—"; }

  function switchMainTab(tab) {
    U.qsa(".tabs [data-tab]").forEach(b => {
      const on = b.dataset.tab === tab;
      b.classList.toggle("tab--active", on);
      b.setAttribute("aria-selected", String(on));
    });
    U.qsa(".tab-panel").forEach(p => { p.hidden = p.id !== `tab-${tab}`; });
    U.refreshIcons();
  }

  /* --------------------------- Loan products ------------------------------ */
  async function loadProducts() {
    try {
      const res = await API.listLoanProducts();
      products = res.items || [];
      const select = U.qs("#ln-product");
      const current = select.value;
      select.innerHTML = `<option value="">All products</option>${products.map(p =>
        `<option value="${U.escapeHtml(p.productId)}">${U.escapeHtml(p.name)} (${U.escapeHtml(p.code)})</option>`).join("")}`;
      select.value = current;
      renderProducts();
    } catch (err) {
      U.qs("#loan-products-list").innerHTML = U.emptyState("Unable to load loan products", U.friendlyError(err), "alert-circle");
    }
  }
  function renderProducts() {
    const host = U.qs("#loan-products-list");
    if (!products.length) {
      host.innerHTML = U.emptyState("No loan products", "Configure principal limits, term, interest method and repayment frequency.", "banknote");
      return;
    }
    host.innerHTML = `<div class="table-wrap"><table class="data-table">
      <thead><tr><th>Code</th><th>Name</th><th>Principal range</th><th>Term</th><th>Interest</th><th>Frequency / method</th><th>Guarantor / collateral</th><th>Status</th><th>Action</th></tr></thead>
      <tbody>${products.map(p => `<tr>
        <td><code>${U.escapeHtml(p.code)}</code></td><td>${U.escapeHtml(p.name)}</td>
        <td class="num">${U.escapeHtml(U.formatMoney(p.minPrincipalUnits))} – ${U.escapeHtml(U.formatMoney(p.maxPrincipalUnits))}</td>
        <td class="num">${p.minTermMonths}–${p.maxTermMonths} mo</td>
        <td class="num">${(p.interestRateAnnualBps / 100).toFixed(2)}% p.a.</td>
        <td>${U.escapeHtml(p.repaymentFrequency)} · ${U.escapeHtml(p.interestMethod.replace(/_/g, " "))}</td>
        <td>${p.requireGuarantor ? "G" : "—"} / ${p.requireCollateral ? "C" : "—"}</td>
        <td>${badge(p.status)}</td>
        <td><button type="button" class="btn btn--sm btn--ghost" data-edit-lp="${U.escapeHtml(p.productId)}" data-permission="change_settings">Edit</button></td>
      </tr>`).join("")}</tbody></table></div>`;
    P.applyGating(host);
    U.qsa("[data-edit-lp]", host).forEach(b => b.addEventListener("click", () => openProductDialog(products.find(p => p.productId === b.dataset.editLp))));
    U.refreshIcons(host);
  }
  function openProductDialog(p = null) {
    const fields = [
      ["code", "Product code *", p?.code || "", true],
      ["name", "Product name *", p?.name || "", true],
      ["description", "Description", p?.description || "", false],
      ["minPrincipalUnits", "Minimum principal (UGX)", p?.minPrincipalUnits ?? 10000, false],
      ["maxPrincipalUnits", "Maximum principal (UGX)", p?.maxPrincipalUnits ?? 10000000, false],
      ["minTermMonths", "Minimum term (months)", p?.minTermMonths ?? 1, false],
      ["maxTermMonths", "Maximum term (months)", p?.maxTermMonths ?? 48, false],
      ["interestRateAnnualBps", "Annual interest rate (%)", p ? (p.interestRateAnnualBps / 100).toFixed(2) : "18", false],
      ["processingFeeBps", "Processing fee (% of principal)", p ? (p.processingFeeBps / 100).toFixed(2) : "0", false],
      ["processingFeeFlatUnits", "Flat processing fee (UGX)", p?.processingFeeFlatUnits ?? 0, false]
    ];
    openModal({
      title: p ? "Edit loan product" : "New loan product", wide: true,
      body: `<div class="form-grid">${fields.map(([key, label, value, required]) =>
        `<div class="form-group"><label for="lp-${key}">${U.escapeHtml(label)}</label>
          <input id="lp-${key}" name="${key}" type="text" value="${U.escapeHtml(value)}" ${required ? "required" : ""}></div>`).join("")}
        <div class="form-group"><label for="lp-interestMethod">Interest method</label><select id="lp-interestMethod" name="interestMethod">
          <option value="reducing_balance" ${p?.interestMethod === "reducing_balance" ? "selected" : ""}>Reducing balance</option>
          <option value="flat" ${p?.interestMethod === "flat" ? "selected" : ""}>Flat interest</option></select></div>
        <div class="form-group"><label for="lp-frequency">Repayment frequency</label><select id="lp-frequency" name="repaymentFrequency">
          ${["monthly", "biweekly", "weekly"].map(f => `<option value="${f}" ${p?.repaymentFrequency === f ? "selected" : ""}>${f}</option>`).join("")}</select></div>
        <div class="form-group"><label for="lp-status">Status</label><select id="lp-status" name="status">
          <option value="active" ${p?.status !== "inactive" ? "selected" : ""}>Active</option>
          <option value="inactive" ${p?.status === "inactive" ? "selected" : ""}>Inactive</option></select></div>
        <div class="form-group"><label for="lp-guarantor">Require guarantor</label><select id="lp-guarantor" name="requireGuarantor">
          <option value="false" ${p?.requireGuarantor !== true ? "selected" : ""}>No</option>
          <option value="true" ${p?.requireGuarantor === true ? "selected" : ""}>Yes</option></select></div>
        <div class="form-group"><label for="lp-collateral">Require collateral</label><select id="lp-collateral" name="requireCollateral">
          <option value="false" ${p?.requireCollateral !== true ? "selected" : ""}>No</option>
          <option value="true" ${p?.requireCollateral === true ? "selected" : ""}>Yes</option></select></div>
      </div>`,
      footer: `<button type="submit" class="btn btn--primary">Save product</button>`,
      onSubmit: async e => {
        e.preventDefault();
        const payload = {};
        U.qsa("[name]", e.target).forEach(el => { payload[el.name] = el.value.trim(); });
        payload.requireGuarantor = payload.requireGuarantor === "true";
        payload.requireCollateral = payload.requireCollateral === "true";
        try {
          if (p) await API.updateLoanProduct({ ...payload, productId: p.productId });
          else await API.createLoanProduct(payload);
          closeModal();
          U.toast(p ? "Loan product updated and audited." : "Loan product created.", "success");
          await loadProducts();
        } catch (err) { U.toast(U.friendlyError(err), "error"); }
      }
    });
  }

  /* --------------------------- Applications ------------------------------- */
  function renderApplications(items) {
    const host = U.qs("#applications-list");
    if (!items.length) {
      host.innerHTML = U.emptyState("No applications", "Submit a loan application to begin the assessment workflow.", "file-text");
      return;
    }
    const actions = {
      submitted: `<button type="button" class="btn btn--sm btn--ghost" data-assess="${U.escapeHtml(a.applicationId)}" data-permission="approve_transactions">Assess</button>`,
      assessed: `<button type="button" class="btn btn--sm btn--primary" data-approve="${U.escapeHtml(a.applicationId)}" data-permission="approve_transactions">Approve</button>`,
      approved: `<button type="button" class="btn btn--sm btn--primary" data-disburse="${U.escapeHtml(a.applicationId)}" data-permission="disburse_loans">Disburse</button>`,
      disbursed: `<button type="button" class="btn btn--sm btn--ghost" data-view-loan="${U.escapeHtml(a.loanId)}">View loan</button>`
    };
    host.innerHTML = `<div class="table-wrap"><table class="data-table">
      <thead><tr><th>Application</th><th>Customer</th><th>Product</th><th class="num">Requested</th><th class="num">Term</th><th>Status</th><th>Submitted</th><th>Actions</th></tr></thead>
      <tbody>${items.map(a => `<tr>
        <td><code>${U.escapeHtml(a.applicationId)}</code></td>
        <td><strong>${U.escapeHtml(a.customerName || a.customerId)}</strong><br><small class="muted">${U.escapeHtml(a.customerId)}</small></td>
        <td>${U.escapeHtml(productName(a.productId))}</td>
        <td class="num">${U.escapeHtml(U.formatMoney(a.requestedPrincipalUnits))}</td>
        <td class="num">${a.requestedTermMonths} mo</td>
        <td>${badge(a.status)}</td>
        <td>${U.escapeHtml(U.formatDate(a.createdAt))}</td>
        <td><div class="filter-actions">${actions[a.status] || ""}
          ${["submitted", "under_review", "assessed", "approved"].includes(a.status)
            ? `<button type="button" class="btn btn--sm btn--ghost" data-reject="${U.escapeHtml(a.applicationId)}" data-permission="approve_transactions">Reject</button>` : ""}
        </div></td>
      </tr>`).join("")}</tbody></table></div>`;
    P.applyGating(host);
    U.qsa("[data-assess]", host).forEach(b => b.addEventListener("click", () => openAssessDialog(b.dataset.assess)));
    U.qsa("[data-approve]", host).forEach(b => b.addEventListener("click", () => openApproveDialog(b.dataset.approve)));
    U.qsa("[data-reject]", host).forEach(b => b.addEventListener("click", () => rejectApplication(b.dataset.reject)));
    U.qsa("[data-disburse]", host).forEach(b => b.addEventListener("click", () => disburseApplication(b.dataset.disburse)));
    U.qsa("[data-view-loan]", host).forEach(b => b.addEventListener("click", () => openLoanDetail(b.dataset.viewLoan)));
    U.refreshIcons(host);
  }

  async function loadApplications() {
    const host = U.qs("#applications-list");
    U.setLoading(host, true, "Loading applications…");
    try {
      const res = await API.searchLoanApplications({
        status: U.qs("#app-status").value,
        customerId: U.qs("#app-customer").value.trim(),
        cursor: appCursorStack[appPage] || "",
        pageSize: 15
      });
      U.setLoading(host, false);
      appHasMore = Boolean(res.hasMore);
      if (appHasMore && appCursorStack.length <= appPage + 1) appCursorStack.push(res.nextCursor);
      renderApplications(res.items || []);
      U.qs("#app-prev").disabled = appPage === 0;
      U.qs("#app-next").disabled = !appHasMore;
    } catch (err) {
      U.setLoading(host, false);
      host.innerHTML = U.emptyState("Unable to load applications", U.friendlyError(err), "alert-circle");
      U.toast(U.friendlyError(err), "error");
    }
  }

  function openApplicationDialog() {
    const active = products.filter(p => p.status === "active");
    if (!active.length) { U.toast("Create an active loan product first.", "warning"); return; }
    openModal({
      title: "New loan application",
      body: `<div class="form-group"><label for="la-customer">Customer ID *</label><input id="la-customer" required placeholder="CUS00001"></div>
        <div class="form-group"><label for="la-product">Loan product *</label><select id="la-product" required>
          ${active.map(p => `<option value="${U.escapeHtml(p.productId)}">${U.escapeHtml(p.name)} — ${U.escapeHtml(U.formatMoney(p.minPrincipalUnits))} to ${U.escapeHtml(U.formatMoney(p.maxPrincipalUnits))}, ${p.minTermMonths}–${p.maxTermMonths} mo</option>`).join("")}</select></div>
        <div class="form-grid">
          <div class="form-group"><label for="la-principal">Requested principal (UGX) *</label><input id="la-principal" inputmode="numeric" required></div>
          <div class="form-group"><label for="la-term">Term (months) *</label><input id="la-term" type="number" min="1" max="240" required value="12"></div>
        </div>
        <div class="form-group"><label for="la-purpose">Loan purpose *</label><textarea id="la-purpose" rows="2" required maxlength="300"></textarea></div>
        <div class="form-group"><label for="la-notes">Notes</label><textarea id="la-notes" rows="2" maxlength="500"></textarea></div>`,
      footer: `<button type="submit" class="btn btn--primary">Submit application</button>`,
      onSubmit: async e => {
        e.preventDefault();
        try {
          const requestedPrincipalUnits = parseAmount(U.qs("#la-principal").value, "Requested principal");
          const res = await API.createLoanApplication({
            customerId: U.qs("#la-customer").value.trim(),
            productId: U.qs("#la-product").value,
            requestedPrincipalUnits,
            termMonths: Number(U.qs("#la-term").value),
            purpose: U.qs("#la-purpose").value.trim(),
            notes: U.qs("#la-notes").value.trim()
          });
          closeModal();
          U.toast(`Application ${res.applicationId} submitted. Indicative total repayable: ${U.formatMoney(res.preview.total)}.`, "success");
          await loadApplications();
        } catch (err) { U.toast(U.friendlyError(err), "error"); }
      }
    });
    U.qs("#la-customer").focus();
  }

  async function openAssessDialog(applicationId) {
    let app = null;
    try {
      const res = await API.searchLoanApplications({ pageSize: 25 });
      app = (res.items || []).find(a => a.applicationId === applicationId) || null;
    } catch (_) {}
    openModal({
      title: `Assess ${applicationId}`,
      body: `${app ? `<p class="muted">${U.escapeHtml(app.customerName || app.customerId)} · requested ${U.escapeHtml(U.formatMoney(app.requestedPrincipalUnits))} for ${app.requestedTermMonths} months · ${U.escapeHtml(productName(app.productId))}</p>` : ""}
        <div class="form-group"><label for="as-risk">Risk rating *</label><select id="as-risk" required>
          <option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select></div>
        <div class="form-grid">
          <div class="form-group"><label for="as-principal">Recommended principal (UGX, optional)</label><input id="as-principal" inputmode="numeric"></div>
          <div class="form-group"><label for="as-term">Recommended term (months, optional)</label><input id="as-term" type="number" min="1" max="240"></div>
        </div>
        <div class="form-group"><label for="as-notes">Assessment notes *</label><textarea id="as-notes" rows="3" required maxlength="1000"></textarea></div>`,
      footer: `<button type="submit" class="btn btn--primary">Record assessment</button>`,
      onSubmit: async e => {
        e.preventDefault();
        const payload = { applicationId, riskRating: U.qs("#as-risk").value, assessmentNotes: U.qs("#as-notes").value.trim() };
        if (U.qs("#as-principal").value.trim()) payload.recommendedPrincipalUnits = U.qs("#as-principal").value.trim();
        if (U.qs("#as-term").value.trim()) payload.recommendedTermMonths = Number(U.qs("#as-term").value);
        try {
          await API.assessLoanApplication(payload);
          closeModal();
          U.toast("Assessment recorded and audited.", "success");
          await loadApplications();
        } catch (err) { U.toast(U.friendlyError(err), "error"); }
      }
    });
  }

  async function openApproveDialog(applicationId) {
    let app = null;
    try {
      const res = await API.searchLoanApplications({ pageSize: 25 });
      app = (res.items || []).find(a => a.applicationId === applicationId) || null;
    } catch (_) {}
    const suggested = app?.assessment?.recommendedPrincipalUnits || app?.requestedPrincipalUnits || "";
    const term = app?.assessment?.recommendedTermMonths || app?.requestedTermMonths || 12;
    openModal({
      title: `Approve ${applicationId}`,
      body: `${app ? `<p class="muted">${U.escapeHtml(app.customerName || app.customerId)} · ${U.escapeHtml(productName(app.productId))} · risk: ${U.escapeHtml(app.assessment?.riskRating || "not assessed")}</p>` : ""}
        <div class="form-grid">
          <div class="form-group"><label for="ap-principal">Approved principal (UGX) *</label><input id="ap-principal" inputmode="numeric" required value="${U.escapeHtml(suggested)}"></div>
          <div class="form-group"><label for="ap-term">Approved term (months) *</label><input id="ap-term" type="number" min="1" max="240" required value="${term}"></div>
        </div>
        <div class="form-group"><label for="ap-rate">Interest rate override (%) — optional</label><input id="ap-rate" inputmode="decimal"></div>
        <div class="form-group"><label for="ap-notes">Approval notes / conditions</label><textarea id="ap-notes" rows="2" maxlength="1000"></textarea></div>`,
      footer: `<button type="submit" class="btn btn--primary">Approve application</button>`,
      onSubmit: async e => {
        e.preventDefault();
        const payload = {
          applicationId,
          approvedPrincipalUnits: U.qs("#ap-principal").value.trim(),
          approvedTermMonths: Number(U.qs("#ap-term").value),
          approvalNotes: U.qs("#ap-notes").value.trim()
        };
        if (U.qs("#ap-rate").value.trim()) payload.interestRateAnnualBps = U.qs("#ap-rate").value.trim();
        try {
          const res = await API.approveLoanApplication(payload);
          closeModal();
          U.toast(`Approved: ${res.approval.instalmentCount} instalments, first ${U.formatMoney(res.approval.firstInstalmentUnits)}, total repayable ${U.formatMoney(res.approval.total)}.`, "success");
          await loadApplications();
        } catch (err) { U.toast(U.friendlyError(err), "error"); }
      }
    });
  }

  async function rejectApplication(applicationId) {
    const reason = await U.promptDialog({
      title: `Reject ${applicationId}`, label: "Rejection reason (required, recorded in audit log)",
      placeholder: "Explain why the application is rejected", confirmLabel: "Reject application", danger: true
    });
    if (!reason) return;
    try {
      await API.rejectLoanApplication({ applicationId, reason });
      U.toast("Application rejected and audited.", "success");
      await loadApplications();
    } catch (err) { U.toast(U.friendlyError(err), "error"); }
  }

  async function disburseApplication(applicationId) {
    const ok = await U.confirmDialog({
      title: `Disburse ${applicationId}`,
      message: "This will create an immutable loan account and repayment schedule. Disbursement cannot be undone except through audited reversal entries in a later phase.",
      confirmLabel: "Disburse loan"
    });
    if (!ok) return;
    try {
      const res = await API.disburseLoan({ applicationId, paymentMethod: "cash", idempotencyKey: idempotencyKey() });
      U.toast(res.duplicate ? `Loan ${res.loanId} was already disbursed.` : `Loan ${res.loanId} disbursed with ${res.instalmentCount} instalments.`, "success");
      await loadApplications();
      await loadLoans();
      await openLoanDetail(res.loanId);
    } catch (err) { U.toast(U.friendlyError(err), "error"); }
  }

  /* --------------------------- Disbursed loans ---------------------------- */
  function renderLoans(items) {
    const host = U.qs("#loans-list");
    if (!items.length) {
      host.innerHTML = U.emptyState("No disbursed loans", "Approve and disburse an application to create a loan account.", "banknote");
      return;
    }
    host.innerHTML = `<div class="table-wrap"><table class="data-table">
      <thead><tr><th>Loan no.</th><th>Customer</th><th>Product</th><th class="num">Principal</th><th class="num">Outstanding</th><th class="num">Arrears</th><th>Status</th><th>Disbursed</th><th>Action</th></tr></thead>
      <tbody>${items.map(l => `<tr>
        <td><code>${U.escapeHtml(l.loanId)}</code></td>
        <td><strong>${U.escapeHtml(l.customerName || l.customerId)}</strong><br><small class="muted">${U.escapeHtml(l.customerId)}</small></td>
        <td>${U.escapeHtml(productName(l.productId))}</td>
        <td class="num">${U.escapeHtml(U.formatMoney(l.principalUnits))}</td>
        <td class="num"><strong>${U.escapeHtml(U.formatMoney(l.derivedOutstandingUnits))}</strong></td>
        <td class="num">${l.derivedArrearsUnits > 0 ? `<span class="badge badge--danger">${U.escapeHtml(U.formatMoney(l.derivedArrearsUnits))}</span>` : "—"}</td>
        <td>${badge(l.status)}</td>
        <td>${U.escapeHtml(U.formatDate(l.disbursedAt))}</td>
        <td><button type="button" class="btn btn--sm btn--ghost" data-open-loan="${U.escapeHtml(l.loanId)}">Open details</button></td>
      </tr>`).join("")}</tbody></table></div>`;
    U.qsa("[data-open-loan]", host).forEach(b => b.addEventListener("click", () => openLoanDetail(b.dataset.openLoan)));
    U.refreshIcons(host);
  }

  async function loadLoans() {
    const host = U.qs("#loans-list");
    U.setLoading(host, true, "Loading loans…");
    try {
      const res = await API.searchLoans({
        query: U.qs("#ln-q").value,
        status: U.qs("#ln-status").value,
        productId: U.qs("#ln-product").value,
        arrearsOnly: U.qs("#ln-arrears").value === "yes",
        cursor: loanCursorStack[loanPage] || "",
        pageSize: 15
      });
      U.setLoading(host, false);
      loanHasMore = Boolean(res.hasMore);
      if (loanHasMore && loanCursorStack.length <= loanPage + 1) loanCursorStack.push(res.nextCursor);
      renderLoans(res.items || []);
      U.qs("#ln-prev").disabled = loanPage === 0;
      U.qs("#ln-next").disabled = !loanHasMore;
    } catch (err) {
      U.setLoading(host, false);
      host.innerHTML = U.emptyState("Unable to load loans", U.friendlyError(err), "alert-circle");
      U.toast(U.friendlyError(err), "error");
    }
  }

  function switchDetailTab(tab) {
    U.qsa("[data-detail-tab]").forEach(b => b.classList.toggle("tab--active", b.dataset.detailTab === tab));
    U.qsa("[data-detail-panel]").forEach(p => { p.hidden = p.dataset.detailPanel !== tab; });
    U.refreshIcons();
  }

  async function openLoanDetail(loanId) {
    activeLoanId = loanId;
    U.qs("#loan-detail").hidden = false;
    U.setLoading("#loan-detail-summary", true, "Loading loan…");
    try {
      const bundle = await API.getLoan(loanId);
      U.setLoading("#loan-detail-summary", false);
      renderLoanDetail(bundle);
      U.qs("#loan-detail").scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (err) {
      U.setLoading("#loan-detail-summary", false);
      U.toast(U.friendlyError(err), "error");
      U.qs("#loan-detail").hidden = true;
    }
  }

  function renderLoanDetail(b) {
    activeBundle = b;
    const l = b.loan;
    U.qs("#loan-detail-title").textContent = `${l.loanId} · ${b.customer?.fullName || l.customerId}`;
    U.qs("#loan-detail-summary").innerHTML = `
      <article class="card card--pad"><h3>Loan terms</h3><dl class="detail-list">
        <div class="detail-row"><dt>Loan number</dt><dd><code>${U.escapeHtml(l.loanId)}</code></dd></div>
        <div class="detail-row"><dt>Customer</dt><dd>${U.escapeHtml(b.customer?.fullName || l.customerId)} · ${U.escapeHtml(b.customer?.phone || "")}</dd></div>
        <div class="detail-row"><dt>Product</dt><dd>${U.escapeHtml(b.product?.name || productName(l.productId))}</dd></div>
        <div class="detail-row"><dt>Principal disbursed</dt><dd><strong>${U.escapeHtml(U.formatMoney(l.principalUnits))}</strong></dd></div>
        <div class="detail-row"><dt>Interest</dt><dd>${(l.interestRateAnnualBps / 100).toFixed(2)}% p.a. · ${U.escapeHtml(l.interestMethod.replace(/_/g, " "))}</dd></div>
        <div class="detail-row"><dt>Term / frequency</dt><dd>${l.termMonths} months · ${U.escapeHtml(l.repaymentFrequency)} (${b.position.instalmentCount} instalments)</dd></div>
        <div class="detail-row"><dt>Disbursed</dt><dd>${U.escapeHtml(U.formatDate(l.disbursedAt))} · ${U.escapeHtml(l.paymentMethod || "—")}</dd></div>
        <div class="detail-row"><dt>Status</dt><dd>${badge(l.status)}</dd></div>
      </dl></article>
      <article class="card card--pad"><h3>Derived position</h3><dl class="detail-list">
        <div class="detail-row"><dt>Total scheduled</dt><dd>${U.escapeHtml(U.formatMoney(l.scheduledTotalUnits))}</dd></div>
        <div class="detail-row"><dt>Outstanding principal</dt><dd>${U.escapeHtml(U.formatMoney(b.position.outstanding.principal))}</dd></div>
        <div class="detail-row"><dt>Outstanding interest</dt><dd>${U.escapeHtml(U.formatMoney(b.position.outstanding.interest))}</dd></div>
        <div class="detail-row"><dt>Outstanding fees / penalties</dt><dd>${U.escapeHtml(U.formatMoney(b.position.outstanding.fees + b.position.outstanding.penalties))}</dd></div>
        <div class="detail-row"><dt>Total outstanding</dt><dd><strong>${U.escapeHtml(U.formatMoney(b.position.outstanding.totalUnits))}</strong></dd></div>
        <div class="detail-row"><dt>Arrears</dt><dd>${b.arrears.arrearsUnits > 0 ? `<span class="badge badge--danger">${U.escapeHtml(U.formatMoney(b.arrears.arrearsUnits))} (${b.arrears.overdueInstalments} instalments, ${b.arrears.daysOverdue} days)</span>` : "None"}</dd></div>
        <div class="detail-row"><dt>Isolated overpayment</dt><dd>${U.escapeHtml(U.formatMoney(b.overpaymentUnits))}</dd></div>
        <div class="detail-row"><dt>Posted payments / reversals</dt><dd>${b.position.paid.paymentCount} / ${b.position.paid.reversalCount}</dd></div>
      </dl></article>`;

    U.qs("#loan-detail-notices").innerHTML = (b.truncated
      ? `<div class="notice notice--info">Large history: displaying a bounded posting set. Contact an administrator for an authoritative ledger reconciliation.</div>`
      : "") + (b.mismatch
        ? `<div class="notice notice--info">Schedule reconciliation flag: scheduled principal differs from the loan memo. Contact an administrator.</div>` : "");

    U.qs("#detail-schedule").innerHTML = `<div class="table-wrap"><table class="data-table">
      <thead><tr><th>#</th><th>Due date</th><th class="num">Principal</th><th class="num">Interest</th><th class="num">Fees</th><th class="num">Total due</th><th class="num">Paid</th><th class="num">Balance</th><th>Status</th></tr></thead>
      <tbody>${b.schedule.map(r => `<tr>
        <td>${r.instalmentNumber}</td><td>${U.escapeHtml(r.dueDate)}</td>
        <td class="num">${U.escapeHtml(U.formatMoney(r.principalDue))}</td>
        <td class="num">${U.escapeHtml(U.formatMoney(r.interestDue))}</td>
        <td class="num">${U.escapeHtml(U.formatMoney(r.fees))}</td>
        <td class="num">${U.escapeHtml(U.formatMoney(r.totalDue))}</td>
        <td class="num">${U.escapeHtml(U.formatMoney(r.amountPaid))}</td>
        <td class="num">${U.escapeHtml(U.formatMoney(r.outstandingUnits))}</td>
        <td>${badge(r.status)}</td>
      </tr>`).join("")}</tbody></table></div>`;

    U.qs("#detail-repayments").innerHTML = b.repayments.length
      ? `<div class="table-wrap"><table class="data-table">
          <thead><tr><th>Date</th><th>Reference</th><th>Type</th><th class="num">Amount</th><th class="num">Principal</th><th class="num">Interest</th><th class="num">Fees</th><th>Notes</th><th>Actions</th></tr></thead>
          <tbody>${b.repayments.slice().reverse().map(r => `<tr>
            <td>${U.escapeHtml(r.postedDate)}</td><td><code>${U.escapeHtml(r.reference)}</code></td>
            <td>${badge(r.type)}</td><td class="num">${U.escapeHtml(U.formatMoney(r.amountUnits))}</td>
            <td class="num">${U.escapeHtml(U.formatMoney(r.allocations.principal))}</td>
            <td class="num">${U.escapeHtml(U.formatMoney(r.allocations.interest))}</td>
            <td class="num">${U.escapeHtml(U.formatMoney(r.allocations.fees + r.allocations.penalties))}</td>
            <td>${U.escapeHtml(r.notes || "—")}</td>
            <td><button type="button" class="btn btn--sm btn--ghost" data-ln-receipt="${U.escapeHtml(r.repaymentId)}">Receipt</button>
              ${P.has("reverse_transactions") && r.type === "payment" ? `<button type="button" class="btn btn--sm btn--ghost" data-ln-reverse="${U.escapeHtml(r.repaymentId)}" data-ref="${U.escapeHtml(r.reference)}">Reverse</button>` : ""}</td>
          </tr>`).join("")}</tbody></table></div>`
      : U.emptyState("No posted repayments", "Record a repayment to allocate funds across penalties, fees, interest and principal.", "arrow-down-left");
    U.qsa("[data-ln-receipt]", U.qs("#detail-repayments")).forEach(btn => btn.addEventListener("click", () => openReceipt(btn.dataset.lnReceipt)));
    U.qsa("[data-ln-reverse]", U.qs("#detail-repayments")).forEach(btn => btn.addEventListener("click", () => reverseRepayment(btn.dataset.lnReverse, btn.dataset.ref)));

    renderSecurity(b);
    P.applyGating(U.qs("#loan-detail"));
    U.refreshIcons(U.qs("#loan-detail"));
  }

  function renderSecurity(b) {
    U.qs("#guarantors-list").innerHTML = b.guarantors.length
      ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>Name</th><th>Phone</th><th>National ID</th><th>Relationship</th><th>Address</th></tr></thead>
        <tbody>${b.guarantors.map(g => `<tr><td>${U.escapeHtml(g.fullName)}</td><td>${U.escapeHtml(g.phone || "—")}</td><td>${U.escapeHtml(g.nationalId || "—")}</td><td>${U.escapeHtml(g.relationship || "—")}</td><td>${U.escapeHtml(g.address || "—")}</td></tr>`).join("")}</tbody></table></div>`
      : U.emptyState("No guarantors recorded", "Add guarantors where required by the loan product.", "user-check");
    U.qs("#collateral-list").innerHTML = b.collateral.length
      ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>Type</th><th>Description</th><th>Serial / reg.</th><th class="num">Valuation</th><th>Location</th><th>Status</th><th>Action</th></tr></thead>
        <tbody>${b.collateral.map(c => `<tr><td>${U.escapeHtml(c.collateralType)}</td><td>${U.escapeHtml(c.description)}</td><td>${U.escapeHtml(c.serialNumber || "—")}</td><td class="num">${U.escapeHtml(U.formatMoney(c.valuationUnits))}</td><td>${U.escapeHtml(c.location || "—")}</td><td>${badge(c.status)}</td>
          <td>${c.status === "held" && P.has("approve_transactions") ? `<button type="button" class="btn btn--sm btn--ghost" data-release-collateral="${U.escapeHtml(c.collateralId)}">Release</button>` : "—"}</td></tr>`).join("")}</tbody></table></div>`
      : U.emptyState("No collateral recorded", "Add collateral where required by the loan product.", "shield");
    U.qsa("[data-release-collateral]", U.qs("#collateral-list")).forEach(btn => btn.addEventListener("click", async () => {
      const reason = await U.promptDialog({ title: "Release collateral", label: "Reason (required, audited)", confirmLabel: "Release collateral", danger: true });
      if (!reason) return;
      try {
        await API.releaseCollateral({ collateralId: btn.dataset.releaseCollateral, reason });
        U.toast("Collateral released and audited.", "success");
        await openLoanDetail(activeLoanId);
      } catch (err) { U.toast(U.friendlyError(err), "error"); }
    }));
    U.refreshIcons(U.qs("#detail-security"));
  }

  function openRepaymentDialog() {
    openModal({
      title: `Record repayment · ${activeLoanId}`,
      body: `<p class="muted">Total outstanding <strong>${U.escapeHtml(U.formatMoney(activeBundle?.position.outstanding.totalUnits || 0))}</strong> · arrears <strong>${U.escapeHtml(U.formatMoney(activeBundle?.arrears.arrearsUnits || 0))}</strong>. Allocation priority: penalties → fees → interest → principal; overpayments are isolated.</p>
        <div class="form-grid">
          <div class="form-group"><label for="rp-amount">Amount received (UGX) *</label><input id="rp-amount" inputmode="numeric" required></div>
          <div class="form-group"><label for="rp-method">Payment method *</label><select id="rp-method" required>
            ${["cash", "bank_transfer", "mobile_money", "cheque", "other"].map(m => `<option value="${m}">${m.replace(/_/g, " ")}</option>`).join("")}</select></div>
        </div>
        <div class="form-group"><label for="rp-notes">Notes</label><textarea id="rp-notes" rows="2" maxlength="500"></textarea></div>`,
      footer: `<button type="submit" class="btn btn--primary">Post repayment</button>`,
      onSubmit: async e => {
        e.preventDefault();
        try {
          const amountUnits = parseAmount(U.qs("#rp-amount").value, "Repayment amount");
          const res = await API.recordLoanRepayment({
            loanId: activeLoanId, amountUnits,
            paymentMethod: U.qs("#rp-method").value,
            notes: U.qs("#rp-notes").value.trim(),
            idempotencyKey: idempotencyKey()
          });
          closeModal();
          U.toast(res.duplicate ? "Duplicate request ignored." : `Repayment ${res.repayment.reference} posted; outstanding ${U.formatMoney(res.totalOutstanding)}.`, "success");
          await openLoanDetail(activeLoanId);
          await loadLoans();
        } catch (err) { U.toast(U.friendlyError(err), "error"); }
      }
    });
    U.qs("#rp-amount").focus();
  }

  async function reverseRepayment(repaymentId, reference) {
    const reason = await U.promptDialog({
      title: `Reverse ${reference}`, label: "Reason (required, recorded in audit log)",
      placeholder: "Explain why this posted repayment is being reversed", confirmLabel: "Post reversal", danger: true
    });
    if (!reason) return;
    try {
      const res = await API.reverseLoanRepayment({ repaymentId, reason });
      U.toast(`Reversal ${res.reversal.reference} posted; original entry preserved.`, "success");
      await openLoanDetail(activeLoanId);
      await loadLoans();
    } catch (err) { U.toast(U.friendlyError(err), "error"); }
  }

  function openGuarantorDialog() {
    openModal({
      title: "Add guarantor",
      body: `<div class="form-grid">
          <div class="form-group"><label for="g-name">Full name *</label><input id="g-name" required maxlength="200"></div>
          <div class="form-group"><label for="g-phone">Telephone</label><input id="g-phone" maxlength="30"></div>
          <div class="form-group"><label for="g-nid">National ID</label><input id="g-nid" maxlength="40"></div>
          <div class="form-group"><label for="g-rel">Relationship</label><input id="g-rel" maxlength="100"></div>
        </div>
        <div class="form-group"><label for="g-address">Address</label><input id="g-address" maxlength="300"></div>
        <div class="form-grid">
          <div class="form-group"><label for="g-income">Monthly income (UGX, optional)</label><input id="g-income" inputmode="numeric"></div>
          <div class="form-group"><label for="g-commit">Existing commitments (UGX, optional)</label><input id="g-commit" inputmode="numeric"></div>
        </div>`,
      footer: `<button type="submit" class="btn btn--primary">Save guarantor</button>`,
      onSubmit: async e => {
        e.preventDefault();
        const payload = {
          loanId: activeLoanId, customerId: activeBundle.loan.customerId,
          fullName: U.qs("#g-name").value.trim(), phone: U.qs("#g-phone").value.trim(),
          nationalId: U.qs("#g-nid").value.trim(), relationship: U.qs("#g-rel").value.trim(),
          address: U.qs("#g-address").value.trim()
        };
        if (U.qs("#g-income").value.trim()) payload.incomeUnits = U.qs("#g-income").value.trim();
        if (U.qs("#g-commit").value.trim()) payload.commitmentUnits = U.qs("#g-commit").value.trim();
        try {
          await API.addGuarantor(payload);
          closeModal(); U.toast("Guarantor added and audited.", "success");
          await openLoanDetail(activeLoanId);
        } catch (err) { U.toast(U.friendlyError(err), "error"); }
      }
    });
  }

  function openCollateralDialog() {
    openModal({
      title: "Add collateral",
      body: `<div class="form-grid">
          <div class="form-group"><label for="c-type">Collateral type *</label><input id="c-type" required maxlength="100" placeholder="e.g. Land title, vehicle, savings pledge"></div>
          <div class="form-group"><label for="c-valuation">Valuation (UGX) *</label><input id="c-valuation" inputmode="numeric" required></div>
        </div>
        <div class="form-group"><label for="c-desc">Description *</label><textarea id="c-desc" rows="2" required maxlength="500"></textarea></div>
        <div class="form-grid">
          <div class="form-group"><label for="c-serial">Serial / registration number</label><input id="c-serial" maxlength="120"></div>
          <div class="form-group"><label for="c-location">Location</label><input id="c-location" maxlength="300"></div>
        </div>
        <div class="form-group"><label for="c-date">Valuation date</label><input id="c-date" type="date" value="${U.todayISO()}"></div>`,
      footer: `<button type="submit" class="btn btn--primary">Save collateral</button>`,
      onSubmit: async e => {
        e.preventDefault();
        try {
          await API.addCollateral({
            loanId: activeLoanId, customerId: activeBundle.loan.customerId,
            collateralType: U.qs("#c-type").value.trim(),
            valuationUnits: U.qs("#c-valuation").value.trim(),
            description: U.qs("#c-desc").value.trim(),
            serialNumber: U.qs("#c-serial").value.trim(),
            location: U.qs("#c-location").value.trim(),
            valuationDate: U.qs("#c-date").value
          });
          closeModal(); U.toast("Collateral recorded and audited.", "success");
          await openLoanDetail(activeLoanId);
        } catch (err) { U.toast(U.friendlyError(err), "error"); }
      }
    });
  }

  /* --------------------- Statements, receipts, agreement ------------------- */
  function printHtml(html) {
    const sheet = U.qs("#loan-print");
    sheet.innerHTML = html;
    sheet.hidden = false;
    const restore = () => { sheet.hidden = true; window.removeEventListener("afterprint", restore); };
    window.addEventListener("afterprint", restore);
    setTimeout(restore, 5000);
    window.print();
  }
  function brandHeader(brand, title, subtitle) {
    return `<div class="statement-header">
      <div class="brand-lockup">${brand?.logoUrl
        ? `<img src="${U.escapeHtml(brand.logoUrl)}" alt="Organisation logo" class="brand-lockup__logo">`
        : `<span class="brand-lockup__text">${U.escapeHtml(brand?.displayName || "OCSON")}</span>`}</div>
      <h2>${U.escapeHtml(title)}</h2>
      <p>${U.escapeHtml(subtitle)}</p>
      <p class="muted">Currency: ${U.escapeHtml(brand?.currency || "UGX")} · Generated ${U.escapeHtml(U.formatDateTime(new Date()))}</p>
    </div>`;
  }

  function openStatementDialog() {
    let current = null;
    const host = openModal({
      title: "Loan statement", wide: true,
      body: `<div class="form-grid">
          <div class="form-group"><label for="lst-from">From (optional)</label><input id="lst-from" type="date"></div>
          <div class="form-group"><label for="lst-to">To (optional)</label><input id="lst-to" type="date"></div>
        </div>
        <div class="filter-actions"><button type="button" class="btn btn--primary btn--sm" data-role="generate">Generate</button></div>
        <div id="lst-preview" style="margin-top:1rem">${U.emptyState("Choose a period", "Leave dates blank for all postings, then click Generate.", "file-text")}</div>`,
      footer: `<button type="button" class="btn btn--secondary" data-role="csv" disabled>Export CSV</button>
               <button type="button" class="btn btn--primary" data-role="print" disabled>Print</button>`
    });
    const sheetHtml = st => `${brandHeader(st.branding || global.OcsonBranding.get(), "Loan statement",
      `${st.loan.loanId} · ${st.customer?.fullName || st.loan.customerId} · ${U.formatMoney(st.loan.principalUnits)} principal`)}
      ${st.rows.length ? `<div class="table-wrap"><table class="data-table">
        <thead><tr><th>Date</th><th>Reference</th><th>Type</th><th>Description</th><th class="num">Amount (UGX)</th></tr></thead>
        <tbody>${st.rows.map(r => `<tr><td>${U.escapeHtml(r.date)}</td><td><code>${U.escapeHtml(r.reference)}</code></td><td>${U.escapeHtml(r.type)}</td><td>${U.escapeHtml(r.description)}</td><td class="num">${U.escapeHtml(U.formatMoney(r.amountUnits))}</td></tr>`).join("")}</tbody></table></div>`
        : U.emptyState("No postings in this period", "Choose a wider period.")}
      <p style="margin-top:1rem"><strong>Current outstanding:</strong> ${U.escapeHtml(U.formatMoney(st.outstandingUnits))} · <strong>Arrears:</strong> ${U.escapeHtml(U.formatMoney(st.arrears.arrearsUnits))}</p>`;
    host.querySelector('[data-role="generate"]').addEventListener("click", async () => {
      const btn = host.querySelector('[data-role="generate"]');
      btn.disabled = true; btn.textContent = "Generating…";
      try {
        current = await API.getLoanStatement({ loanId: activeLoanId, from: host.querySelector("#lst-from").value, to: host.querySelector("#lst-to").value });
        host.querySelector("#lst-preview").innerHTML = sheetHtml(current);
        host.querySelector('[data-role="csv"]').disabled = false;
        host.querySelector('[data-role="print"]').disabled = false;
      } catch (err) { U.toast(U.friendlyError(err), "error"); }
      finally { btn.disabled = false; btn.textContent = "Generate"; }
    });
    host.querySelector('[data-role="csv"]').addEventListener("click", () => {
      if (!current) return;
      U.exportCSV(`Ocson-loan-${activeLoanId}-${U.todayISO()}.csv`,
        ["Date", "Reference", "Type", "Description", "Amount (UGX)"],
        current.rows.map(r => [r.date, r.reference, r.type, r.description, r.amountUnits]));
      U.toast("Loan statement exported as CSV.", "success");
    });
    host.querySelector('[data-role="print"]').addEventListener("click", () => { if (current) printHtml(sheetHtml(current)); });
  }

  async function openReceipt(repaymentId) {
    try {
      const r = await API.getLoanRepaymentReceipt(repaymentId);
      const p = r.repayment;
      printHtml(`${brandHeader(r.branding || global.OcsonBranding.get(), "Loan repayment receipt", `${r.loan?.loanId || p.loanId} · ${r.customer?.fullName || p.customerId}`)}
        <dl class="detail-list">
          <div class="detail-row"><dt>Reference</dt><dd><code>${U.escapeHtml(p.reference)}</code></dd></div>
          <div class="detail-row"><dt>Date</dt><dd>${U.escapeHtml(U.formatDate(p.postedAt))}</dd></div>
          <div class="detail-row"><dt>Type</dt><dd>${U.escapeHtml(p.type)}</dd></div>
          <div class="detail-row"><dt>Amount received</dt><dd><strong>${U.escapeHtml(U.formatMoney(p.amountUnits))}</strong></dd></div>
          <div class="detail-row"><dt>Allocated to principal</dt><dd>${U.escapeHtml(U.formatMoney(p.allocations.principal))}</dd></div>
          <div class="detail-row"><dt>Allocated to interest</dt><dd>${U.escapeHtml(U.formatMoney(p.allocations.interest))}</dd></div>
          <div class="detail-row"><dt>Allocated to fees / penalties</dt><dd>${U.escapeHtml(U.formatMoney(p.allocations.fees + p.allocations.penalties))}</dd></div>
          <div class="detail-row"><dt>Isolated overpayment</dt><dd>${U.escapeHtml(U.formatMoney(p.overpaymentUnits))}</dd></div>
          <div class="detail-row"><dt>Payment method</dt><dd>${U.escapeHtml(p.paymentMethod || "—")}</dd></div>
          <div class="detail-row"><dt>Reversal of</dt><dd>${U.escapeHtml(p.reversalOf || "—")}</dd></div>
          <div class="detail-row"><dt>Notes</dt><dd>${U.escapeHtml(p.notes || "—")}</dd></div>
          <div class="detail-row"><dt>Posted by</dt><dd>${U.escapeHtml(p.createdBy)}</dd></div>
        </dl>`);
    } catch (err) { U.toast(U.friendlyError(err), "error"); }
  }

  async function openAgreementDialog() {
    try {
      const { agreement: a } = await API.getLoanAgreementData(activeLoanId);
      const docsHtml = a.googleDocs?.configured
        ? `<div class="notice notice--info">Google Docs template configured; generation requires provisioned API credentials.</div>`
        : `<div class="notice notice--info">External Google Docs API authorisation has not been provided. This is an authoritative printable agreement generated from Firestore records; no Google Docs file has been created.</div>`;
      const html = `${brandHeader(a.branding || global.OcsonBranding.get(), "Loan agreement", `${a.loanId} · ${a.customer?.fullName || ""}`)}
        <dl class="detail-list">
          <div class="detail-row"><dt>Loan number</dt><dd><code>${U.escapeHtml(a.loanId)}</code></dd></div>
          <div class="detail-row"><dt>Borrower</dt><dd>${U.escapeHtml(a.customer?.fullName || "")} · NIN ${U.escapeHtml(a.customer?.nin || "—")}</dd></div>
          <div class="detail-row"><dt>Address</dt><dd>${U.escapeHtml([a.customer?.address, a.customer?.district].filter(Boolean).join(", ") || "—")}</dd></div>
          <div class="detail-row"><dt>Product</dt><dd>${U.escapeHtml(a.product?.name || "—")}</dd></div>
          <div class="detail-row"><dt>Principal</dt><dd><strong>${U.escapeHtml(U.formatMoney(a.terms.principalUnits))}</strong></dd></div>
          <div class="detail-row"><dt>Interest</dt><dd>${(a.terms.annualRateBps / 100).toFixed(2)}% p.a. (${U.escapeHtml(a.terms.interestMethod.replace(/_/g, " "))})</dd></div>
          <div class="detail-row"><dt>Term</dt><dd>${a.terms.termMonths} months · ${U.escapeHtml(a.terms.repaymentFrequency)} · ${a.schedule.length} instalments</dd></div>
          <div class="detail-row"><dt>Processing fee</dt><dd>${U.escapeHtml(U.formatMoney(a.terms.processingFeeUnits))}</dd></div>
          <div class="detail-row"><dt>Total interest / total repayable</dt><dd>${U.escapeHtml(U.formatMoney(a.terms.totalInterestUnits))} / <strong>${U.escapeHtml(U.formatMoney(a.terms.totalRepayableUnits))}</strong></dd></div>
          <div class="detail-row"><dt>Disbursement date</dt><dd>${U.escapeHtml(U.formatDate(a.terms.disbursedAt))}</dd></div>
        </dl>
        <h3>Guarantors</h3>
        ${a.guarantors.length ? `<ul>${a.guarantors.map(g => `<li>${U.escapeHtml(g.fullName)} · ${U.escapeHtml(g.nationalId || "—")} · ${U.escapeHtml(g.phone || "—")}</li>`).join("")}</ul>` : `<p class="muted">None recorded.</p>`}
        <h3>Collateral</h3>
        ${a.collateral.length ? `<ul>${a.collateral.map(c => `<li>${U.escapeHtml(c.collateralType)} — ${U.escapeHtml(c.description)} (${U.escapeHtml(U.formatMoney(c.valuationUnits))})</li>`).join("")}</ul>` : `<p class="muted">None recorded.</p>`}
        <h3>Repayment schedule</h3>
        <div class="table-wrap"><table class="data-table"><thead><tr><th>#</th><th>Due date</th><th class="num">Principal</th><th class="num">Interest</th><th class="num">Fees</th><th class="num">Total due</th></tr></thead>
          <tbody>${a.schedule.map(r => `<tr><td>${r.instalmentNumber}</td><td>${U.escapeHtml(r.dueDate)}</td><td class="num">${U.escapeHtml(U.formatMoney(r.principalDue))}</td><td class="num">${U.escapeHtml(U.formatMoney(r.interestDue))}</td><td class="num">${U.escapeHtml(U.formatMoney(r.fees))}</td><td class="num">${U.escapeHtml(U.formatMoney(r.totalDue))}</td></tr>`).join("")}</tbody></table></div>
        <p style="margin-top:2rem">Borrower signature: ____________________ &nbsp;&nbsp; Date: ____________</p>
        <p>Authorised signatory: ____________________ &nbsp;&nbsp; Date: ____________</p>`;
      openModal({
        title: `Loan agreement · ${activeLoanId}`, wide: true,
        body: `${docsHtml}<div style="max-height:55vh;overflow:auto">${html}</div>`,
        footer: `<button type="button" class="btn btn--primary" data-role="print">Print agreement</button>`,
        onReady: host => host.querySelector('[data-role="print"]').addEventListener("click", () => printHtml(html))
      });
    } catch (err) { U.toast(U.friendlyError(err), "error"); }
  }

  /* --------------------------------- init --------------------------------- */
  function init() {
    U.qsa(".tabs [data-tab]").forEach(b => b.addEventListener("click", () => switchMainTab(b.dataset.tab)));
    U.qsa("[data-detail-tab]").forEach(b => b.addEventListener("click", () => switchDetailTab(b.dataset.detailTab)));
    U.qs("#toggle-loan-products")?.addEventListener("click", () => {
      const s = U.qs("#loan-products-section"); s.hidden = !s.hidden; U.refreshIcons(s);
    });
    U.qs("#close-loan-products")?.addEventListener("click", () => { U.qs("#loan-products-section").hidden = true; });
    U.qs("#add-loan-product")?.addEventListener("click", () => openProductDialog());
    U.qs("#new-application")?.addEventListener("click", openApplicationDialog);
    U.qs("#app-filters")?.addEventListener("submit", e => { e.preventDefault(); appPage = 0; appCursorStack = [null]; loadApplications(); });
    U.qs("#app-prev")?.addEventListener("click", () => { if (appPage > 0) { appPage--; loadApplications(); } });
    U.qs("#app-next")?.addEventListener("click", () => { if (appHasMore) { appPage++; loadApplications(); } });
    U.qs("#loan-filters")?.addEventListener("submit", e => { e.preventDefault(); loanPage = 0; loanCursorStack = [null]; loadLoans(); });
    U.qs("#ln-q")?.addEventListener("input", U.debounce(() => { loanPage = 0; loanCursorStack = [null]; loadLoans(); }, 350));
    U.qs("#ln-clear")?.addEventListener("click", () => { U.qs("#loan-filters").reset(); loanPage = 0; loanCursorStack = [null]; loadLoans(); });
    U.qs("#ln-prev")?.addEventListener("click", () => { if (loanPage > 0) { loanPage--; loadLoans(); } });
    U.qs("#ln-next")?.addEventListener("click", () => { if (loanHasMore) { loanPage++; loadLoans(); } });
    U.qs("#close-loan-detail")?.addEventListener("click", () => { U.qs("#loan-detail").hidden = true; });
    U.qs("#detail-repay")?.addEventListener("click", openRepaymentDialog);
    U.qs("#detail-statement")?.addEventListener("click", openStatementDialog);
    U.qs("#detail-agreement")?.addEventListener("click", openAgreementDialog);
    U.qs("#add-guarantor")?.addEventListener("click", openGuarantorDialog);
    U.qs("#add-collateral")?.addEventListener("click", openCollateralDialog);
    const params = new URLSearchParams(location.search);
    if (params.get("tab") === "loans") switchMainTab("loans");
    if (params.get("loanId")) openLoanDetail(params.get("loanId"));
    P.applyGating(document.body);
    loadProducts().finally(() => Promise.all([loadApplications(), loadLoans()]));
    U.refreshIcons();
  }

  global.OcsonLoans = { init, loadApplications, loadLoans, openLoanDetail };
})(window);
