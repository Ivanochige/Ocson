/**
 * Ocson — Group Lending UI: solidarity groups, membership, meetings,
 * member-scoped savings contributions, group loan workflow and allocations.
 * Every posting is immutable server-side; corrections require audited reversals.
 */
(function (global) {
  "use strict";

  const U = global.OcsonUtils;
  const P = global.OcsonPermissions;
  const API = global.OcsonAPI;
  let products = [];
  let groupCursorStack = [null], groupPage = 0, groupHasMore = false;
  let appCursorStack = [null], appPage = 0, appHasMore = false;
  let activeGroupId = "";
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
  function parseAmount(value, label, allowZero = false) {
    const raw = String(value || "").replace(/,/g, "").trim();
    if (!/^\d+$/.test(raw)) throw new Error(`${label} must be a whole UGX amount (no decimals).`);
    const num = Number(raw);
    if (!Number.isSafeInteger(num) || (allowZero ? num < 0 : num <= 0)) {
      throw new Error(allowZero ? `${label} cannot be negative.` : `${label} must be greater than zero.`);
    }
    return num;
  }
  function badge(status) {
    const cls = {
      active: "badge--success", posted: "badge--success", approved: "badge--success",
      disbursed: "badge--info", assessed: "badge--info", submitted: "badge--info",
      under_review: "badge--warning", reversal: "badge--warning", withdrawal: "badge--warning",
      inactive: "badge--subtle", dissolved: "badge--subtle", rejected: "badge--danger"
    }[status] || "badge--subtle";
    return `<span class="badge ${cls}">${U.escapeHtml(status || "")}</span>`;
  }
  function productName(id) { return products.find(p => p.productId === id)?.name || id || "—"; }

  function switchMainTab(tab) {
    U.qsa("[data-gtab]").forEach(b => {
      const on = b.dataset.gtab === tab;
      b.classList.toggle("tab--active", on);
      b.setAttribute("aria-selected", String(on));
    });
    U.qsa(".gtab-panel").forEach(p => { p.hidden = p.id !== `gtab-${tab}`; });
    U.refreshIcons();
  }
  function switchDetailTab(tab) {
    U.qsa("[data-gdetail-tab]").forEach(b => b.classList.toggle("tab--active", b.dataset.gdetailTab === tab));
    U.qsa("[data-gdetail-panel]").forEach(p => { p.hidden = p.dataset.gdetailPanel !== tab; });
    U.refreshIcons();
  }

  /* ----------------------------- Products / groups -------------------------- */
  async function loadProducts() {
    try {
      const res = await API.listLoanProducts();
      products = res.items || [];
    } catch (err) { U.toast(U.friendlyError(err), "error"); }
  }

  function renderGroups(items) {
    const host = U.qs("#groups-list");
    if (!items.length) {
      host.innerHTML = U.emptyState("No groups found", "Create a solidarity group to begin recording members and savings.", "users-round");
      return;
    }
    host.innerHTML = `<div class="table-wrap"><table class="data-table">
      <thead><tr><th>Group no.</th><th>Name</th><th>District</th><th>Frequency</th><th class="num">Members</th><th class="num">Savings</th><th class="num">Outstanding</th><th class="num">Arrears</th><th>Status</th><th>Action</th></tr></thead>
      <tbody>${items.map(g => `<tr>
        <td><code>${U.escapeHtml(g.groupId)}</code></td>
        <td><strong>${U.escapeHtml(g.name)}</strong>${g.code ? `<br><small class="muted">${U.escapeHtml(g.code)}</small>` : ""}</td>
        <td>${U.escapeHtml(g.district || "—")}</td>
        <td>${U.escapeHtml(g.meetingFrequency)}</td>
        <td class="num">${g.derivedMemberCount}</td>
        <td class="num">${U.escapeHtml(U.formatMoney(g.derivedSavingsBalanceUnits))}</td>
        <td class="num">${U.escapeHtml(U.formatMoney(g.derivedOutstandingUnits))}</td>
        <td class="num">${g.derivedArrearsUnits > 0 ? `<span class="badge badge--danger">${U.escapeHtml(U.formatMoney(g.derivedArrearsUnits))}</span>` : "—"}</td>
        <td>${badge(g.status)}</td>
        <td><button type="button" class="btn btn--sm btn--ghost" data-open-group="${U.escapeHtml(g.groupId)}">Open</button></td>
      </tr>`).join("")}</tbody></table></div>`;
    U.qsa("[data-open-group]", host).forEach(b => b.addEventListener("click", () => openGroupDetail(b.dataset.openGroup)));
    U.refreshIcons(host);
  }

  async function loadGroups() {
    const host = U.qs("#groups-list");
    U.setLoading(host, true, "Loading groups…");
    try {
      const res = await API.searchGroups({
        query: U.qs("#g-q").value,
        status: U.qs("#g-status").value,
        district: U.qs("#g-district").value.trim(),
        startAfter: groupCursorStack[groupPage] || "",
        pageSize: 15
      });
      U.setLoading(host, false);
      groupHasMore = Boolean(res.hasMore);
      if (groupHasMore && groupCursorStack.length <= groupPage + 1) groupCursorStack.push(res.nextCursor);
      renderGroups(res.items || []);
      U.qs("#g-prev").disabled = groupPage === 0;
      U.qs("#g-next").disabled = !groupHasMore;
    } catch (err) {
      U.setLoading(host, false);
      host.innerHTML = U.emptyState("Unable to load groups", U.friendlyError(err), "alert-circle");
      U.toast(U.friendlyError(err), "error");
    }
  }

  function openGroupDialog(g = null) {
    openModal({
      title: g ? `Edit group ${g.groupId}` : "New group", wide: true,
      body: `<div class="form-grid">
          <div class="form-group"><label for="gp-name">Group name *</label><input id="gp-name" required maxlength="200" value="${U.escapeHtml(g?.name || "")}"></div>
          <div class="form-group"><label for="gp-code">Group code</label><input id="gp-code" maxlength="40" value="${U.escapeHtml(g?.code || "")}"></div>
          <div class="form-group"><label for="gp-district">District</label><input id="gp-district" maxlength="100" value="${U.escapeHtml(g?.district || "")}"></div>
          <div class="form-group"><label for="gp-freq">Meeting frequency</label><select id="gp-freq">
            ${["weekly", "biweekly", "monthly"].map(f => `<option value="${f}" ${g?.meetingFrequency === f ? "selected" : ""}>${f}</option>`).join("")}</select></div>
          <div class="form-group"><label for="gp-min">Minimum members</label><input id="gp-min" inputmode="numeric" value="${g?.minMembers ?? 0}"></div>
          <div class="form-group"><label for="gp-max">Maximum members</label><input id="gp-max" inputmode="numeric" value="${g?.maxMembers ?? 0}"></div>
          <div class="form-group"><label for="gp-chair">Chairperson customer ID</label><input id="gp-chair" maxlength="150" value="${U.escapeHtml(g?.chairpersonCustomerId || "")}"></div>
          <div class="form-group"><label for="gp-treas">Treasurer customer ID</label><input id="gp-treas" maxlength="150" value="${U.escapeHtml(g?.treasurerCustomerId || "")}"></div>
          <div class="form-group"><label for="gp-sec">Secretary customer ID</label><input id="gp-sec" maxlength="150" value="${U.escapeHtml(g?.secretaryCustomerId || "")}"></div>
          ${g ? `<div class="form-group"><label for="gp-status">Status</label><select id="gp-status">
            ${["active", "inactive", "dissolved"].map(s => `<option value="${s}" ${g.status === s ? "selected" : ""}>${s}</option>`).join("")}</select></div>` : ""}
        </div>
        <div class="form-group"><label for="gp-desc">Description</label><textarea id="gp-desc" rows="2" maxlength="1000">${U.escapeHtml(g?.description || "")}</textarea></div>`,
      footer: `<button type="submit" class="btn btn--primary">${g ? "Save group" : "Create group"}</button>`,
      onSubmit: async e => {
        e.preventDefault();
        const payload = {
          name: U.qs("#gp-name").value.trim(), code: U.qs("#gp-code").value.trim(),
          district: U.qs("#gp-district").value.trim(), meetingFrequency: U.qs("#gp-freq").value,
          minMembers: Number(U.qs("#gp-min").value || 0), maxMembers: Number(U.qs("#gp-max").value || 0),
          chairpersonCustomerId: U.qs("#gp-chair").value.trim(),
          treasurerCustomerId: U.qs("#gp-treas").value.trim(),
          secretaryCustomerId: U.qs("#gp-sec").value.trim(),
          description: U.qs("#gp-desc").value.trim()
        };
        try {
          if (g) {
            payload.groupId = g.groupId;
            payload.status = U.qs("#gp-status").value;
            await API.updateGroup(payload);
          } else {
            await API.createGroup(payload);
          }
          closeModal();
          U.toast(g ? "Group updated and audited." : "Group created.", "success");
          await loadGroups();
          if (g && activeGroupId === g.groupId) await openGroupDetail(g.groupId);
        } catch (err) { U.toast(U.friendlyError(err), "error"); }
      }
    });
  }

  /* ------------------------- Group loan applications ----------------------- */
  function renderGroupApps(items) {
    const host = U.qs("#group-apps-list");
    if (!items.length) {
      host.innerHTML = U.emptyState("No group applications", "Submit a group loan application after adding at least two active members.", "file-text");
      return;
    }
    host.innerHTML = `<div class="table-wrap"><table class="data-table">
      <thead><tr><th>Application</th><th>Group</th><th>Product</th><th class="num">Requested</th><th class="num">Term</th><th class="num">Members</th><th>Status</th><th>Actions</th></tr></thead>
      <tbody>${items.map(a => `<tr>
        <td><code>${U.escapeHtml(a.applicationId)}</code></td>
        <td><strong>${U.escapeHtml(a.groupName || a.groupId)}</strong><br><small class="muted">${U.escapeHtml(a.groupId)}</small></td>
        <td>${U.escapeHtml(productName(a.productId))}</td>
        <td class="num">${U.escapeHtml(U.formatMoney(a.requestedPrincipalUnits))}</td>
        <td class="num">${a.requestedTermMonths} mo</td>
        <td class="num">${(a.requestedAllocations || []).length}</td>
        <td>${badge(a.status)}</td>
        <td><div class="filter-actions">
          ${a.status === "submitted" ? `<button type="button" class="btn btn--sm btn--ghost" data-gassess="${U.escapeHtml(a.applicationId)}" data-permission="approve_transactions">Assess</button>` : ""}
          ${a.status === "assessed" ? `<button type="button" class="btn btn--sm btn--primary" data-gapprove="${U.escapeHtml(a.applicationId)}" data-permission="approve_transactions">Approve</button>` : ""}
          ${a.status === "approved" ? `<button type="button" class="btn btn--sm btn--primary" data-gdisburse="${U.escapeHtml(a.applicationId)}" data-permission="disburse_loans">Disburse</button>` : ""}
          ${["submitted", "assessed", "approved"].includes(a.status) ? `<button type="button" class="btn btn--sm btn--ghost" data-greject="${U.escapeHtml(a.applicationId)}" data-permission="approve_transactions">Reject</button>` : ""}
          <button type="button" class="btn btn--sm btn--ghost" data-gopen="${U.escapeHtml(a.groupId)}">Group</button>
        </div></td>
      </tr>`).join("")}</tbody></table></div>`;
    P.applyGating(host);
    U.qsa("[data-gassess]", host).forEach(b => b.addEventListener("click", () => openAssessDialog(b.dataset.gassess)));
    U.qsa("[data-gapprove]", host).forEach(b => b.addEventListener("click", () => openApproveDialog(b.dataset.gapprove)));
    U.qsa("[data-greject]", host).forEach(b => b.addEventListener("click", () => rejectApp(b.dataset.greject)));
    U.qsa("[data-gdisburse]", host).forEach(b => b.addEventListener("click", () => disburseApp(b.dataset.gdisburse)));
    U.qsa("[data-gopen]", host).forEach(b => b.addEventListener("click", () => openGroupDetail(b.dataset.gopen)));
    U.refreshIcons(host);
  }

  async function loadGroupApps() {
    const host = U.qs("#group-apps-list");
    U.setLoading(host, true, "Loading group applications…");
    try {
      const res = await API.searchGroupLoanApplications({
        status: U.qs("#gapp-status").value,
        groupId: U.qs("#gapp-group").value.trim(),
        cursor: appCursorStack[appPage] || "",
        pageSize: 15
      });
      U.setLoading(host, false);
      appHasMore = Boolean(res.hasMore);
      if (appHasMore && appCursorStack.length <= appPage + 1) appCursorStack.push(res.nextCursor);
      renderGroupApps(res.items || []);
      U.qs("#gapp-prev").disabled = appPage === 0;
      U.qs("#gapp-next").disabled = !appHasMore;
    } catch (err) {
      U.setLoading(host, false);
      host.innerHTML = U.emptyState("Unable to load group applications", U.friendlyError(err), "alert-circle");
      U.toast(U.friendlyError(err), "error");
    }
  }

  async function openNewGroupAppDialog() {
    const active = products.filter(p => p.status === "active");
    if (!active.length) { U.toast("Create an active loan product first.", "warning"); return; }
    let groups = [];
    try { groups = (await API.searchGroups({ status: "active", pageSize: 50 })).items || []; }
    catch (err) { U.toast(U.friendlyError(err), "error"); return; }
    if (!groups.length) { U.toast("Create an active group first.", "warning"); return; }
    openModal({
      title: "New group loan application",
      body: `<div class="form-group"><label for="ga-group">Group *</label><select id="ga-group" required>
          ${groups.map(g => `<option value="${U.escapeHtml(g.groupId)}" ${g.groupId === activeGroupId ? "selected" : ""}>${U.escapeHtml(g.name)} (${U.escapeHtml(g.groupId)} · ${g.derivedMemberCount} members)</option>`).join("")}</select></div>
        <div class="form-group"><label for="ga-product">Loan product *</label><select id="ga-product" required>
          ${active.map(p => `<option value="${U.escapeHtml(p.productId)}">${U.escapeHtml(p.name)} — ${U.escapeHtml(U.formatMoney(p.minPrincipalUnits))} to ${U.escapeHtml(U.formatMoney(p.maxPrincipalUnits))}</option>`).join("")}</select></div>
        <div class="form-grid">
          <div class="form-group"><label for="ga-principal">Requested principal (UGX) *</label><input id="ga-principal" inputmode="numeric" required></div>
          <div class="form-group"><label for="ga-term">Term (months) *</label><input id="ga-term" type="number" min="1" max="240" required value="12"></div>
        </div>
        <div class="form-group"><label for="ga-purpose">Group loan purpose *</label><textarea id="ga-purpose" rows="2" required maxlength="500"></textarea></div>
        <p class="muted">Member allocations are distributed equally unless an explicit allocation plan is supplied by an approver. Approval requires at least two active members.</p>`,
      footer: `<button type="submit" class="btn btn--primary">Submit application</button>`,
      onSubmit: async e => {
        e.preventDefault();
        try {
          const res = await API.createGroupLoanApplication({
            groupId: U.qs("#ga-group").value, productId: U.qs("#ga-product").value,
            requestedPrincipalUnits: U.qs("#ga-principal").value.trim(),
            termMonths: Number(U.qs("#ga-term").value),
            purpose: U.qs("#ga-purpose").value.trim()
          });
          closeModal();
          U.toast(`Group application ${res.applicationId} submitted.`, "success");
          await loadGroupApps();
          if (activeGroupId) await openGroupDetail(activeGroupId);
        } catch (err) { U.toast(U.friendlyError(err), "error"); }
      }
    });
  }

  async function findGroupApp(applicationId) {
    const res = await API.searchGroupLoanApplications({ pageSize: 50 });
    return (res.items || []).find(a => a.applicationId === applicationId) || null;
  }

  async function openAssessDialog(applicationId) {
    let app = null;
    try { app = await findGroupApp(applicationId); } catch (_) {}
    openModal({
      title: `Assess ${applicationId}`,
      body: `${app ? `<p class="muted">${U.escapeHtml(app.groupName || app.groupId)} · requested ${U.escapeHtml(U.formatMoney(app.requestedPrincipalUnits))} for ${app.requestedTermMonths} months</p>` : ""}
        <div class="form-group"><label for="ga-risk">Risk rating *</label><select id="ga-risk" required>
          <option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select></div>
        <div class="form-grid">
          <div class="form-group"><label for="ga-rec-principal">Recommended principal (UGX, optional)</label><input id="ga-rec-principal" inputmode="numeric"></div>
          <div class="form-group"><label for="ga-rec-term">Recommended term (months, optional)</label><input id="ga-rec-term" type="number" min="1" max="240"></div>
        </div>
        <div class="form-group"><label for="ga-notes">Assessment notes *</label><textarea id="ga-notes" rows="3" required maxlength="1000"></textarea></div>`,
      footer: `<button type="submit" class="btn btn--primary">Record assessment</button>`,
      onSubmit: async e => {
        e.preventDefault();
        const payload = {
          applicationId, riskRating: U.qs("#ga-risk").value,
          assessmentNotes: U.qs("#ga-notes").value.trim()
        };
        if (U.qs("#ga-rec-principal").value.trim()) payload.recommendedPrincipalUnits = U.qs("#ga-rec-principal").value.trim();
        if (U.qs("#ga-rec-term").value.trim()) payload.recommendedTermMonths = Number(U.qs("#ga-rec-term").value);
        try {
          await API.assessGroupLoanApplication(payload);
          closeModal(); U.toast("Group assessment recorded and audited.", "success");
          await loadGroupApps();
        } catch (err) { U.toast(U.friendlyError(err), "error"); }
      }
    });
  }

  async function openApproveDialog(applicationId) {
    let app = null;
    try { app = await findGroupApp(applicationId); } catch (_) {}
    const suggested = app?.assessment?.recommendedPrincipalUnits || app?.requestedPrincipalUnits || "";
    const term = app?.assessment?.recommendedTermMonths || app?.requestedTermMonths || 12;
    openModal({
      title: `Approve ${applicationId}`, wide: true,
      body: `${app ? `<p class="muted">${U.escapeHtml(app.groupName || app.groupId)} · ${app.requestedAllocations.length} requested member allocations · risk: ${U.escapeHtml(app.assessment?.riskRating || "not assessed")}</p>` : ""}
        <div class="form-grid">
          <div class="form-group"><label for="gap-principal">Approved principal (UGX) *</label><input id="gap-principal" inputmode="numeric" required value="${U.escapeHtml(suggested)}"></div>
          <div class="form-group"><label for="gap-term">Approved term (months) *</label><input id="gap-term" type="number" min="1" max="240" required value="${term}"></div>
        </div>
        <div class="form-group"><label for="gap-rate">Interest rate override (%) — optional</label><input id="gap-rate" inputmode="decimal"></div>
        <div class="form-group"><label for="gap-allocations">Member allocation plan (one "customerId:UGX" per line) — optional</label>
          <textarea id="gap-allocations" rows="4" placeholder="Leave blank to distribute proportionally to the requested plan"></textarea></div>
        <div class="form-group"><label for="gap-notes">Approval notes</label><textarea id="gap-notes" rows="2" maxlength="1000"></textarea></div>`,
      footer: `<button type="submit" class="btn btn--primary">Approve group loan</button>`,
      onSubmit: async e => {
        e.preventDefault();
        const payload = {
          applicationId,
          approvedPrincipalUnits: U.qs("#gap-principal").value.trim(),
          approvedTermMonths: Number(U.qs("#gap-term").value),
          approvalNotes: U.qs("#gap-notes").value.trim()
        };
        if (U.qs("#gap-rate").value.trim()) payload.interestRateAnnualBps = U.qs("#gap-rate").value.trim();
        const lines = U.qs("#gap-allocations").value.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
        if (lines.length) {
          payload.allocations = lines.map(line => {
            const [customerId, amount] = line.split(":").map(s => (s || "").trim());
            return { customerId, principalUnits: amount };
          });
        }
        try {
          const res = await API.approveGroupLoanApplication(payload);
          closeModal();
          U.toast(`Approved ${res.approval.allocations.length} member allocations, total repayable ${U.formatMoney(res.approval.total)}.`, "success");
          await loadGroupApps();
        } catch (err) { U.toast(U.friendlyError(err), "error"); }
      }
    });
  }

  async function rejectApp(applicationId) {
    const reason = await U.promptDialog({
      title: `Reject ${applicationId}`, label: "Rejection reason (required, audited)",
      placeholder: "Explain why this group application is rejected", confirmLabel: "Reject application", danger: true
    });
    if (!reason) return;
    try {
      await API.rejectGroupLoanApplication({ applicationId, reason });
      U.toast("Group application rejected and audited.", "success");
      await loadGroupApps();
    } catch (err) { U.toast(U.friendlyError(err), "error"); }
  }

  async function disburseApp(applicationId) {
    const ok = await U.confirmDialog({
      title: `Disburse ${applicationId}`,
      message: "This creates one immutable individual loan account and repayment schedule per approved member allocation. Disbursement cannot be undone.",
      confirmLabel: "Disburse group loan"
    });
    if (!ok) return;
    try {
      const res = await API.disburseGroupLoan({
        applicationId, paymentMethod: "cash", idempotencyKey: idempotencyKey()
      });
      U.toast(res.duplicate
        ? `Group loan was already disbursed (${res.allocationCount} member loans).`
        : `Disbursed ${res.allocationCount} member loans totalling ${U.formatMoney(res.totalPrincipal)}.`, "success");
      await loadGroupApps();
      await loadGroups();
      if (activeGroupId) await openGroupDetail(activeGroupId);
    } catch (err) { U.toast(U.friendlyError(err), "error"); }
  }

  /* ----------------------------- Group detail ------------------------------ */
  async function openGroupDetail(groupId) {
    activeGroupId = groupId;
    U.qs("#group-detail").hidden = false;
    U.setLoading("#group-detail-summary", true, "Loading group…");
    try {
      const bundle = await API.getGroup(groupId);
      U.setLoading("#group-detail-summary", false);
      renderGroupDetail(bundle);
      U.qs("#group-detail").scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (err) {
      U.setLoading("#group-detail-summary", false);
      U.toast(U.friendlyError(err), "error");
      U.qs("#group-detail").hidden = true;
    }
  }

  function renderGroupDetail(b) {
    activeBundle = b;
    const g = b.group;
    U.qs("#group-detail-title").textContent = `${g.groupId} · ${g.name}`;
    U.qs("#group-detail-notices").innerHTML = (b.truncated
      ? `<div class="notice notice--info">Large history: displaying a bounded dataset. Contact an administrator for an authoritative reconciliation.</div>` : "")
      + (b.mismatch
        ? `<div class="notice notice--info">Derived memo reconciliation flag on this group. Contact an administrator.</div>` : "");

    U.qs("#group-detail-summary").innerHTML = `
      <article class="card card--pad"><h3>Group profile</h3><dl class="detail-list">
        <div class="detail-row"><dt>Group number</dt><dd><code>${U.escapeHtml(g.groupId)}</code></dd></div>
        <div class="detail-row"><dt>Name / code</dt><dd>${U.escapeHtml(g.name)}${g.code ? ` · ${U.escapeHtml(g.code)}` : ""}</dd></div>
        <div class="detail-row"><dt>District / frequency</dt><dd>${U.escapeHtml(g.district || "—")} · ${U.escapeHtml(g.meetingFrequency)}</dd></div>
        <div class="detail-row"><dt>Registered</dt><dd>${U.escapeHtml(U.formatDate(g.registrationDate))}</dd></div>
        <div class="detail-row"><dt>Active members</dt><dd>${g.derivedMemberCount}${g.maxMembers ? ` / ${g.maxMembers}` : ""}</dd></div>
        <div class="detail-row"><dt>Status</dt><dd>${badge(g.status)}</dd></div>
      </dl></article>
      <article class="card card--pad"><h3>Derived group position</h3><dl class="detail-list">
        <div class="detail-row"><dt>Group savings balance</dt><dd><strong>${U.escapeHtml(U.formatMoney(b.savingsBalanceUnits))}</strong></dd></div>
        <div class="detail-row"><dt>Group loan principal</dt><dd>${U.escapeHtml(U.formatMoney(b.loanPosition.principalUnits))}</dd></div>
        <div class="detail-row"><dt>Total scheduled repayable</dt><dd>${U.escapeHtml(U.formatMoney(b.loanPosition.scheduledTotalUnits))}</dd></div>
        <div class="detail-row"><dt>Outstanding member loans</dt><dd><strong>${U.escapeHtml(U.formatMoney(b.loanPosition.outstandingUnits))}</strong> (${b.loanPosition.activeCount} active)</dd></div>
        <div class="detail-row"><dt>Group arrears</dt><dd>${b.loanPosition.arrearsUnits > 0 ? `<span class="badge badge--danger">${U.escapeHtml(U.formatMoney(b.loanPosition.arrearsUnits))}</span>` : "None"}</dd></div>
        <div class="detail-row"><dt>Isolated overpayments</dt><dd>${U.escapeHtml(U.formatMoney(b.loanPosition.overpaymentUnits))}</dd></div>
      </dl></article>`;

    U.qs("#g-members").innerHTML = b.members.length
      ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>Customer</th><th>Role</th><th>Joined</th><th class="num">Savings</th><th class="num">Outstanding</th><th class="num">Arrears</th><th>Status</th><th>Action</th></tr></thead>
        <tbody>${b.members.map(m => `<tr>
          <td><strong>${U.escapeHtml(m.customerName)}</strong><br><small class="muted">${U.escapeHtml(m.customerId)}</small></td>
          <td>${U.escapeHtml(m.role)}</td><td>${U.escapeHtml(U.formatDate(m.joinedDate))}</td>
          <td class="num">${U.escapeHtml(U.formatMoney(m.savingsBalanceUnits))}</td>
          <td class="num">${U.escapeHtml(U.formatMoney(m.outstandingUnits))}</td>
          <td class="num">${m.arrearsUnits > 0 ? `<span class="badge badge--danger">${U.escapeHtml(U.formatMoney(m.arrearsUnits))}</span>` : "—"}</td>
          <td>${badge(m.status)}</td>
          <td>${m.status === "active" ? `<button type="button" class="btn btn--sm btn--ghost" data-gremove-member="${U.escapeHtml(m.customerId)}" data-permission="edit_records">Remove</button>` : "—"}</td>
        </tr>`).join("")}</tbody></table></div>`
      : U.emptyState("No members", "Add active customers to this group.", "user-plus");

    U.qs("#g-savings").innerHTML = b.contributions.length
      ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>Date</th><th>Reference</th><th>Type</th><th>Member</th><th class="num">Amount</th><th>Method</th><th>Notes</th><th>Action</th></tr></thead>
        <tbody>${b.contributions.map(c => `<tr>
          <td>${U.escapeHtml(c.postedDate)}</td><td><code>${U.escapeHtml(c.reference)}</code></td><td>${badge(c.type)}</td>
          <td>${U.escapeHtml(c.customerId || "Group")}</td>
          <td class="num"><strong>${U.escapeHtml(U.formatMoney(c.amountUnits))}</strong></td>
          <td>${U.escapeHtml(c.paymentMethod || "—")}</td><td>${U.escapeHtml(c.notes || "—")}</td>
          <td>${P.has("reverse_transactions") && (c.type === "deposit" || c.type === "withdrawal") && !b.contributions.some(x => x.reversalOf === c.contributionId)
            ? `<button type="button" class="btn btn--sm btn--ghost" data-greverse-contrib="${U.escapeHtml(c.contributionId)}" data-ref="${U.escapeHtml(c.reference)}">Reverse</button>` : "—"}</td>
        </tr>`).join("")}</tbody></table></div>`
      : U.emptyState("No contributions", "Record a member or group savings deposit.", "piggy-bank");

    U.qs("#g-meetings").innerHTML = b.meetings.length
      ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>Date</th><th>Attendance</th><th>Minutes</th><th>Resolutions</th><th class="num">Savings collected</th><th class="num">Loans repaid</th></tr></thead>
        <tbody>${b.meetings.map(m => `<tr><td>${U.escapeHtml(U.formatDate(m.meetingDate))}</td><td class="num">${m.attendance.length}</td>
          <td>${U.escapeHtml(m.minutes)}</td><td>${U.escapeHtml(m.resolutions || "—")}</td>
          <td class="num">${U.escapeHtml(U.formatMoney(m.savingsCollectedUnits))}</td>
          <td class="num">${U.escapeHtml(U.formatMoney(m.loansRepaidUnits))}</td></tr>`).join("")}</tbody></table></div>`
      : U.emptyState("No meetings recorded", "Record group meetings and attendance.", "calendar");

    U.qs("#g-loans").innerHTML = b.allocations.length
      ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>Loan no.</th><th>Member</th><th class="num">Principal</th><th class="num">Scheduled total</th><th class="num">Outstanding</th><th class="num">Arrears</th><th>Status</th><th>Action</th></tr></thead>
        <tbody>${b.allocations.map(a => `<tr>
          <td><a href="loans.html?loanId=${encodeURIComponent(a.loanId)}"><code>${U.escapeHtml(a.loanId)}</code></a></td>
          <td>${U.escapeHtml(a.customerId)}</td>
          <td class="num">${U.escapeHtml(U.formatMoney(a.principalUnits))}</td>
          <td class="num">${U.escapeHtml(U.formatMoney(a.scheduledTotalUnits))}</td>
          <td class="num"><strong>${U.escapeHtml(U.formatMoney(a.outstandingUnits))}</strong></td>
          <td class="num">${a.arrearsUnits > 0 ? `<span class="badge badge--danger">${U.escapeHtml(U.formatMoney(a.arrearsUnits))}</span>` : "—"}</td>
          <td>${badge(a.loanStatus)}</td>
          <td><button type="button" class="btn btn--sm btn--ghost" data-gloan-detail="${U.escapeHtml(a.loanId)}">Loan detail</button></td>
        </tr>`).join("")}</tbody></table></div>`
      : U.emptyState("No disbursed group loans", "Approve and disburse a group loan application to create member loan accounts.", "banknote");

    U.qs("#g-apps").innerHTML = b.applications.length
      ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>Application</th><th>Product</th><th class="num">Requested</th><th>Status</th><th>Created</th></tr></thead>
        <tbody>${b.applications.map(a => `<tr><td><code>${U.escapeHtml(a.applicationId)}</code></td><td>${U.escapeHtml(productName(a.productId))}</td>
          <td class="num">${U.escapeHtml(U.formatMoney(a.requestedPrincipalUnits))}</td><td>${badge(a.status)}</td>
          <td>${U.escapeHtml(U.formatDate(a.createdAt))}</td></tr>`).join("")}</tbody></table></div>`
      : U.emptyState("No group applications", "Submit a group loan application for this group.", "file-text");

    U.qsa("[data-gremove-member]", U.qs("#g-members")).forEach(btn => btn.addEventListener("click", () => removeMember(btn.dataset.gremoveMember)));
    U.qsa("[data-greverse-contrib]", U.qs("#g-savings")).forEach(btn => btn.addEventListener("click", () => reverseContribution(btn.dataset.greverseContrib, btn.dataset.ref)));
    U.qsa("[data-gloan-detail]", U.qs("#g-loans")).forEach(btn => btn.addEventListener("click", () => { location.href = `loans.html?loanId=${encodeURIComponent(btn.dataset.gloanDetail)}`; }));
    P.applyGating(U.qs("#group-detail"));
    U.refreshIcons(U.qs("#group-detail"));
  }

  /* -------------------------- Group actions -------------------------------- */
  function activeMembers() { return (activeBundle?.members || []).filter(m => m.status === "active"); }

  function openAddMemberDialog() {
    openModal({
      title: `Add member · ${activeGroupId}`,
      body: `<div class="form-group"><label for="gm-customer">Customer ID *</label><input id="gm-customer" required placeholder="CUS00001"></div>
        <div class="form-group"><label for="gm-role">Group role</label><select id="gm-role">
          ${["member", "chairperson", "treasurer", "secretary"].map(r => `<option value="${r}">${r}</option>`).join("")}</select></div>
        <div class="form-group"><label for="gm-joined">Joined date</label><input id="gm-joined" type="date" value="${U.todayISO()}"></div>`,
      footer: `<button type="submit" class="btn btn--primary">Add member</button>`,
      onSubmit: async e => {
        e.preventDefault();
        try {
          await API.addGroupMember({
            groupId: activeGroupId,
            customerId: U.qs("#gm-customer").value.trim(),
            role: U.qs("#gm-role").value,
            joinedDate: U.qs("#gm-joined").value
          });
          closeModal(); U.toast("Member added and audited.", "success");
          await openGroupDetail(activeGroupId);
          await loadGroups();
        } catch (err) { U.toast(U.friendlyError(err), "error"); }
      }
    });
  }

  async function removeMember(customerId) {
    const reason = await U.promptDialog({
      title: `Remove member ${customerId}`, label: "Reason (required, audited)",
      placeholder: "Explain why membership is ending", confirmLabel: "Remove member", danger: true
    });
    if (!reason) return;
    try {
      await API.removeGroupMember({ groupId: activeGroupId, customerId, reason });
      U.toast("Membership deactivated and audited.", "success");
      await openGroupDetail(activeGroupId);
      await loadGroups();
    } catch (err) { U.toast(U.friendlyError(err), "error"); }
  }

  function openMeetingDialog() {
    const members = activeMembers();
    openModal({
      title: `Record meeting · ${activeGroupId}`, wide: true,
      body: `<div class="form-grid">
          <div class="form-group"><label for="me-date">Meeting date *</label><input id="me-date" type="date" required value="${U.todayISO()}"></div>
          <div class="form-group"><label for="me-savings">Savings collected (UGX)</label><input id="me-savings" inputmode="numeric" value="0"></div>
          <div class="form-group"><label for="me-repaid">Loans repaid (UGX)</label><input id="me-repaid" inputmode="numeric" value="0"></div>
        </div>
        <div class="form-group"><label for="me-minutes">Minutes *</label><textarea id="me-minutes" rows="3" required maxlength="2000"></textarea></div>
        <div class="form-group"><label for="me-resolutions">Resolutions</label><textarea id="me-resolutions" rows="2" maxlength="2000"></textarea></div>
        <fieldset class="check-grid"><legend>Attendance</legend>
          ${members.map(m => `<label class="check-item"><input type="checkbox" name="attendance" value="${U.escapeHtml(m.customerId)}"> ${U.escapeHtml(m.customerName || m.customerId)} (${U.escapeHtml(m.customerId)})</label>`).join("")}
        </fieldset>`,
      footer: `<button type="submit" class="btn btn--primary">Record meeting</button>`,
      onSubmit: async e => {
        e.preventDefault();
        try {
          const attendance = U.qsa('input[name="attendance"]:checked', e.target).map(el => el.value);
          await API.recordGroupMeeting({
            groupId: activeGroupId, meetingDate: U.qs("#me-date").value,
            minutes: U.qs("#me-minutes").value.trim(),
            resolutions: U.qs("#me-resolutions").value.trim(),
            savingsCollectedUnits: parseAmount(U.qs("#me-savings").value, "Savings collected", true),
            loansRepaidUnits: parseAmount(U.qs("#me-repaid").value, "Loans repaid", true),
            attendance
          });
          closeModal(); U.toast("Meeting recorded and audited.", "success");
          await openGroupDetail(activeGroupId);
        } catch (err) { U.toast(U.friendlyError(err), "error"); }
      }
    });
  }

  function openContributionDialog(kind) {
    const isDeposit = kind === "deposit";
    const members = activeMembers();
    openModal({
      title: `${isDeposit ? "Record contribution" : "Record withdrawal"} · ${activeGroupId}`,
      body: `<p class="muted">Group savings balance <strong>${U.escapeHtml(U.formatMoney(activeBundle?.savingsBalanceUnits || 0))}</strong>. Postings are immutable; corrections require an audited reversal.</p>
        <div class="form-grid">
          <div class="form-group"><label for="ct-member">Member (optional for group-level entry)</label><select id="ct-member">
            <option value="">Group</option>
            ${members.map(m => `<option value="${U.escapeHtml(m.customerId)}">${U.escapeHtml(m.customerName || m.customerId)} · balance ${U.escapeHtml(U.formatMoney(m.savingsBalanceUnits))}</option>`).join("")}</select></div>
          <div class="form-group"><label for="ct-amount">Amount (UGX) *</label><input id="ct-amount" inputmode="numeric" required></div>
          <div class="form-group"><label for="ct-method">Payment method</label><select id="ct-method">
            ${["cash", "bank_transfer", "mobile_money", "cheque", "other"].map(m => `<option value="${m}">${m.replace(/_/g, " ")}</option>`).join("")}</select></div>
        </div>
        <div class="form-group"><label for="ct-notes">${isDeposit ? "Notes" : "Withdrawal reason *"}</label>
          <textarea id="ct-notes" rows="2" maxlength="500" ${isDeposit ? "" : "required"}></textarea></div>`,
      footer: `<button type="submit" class="btn btn--primary">Post ${isDeposit ? "deposit" : "withdrawal"}</button>`,
      onSubmit: async e => {
        e.preventDefault();
        const payload = {
          groupId: activeGroupId, customerId: U.qs("#ct-member").value,
          amountUnits: U.qs("#ct-amount").value.trim(),
          paymentMethod: U.qs("#ct-method").value,
          notes: U.qs("#ct-notes").value.trim(),
          idempotencyKey: idempotencyKey()
        };
        try {
          const res = isDeposit ? await API.recordGroupSavingsDeposit(payload) : await API.recordGroupSavingsWithdrawal(payload);
          closeModal();
          U.toast(res.duplicate ? "Duplicate request ignored."
            : `Posted ${res.contribution.reference}; group savings ${U.formatMoney(res.groupBalanceUnits)}.`, "success");
          await openGroupDetail(activeGroupId);
          await loadGroups();
        } catch (err) { U.toast(U.friendlyError(err), "error"); }
      }
    });
  }

  async function reverseContribution(contributionId, reference) {
    const reason = await U.promptDialog({
      title: `Reverse ${reference}`, label: "Reversal reason (required, audited)",
      placeholder: "Explain why this posted contribution is being reversed", confirmLabel: "Post reversal", danger: true
    });
    if (!reason) return;
    try {
      const res = await API.reverseGroupSavingsContribution({ contributionId, reason });
      U.toast(`Reversal ${res.contribution.reference} posted; original entry preserved.`, "success");
      await openGroupDetail(activeGroupId);
      await loadGroups();
    } catch (err) { U.toast(U.friendlyError(err), "error"); }
  }

  function printHtml(html) {
    const sheet = U.qs("#group-print");
    sheet.innerHTML = html;
    sheet.hidden = false;
    const restore = () => { sheet.hidden = true; window.removeEventListener("afterprint", restore); };
    window.addEventListener("afterprint", restore);
    setTimeout(restore, 5000);
    window.print();
  }

  function openStatementDialog() {
    let current = null;
    const host = openModal({
      title: `Group statement · ${activeGroupId}`, wide: true,
      body: `<div class="form-grid">
          <div class="form-group"><label for="gs-from">From (optional)</label><input id="gs-from" type="date"></div>
          <div class="form-group"><label for="gs-to">To (optional)</label><input id="gs-to" type="date"></div>
        </div>
        <div class="filter-actions"><button type="button" class="btn btn--primary btn--sm" data-role="generate">Generate</button></div>
        <div id="gs-preview" style="margin-top:1rem">${U.emptyState("Choose a period", "Leave dates blank for all postings, then click Generate.", "file-text")}</div>`,
      footer: `<button type="button" class="btn btn--secondary" data-role="csv" disabled>Export CSV</button>
               <button type="button" class="btn btn--primary" data-role="print" disabled>Print</button>`
    });
    const sheetHtml = st => {
      const brand = { ...global.OcsonBranding.get(), ...(st.branding || {}) };
      return `${brand.logoUrl
        ? `<div class="brand-lockup"><img src="${U.escapeHtml(brand.logoUrl)}" alt="Organisation logo" class="brand-lockup__logo"></div>`
        : `<div class="brand-lockup"><span class="brand-lockup__text">${U.escapeHtml(brand.displayName || "OCSON")}</span></div>`}
      <h2>Group statement</h2>
      <p>${U.escapeHtml(st.group.groupId)} · ${U.escapeHtml(st.group.name)} · ${U.escapeHtml(st.from || "Start")} to ${U.escapeHtml(st.to || "Today")}</p>
      <p class="muted">Currency: ${U.escapeHtml(st.branding?.currency || "UGX")} · Generated ${U.escapeHtml(U.formatDateTime(st.generatedAt))}</p>
      ${st.rows.length ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>Date</th><th>Reference</th><th>Type</th><th>Description</th><th class="num">Amount (UGX)</th></tr></thead>
        <tbody>${st.rows.map(r => `<tr><td>${U.escapeHtml(r.date)}</td><td><code>${U.escapeHtml(r.reference)}</code></td><td>${U.escapeHtml(r.type)}</td><td>${U.escapeHtml(r.description)}</td><td class="num">${U.escapeHtml(U.formatMoney(r.amountUnits))}</td></tr>`).join("")}</tbody></table></div>`
        : U.emptyState("No contribution postings in this period", "Choose a wider period.")}
      <p style="margin-top:1rem"><strong>Group savings balance:</strong> ${U.escapeHtml(U.formatMoney(st.savingsBalanceUnits))} ·
        <strong>Outstanding member loans:</strong> ${U.escapeHtml(U.formatMoney(st.loanPosition.outstandingUnits))} ·
        <strong>Group arrears:</strong> ${U.escapeHtml(U.formatMoney(st.loanPosition.arrearsUnits))}</p>
      <h3>Member loan allocations</h3>
      <div class="table-wrap"><table class="data-table"><thead><tr><th>Loan no.</th><th>Member</th><th class="num">Principal</th><th class="num">Outstanding</th><th class="num">Arrears</th></tr></thead>
        <tbody>${st.loanPosition.rows.map(r => `<tr><td><code>${U.escapeHtml(r.loanId)}</code></td><td>${U.escapeHtml(r.customerId)}</td>
          <td class="num">${U.escapeHtml(U.formatMoney(r.principalUnits))}</td><td class="num">${U.escapeHtml(U.formatMoney(r.outstandingUnits))}</td>
          <td class="num">${U.escapeHtml(U.formatMoney(r.arrearsUnits))}</td></tr>`).join("")}</tbody></table></div>`;
    };
    host.querySelector('[data-role="generate"]').addEventListener("click", async () => {
      const btn = host.querySelector('[data-role="generate"]');
      btn.disabled = true; btn.textContent = "Generating…";
      try {
        current = await API.getGroupStatement({
          groupId: activeGroupId, from: host.querySelector("#gs-from").value, to: host.querySelector("#gs-to").value
        });
        host.querySelector("#gs-preview").innerHTML = sheetHtml(current);
        host.querySelector('[data-role="csv"]').disabled = false;
        host.querySelector('[data-role="print"]').disabled = false;
      } catch (err) { U.toast(U.friendlyError(err), "error"); }
      finally { btn.disabled = false; btn.textContent = "Generate"; }
    });
    host.querySelector('[data-role="csv"]').addEventListener("click", () => {
      if (!current) return;
      U.exportCSV(`Ocson-group-${activeGroupId}-${U.todayISO()}.csv`,
        ["Date", "Reference", "Type", "Description", "Amount (UGX)"],
        current.rows.map(r => [r.date, r.reference, r.type, r.description, r.amountUnits]));
      U.toast("Group statement exported as CSV.", "success");
    });
    host.querySelector('[data-role="print"]').addEventListener("click", () => { if (current) printHtml(sheetHtml(current)); });
  }

  /* --------------------------------- init ---------------------------------- */
  function init() {
    U.qsa("[data-gtab]").forEach(b => b.addEventListener("click", () => switchMainTab(b.dataset.gtab)));
    U.qsa("[data-gdetail-tab]").forEach(b => b.addEventListener("click", () => switchDetailTab(b.dataset.gdetailTab)));
    U.qs("#new-group")?.addEventListener("click", () => openGroupDialog());
    U.qs("#new-group-app")?.addEventListener("click", openNewGroupAppDialog);
    U.qs("#group-filters")?.addEventListener("submit", e => { e.preventDefault(); groupPage = 0; groupCursorStack = [null]; loadGroups(); });
    U.qs("#g-q")?.addEventListener("input", U.debounce(() => { groupPage = 0; groupCursorStack = [null]; loadGroups(); }, 350));
    U.qs("#g-clear")?.addEventListener("click", () => { U.qs("#group-filters").reset(); groupPage = 0; groupCursorStack = [null]; loadGroups(); });
    U.qs("#g-prev")?.addEventListener("click", () => { if (groupPage > 0) { groupPage--; loadGroups(); } });
    U.qs("#g-next")?.addEventListener("click", () => { if (groupHasMore) { groupPage++; loadGroups(); } });
    U.qs("#gapp-filters")?.addEventListener("submit", e => { e.preventDefault(); appPage = 0; appCursorStack = [null]; loadGroupApps(); });
    U.qs("#gapp-prev")?.addEventListener("click", () => { if (appPage > 0) { appPage--; loadGroupApps(); } });
    U.qs("#gapp-next")?.addEventListener("click", () => { if (appHasMore) { appPage++; loadGroupApps(); } });
    U.qs("#g-close-detail")?.addEventListener("click", () => { U.qs("#group-detail").hidden = true; });
    U.qs("#g-edit")?.addEventListener("click", () => openGroupDialog(activeBundle?.group));
    U.qs("#g-add-member")?.addEventListener("click", openAddMemberDialog);
    U.qs("#g-add-meeting")?.addEventListener("click", openMeetingDialog);
    U.qs("#g-deposit")?.addEventListener("click", () => openContributionDialog("deposit"));
    U.qs("#g-withdraw")?.addEventListener("click", () => openContributionDialog("withdrawal"));
    U.qs("#g-statement")?.addEventListener("click", openStatementDialog);
    const params = new URLSearchParams(location.search);
    if (params.get("tab") === "applications") switchMainTab("applications");
    if (params.get("groupId")) openGroupDetail(params.get("groupId"));
    P.applyGating(document.body);
    loadProducts().finally(() => Promise.all([loadGroups(), loadGroupApps()]));
    U.refreshIcons();
  }

  global.OcsonGroupLending = { init, loadGroups, loadGroupApps, openGroupDetail };
})(window);
