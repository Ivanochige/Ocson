/**
 * Ocson — customer profile, documents, communications, audit and statement.
 */
(function (global) {
  "use strict";

  const U = global.OcsonUtils;
  const P = global.OcsonPermissions;
  let profileData = null;
  let customerId = "";

  function detailRows(pairs) {
    return pairs.map(([label, value]) => `
      <div class="detail-row"><dt>${U.escapeHtml(label)}</dt><dd>${U.escapeHtml(value || "—")}</dd></div>`).join("");
  }

  function renderHero(c) {
    const host = U.qs("#profile-hero");
    const badgeCls = c.status === "active" ? "badge--success" : c.status === "suspended" ? "badge--danger" : "badge--subtle";
    host.innerHTML = `<div class="profile-hero__main">
      ${c.profilePhotoUrl
        ? `<img src="${U.escapeHtml(c.profilePhotoUrl)}" alt="Profile photograph of ${U.escapeHtml(c.fullName)}" class="profile-photo">`
        : `<div class="profile-photo profile-photo--placeholder" aria-label="No profile photograph">${U.escapeHtml((c.firstName[0] || "") + (c.lastName[0] || ""))}</div>`}
      <div>
        <div class="profile-hero__title"><h2>${U.escapeHtml(c.fullName)}</h2><span class="badge ${badgeCls}">${U.escapeHtml(c.status)}</span></div>
        <p class="muted"><code>${U.escapeHtml(c.customerId)}</code> · ${U.escapeHtml(c.phone || "No phone")} · Registered ${U.escapeHtml(U.formatDate(c.registrationDate))}</p>
      </div>
    </div>`;
    U.qs("#profile-name").textContent = c.fullName;
    const officer = c.assignedOfficerId ? ` · Officer ${c.assignedOfficerId}` : "";
    U.qs("#profile-subtitle").textContent = `${c.customerId} · ${c.district || "District not set"}${officer}`;
  }

  function renderOverview(c) {
    U.qs("#overview-personal").innerHTML = detailRows([
      ["Customer ID", c.customerId], ["Full name", c.fullName], ["Gender", c.gender],
      ["Date of birth", U.formatDate(c.dateOfBirth)], ["Nationality", c.nationality],
      ["National ID (NIN)", c.nin], ["Passport number", c.passportNumber],
      ["Registration date", U.formatDate(c.registrationDate)], ["Status", c.status]
    ]);
    U.qs("#overview-contact").innerHTML = detailRows([
      ["Telephone", c.phone], ["Alternative telephone", c.alternativePhone],
      ["Email", c.email], ["Residential address", c.residentialAddress],
      ["District", c.district], ["Occupation", c.occupation],
      ["Employer / business", c.employerOrBusiness], ["Next of kin", c.nextOfKin],
      ["Next-of-kin contact", c.nextOfKinContact], ["Assigned officer ID", c.assignedOfficerId]
    ]);
  }

  function simpleTable(rows, columns, emptyTitle, emptyDesc) {
    if (!rows || !rows.length) return U.emptyState(emptyTitle, emptyDesc, "folder-open");
    return `<div class="table-wrap"><table class="data-table">
      <thead><tr>${columns.map(([label]) => `<th>${U.escapeHtml(label)}</th>`).join("")}</tr></thead>
      <tbody>${rows.map(r => `<tr>${columns.map(([, fn]) => `<td>${U.escapeHtml(fn(r))}</td>`).join("")}</tr>`).join("")}</tbody>
    </table></div>`;
  }

  function renderModulePanels(data) {
    U.qs("#profile-savings").innerHTML = simpleTable(
      data.savingsTransactions || [],
      [["Reference", r => r.reference || r.id], ["Type", r => r.type || ""], ["Amount", r => U.formatMoney(r.amountUnits)], ["Date", r => U.formatDate(r.postedAt)]],
      "No savings transactions", "Savings postings will appear here once the Savings module is active."
    );
    const loanRows = [...(data.loans || []), ...(data.loanApplications || [])];
    U.qs("#profile-loans").innerHTML = simpleTable(
      loanRows,
      [["Reference", r => r.loanAccountNumber || r.applicationNumber || r.id], ["Status", r => r.status || ""], ["Principal", r => U.formatMoney(r.principalUnits || r.requestedAmountUnits)], ["Date", r => U.formatDate(r.createdAt)]],
      "No loan records", "Loan applications and disbursed loans will appear here."
    );
    U.qs("#profile-loans").insertAdjacentHTML("beforeend", `<div style="margin-top:1rem"><h3>Repayment history</h3>${simpleTable(
      data.repayments || [],
      [["Reference", r => r.reference || r.id], ["Amount", r => U.formatMoney(r.amountUnits)], ["Method", r => r.paymentMethod || ""], ["Date", r => U.formatDate(r.postedAt)]],
      "No repayments", "Posted repayments will appear here."
    )}</div>`);
    const securityRows = [...(data.guarantors || []).map(g => ({ kind: "Guarantor", label: g.guarantorName || g.id, detail: U.formatMoney(g.guaranteedAmountUnits), status: g.guaranteeStatus })),
      ...(data.collateral || []).map(c => ({ kind: "Collateral", label: c.description || c.id, detail: U.formatMoney(c.estimatedValueUnits), status: c.collateralStatus }))];
    U.qs("#profile-security").innerHTML = simpleTable(
      securityRows,
      [["Type", r => r.kind], ["Description", r => r.label], ["Value / Amount", r => r.detail], ["Status", r => r.status || "—"]],
      "No guarantors or collateral", "Records will appear here when added to a loan assessment."
    );
    U.qs("#profile-communications").innerHTML = simpleTable(
      data.communications || [],
      [["Date", r => U.formatDateTime(r.createdAt)], ["Channel", r => r.channel], ["Subject", r => r.subject], ["Direction", r => r.direction]],
      "No communications recorded", "Use the form above to log calls, messages and meetings."
    );
    U.qs("#profile-audit").innerHTML = simpleTable(
      data.audit || [],
      [["Date", r => U.formatDateTime(r.createdAt)], ["Action", r => r.action], ["Module", r => r.module], ["User", r => r.uid], ["Reason", r => r.reason]],
      "No audit entries", "Audited changes to this customer will appear here."
    );
  }

  async function load() {
    U.setLoading("#profile-body", true, "Loading customer profile…");
    try {
      const data = await global.OcsonAPI.getCustomerProfile(customerId);
      U.setLoading("#profile-body", false);
      profileData = data;
      renderHero(data.customer);
      renderOverview(data.customer);
      renderModulePanels(data);
      global.OcsonKyc.renderKycSection(data.kyc || [], { onReviewed: load, onRemoved: load });
      P.applyGating(document.body);
      U.refreshIcons();
    } catch (err) {
      U.setLoading("#profile-body", false);
      U.toast(U.friendlyError(err), "error");
      U.qs("#profile-name").textContent = "Customer not found";
      U.qs("#profile-hero").innerHTML = U.emptyState("Unable to load profile", U.friendlyError(err), "alert-circle");
    }
  }

  function switchTab(key) {
    U.qsa(".tab").forEach(t => t.classList.toggle("tab--active", t.dataset.tab === key));
    U.qsa(".tab-panel").forEach(p => { p.hidden = p.dataset.panel !== key; });
  }

  function initPhotoUpload() {
    const form = U.qs("#photo-form");
    if (!form) return;
    const onSelect = file => {
      try {
        global.OcsonUploads.validateFile(file);
        global.OcsonUploads.showPreview(file, U.qs("#photo-preview"));
        U.qs("#photo-error").hidden = true;
      } catch (err) {
        U.qs("#photo-error").textContent = err.message;
        U.qs("#photo-error").hidden = false;
      }
    };
    U.qs("#profile-photo")?.addEventListener("change", e => onSelect(e.target.files[0]));
    U.qs("#profile-camera")?.addEventListener("change", e => onSelect(e.target.files[0]));
    form.addEventListener("submit", async e => {
      e.preventDefault();
      const file = U.qs("#profile-camera")?.files?.[0] || U.qs("#profile-photo")?.files?.[0];
      const errEl = U.qs("#photo-error");
      errEl.hidden = true;
      try {
        global.OcsonUploads.validateFile(file);
        U.qs("#photo-progress").hidden = false;
        U.qs("#photo-submit").disabled = true;
        await global.OcsonUploads.upload({ folder: "customer-profiles", relatedId: customerId, file, purpose: "profile_photo" });
        global.OcsonUploads.showPreview(null, U.qs("#photo-preview"));
        form.reset();
        U.toast("Profile photograph updated.", "success");
        await load();
      } catch (err) {
        errEl.textContent = U.friendlyError(err);
        errEl.hidden = false;
      } finally {
        U.qs("#photo-submit").disabled = false;
      }
    });
  }

  function openEditDialog() {
    const c = profileData.customer;
    let host = U.qs("#modal-host");
    if (!host) { host = document.createElement("div"); host.id = "modal-host"; document.body.appendChild(host); }
    const fields = [
      ["firstName", "First name", true], ["middleName", "Middle name"], ["lastName", "Last name", true],
      ["phone", "Telephone number", true], ["alternativePhone", "Alternative telephone"],
      ["email", "Email", false, "email"], ["residentialAddress", "Residential address"],
      ["district", "District"], ["occupation", "Occupation"], ["employerOrBusiness", "Employer or business"],
      ["nextOfKin", "Next of kin"], ["nextOfKinContact", "Next-of-kin contact"],
      ["nin", "National ID (NIN)"], ["passportNumber", "Passport number"],
      ["assignedOfficerId", "Assigned loan officer ID"]
    ];
    host.innerHTML = `<div class="modal-backdrop" data-role="backdrop">
      <div class="modal modal--wide" role="dialog" aria-modal="true" aria-labelledby="edit-customer-title">
        <div class="modal__header"><h2 id="edit-customer-title">Edit customer details</h2></div>
        <form data-role="form">
          <div class="modal__body"><div class="form-grid">
            ${fields.map(([key, label, req, type]) => `<div class="form-group">
              <label for="edit-${key}">${U.escapeHtml(label)}${req ? " *" : ""}</label>
              <input id="edit-${key}" name="${key}" type="${type || "text"}" value="${U.escapeHtml(c[key] || "")}" ${req ? "required" : ""}>
            </div>`).join("")}
          </div>
          <div class="form-group"><label for="edit-reason">Reason for change (audit log)</label><input id="edit-reason" maxlength="300"></div></div>
          <div class="modal__footer">
            <button type="button" class="btn btn--ghost" data-role="cancel">Cancel</button>
            <button type="submit" class="btn btn--primary">Save changes</button>
          </div>
        </form>
      </div>
    </div>`;
    const close = () => { host.innerHTML = ""; };
    host.querySelector('[data-role="cancel"]').addEventListener("click", close);
    host.querySelector('[data-role="backdrop"]').addEventListener("click", e => { if (e.target.dataset.role === "backdrop") close(); });
    host.querySelector('[data-role="form"]').addEventListener("submit", async e => {
      e.preventDefault();
      const form = e.target;
      if (!global.OcsonValidation.validateForm(form)) return;
      const patch = { customerId };
      U.qsa("[name]", form).forEach(el => { if (el.value.trim()) patch[el.name] = el.value.trim(); });
      patch.reason = U.qs("#edit-reason").value.trim();
      try {
        await global.OcsonAPI.updateCustomer(patch);
        close(); U.toast("Customer updated and audited.", "success"); await load();
      } catch (err) { U.toast(U.friendlyError(err), "error"); }
    });
  }

  async function openStatusDialog() {
    const reason = await U.promptDialog({
      title: "Change customer status", label: "Reason (required, recorded in audit log)",
      placeholder: "Why is the status changing?", confirmLabel: "Change status"
    });
    if (!reason) return;
    let host = U.qs("#modal-host");
    host.innerHTML = `<div class="modal-backdrop" data-role="backdrop">
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="status-title">
        <div class="modal__header"><h2 id="status-title">Select new status</h2></div>
        <div class="modal__body"><div class="form-group"><label for="status-select">Status</label>
          <select id="status-select">${["active", "inactive", "suspended", "archived"].map(s =>
            `<option value="${s}" ${s === profileData.customer.status ? "selected" : ""}>${s}</option>`).join("")}</select>
        </div></div>
        <div class="modal__footer">
          <button type="button" class="btn btn--ghost" data-role="cancel">Cancel</button>
          <button type="button" class="btn btn--primary" data-role="ok">Confirm</button>
        </div>
      </div>
    </div>`;
    const close = () => { host.innerHTML = ""; };
    host.querySelector('[data-role="cancel"]').addEventListener("click", close);
    host.querySelector('[data-role="ok"]').addEventListener("click", async () => {
      try {
        await global.OcsonAPI.changeCustomerStatus({
          customerId, status: host.querySelector("#status-select").value, reason
        });
        close(); U.toast("Customer status updated.", "success"); await load();
      } catch (err) { U.toast(U.friendlyError(err), "error"); }
    });
  }

  function statementHtml(st) {
    const brand = st.branding || global.OcsonBranding.get();
    return `<div class="statement-header">
      <div class="brand-lockup">
        ${brand.logoUrl ? `<img src="${U.escapeHtml(brand.logoUrl)}" alt="Organisation logo" class="brand-lockup__logo">` : `<span class="brand-lockup__text">${U.escapeHtml(brand.displayName || "OCSON")}</span>`}
      </div>
      <h2>Customer statement</h2>
      <p>${U.escapeHtml(st.customer.fullName)} · <code>${U.escapeHtml(st.customer.customerId)}</code></p>
      <p class="muted">Period: ${st.from ? U.escapeHtml(st.from) : "All"} to ${st.to ? U.escapeHtml(st.to) : "Today"} · Generated ${U.escapeHtml(U.formatDateTime(st.generatedAt))} · Currency: ${U.escapeHtml(brand.currency || "UGX")}</p>
    </div>
    ${st.rows.length ? `<div class="table-wrap"><table class="data-table">
      <thead><tr><th>Date</th><th>Reference</th><th>Type</th><th>Description</th><th class="num">Amount</th><th class="num">Balance</th></tr></thead>
      <tbody>${st.rows.map(r => `<tr><td>${U.escapeHtml(r.date)}</td><td><code>${U.escapeHtml(r.reference)}</code></td><td>${U.escapeHtml(r.type)}</td><td>${U.escapeHtml(r.description)}</td><td class="num">${U.escapeHtml(U.formatMoney(r.amount))}</td><td class="num">${U.escapeHtml(U.formatMoney(r.balance))}</td></tr>`).join("")}</tbody>
    </table></div>` : U.emptyState("No posted transactions", "No savings or repayment transactions were posted in this period.")}
    <p style="margin-top:1rem"><strong>Closing balance (posted savings &amp; repayment activity):</strong> ${U.escapeHtml(U.formatMoney(st.closingBalance))}</p>`;
  }

  function exportStatementCsv(st) {
    U.exportCSV(`Ocson-statement-${st.customer.customerId}-${U.todayISO()}.csv`,
      ["Date", "Reference", "Type", "Description", "Amount (UGX)", "Balance (UGX)"],
      st.rows.map(r => [r.date, r.reference, r.type, r.description, r.amount, r.balance]));
    U.toast("Statement exported as CSV.", "success");
  }

  function openStatementDialog() {
    let host = U.qs("#modal-host");
    if (!host) { host = document.createElement("div"); host.id = "modal-host"; document.body.appendChild(host); }
    host.innerHTML = `<div class="modal-backdrop" data-role="backdrop">
      <div class="modal modal--wide" role="dialog" aria-modal="true" aria-labelledby="statement-title">
        <div class="modal__header"><h2 id="statement-title">Customer statement</h2></div>
        <div class="modal__body">
          <div class="form-grid">
            <div class="form-group"><label for="stmt-from">From (optional)</label><input id="stmt-from" type="date"></div>
            <div class="form-group"><label for="stmt-to">To (optional)</label><input id="stmt-to" type="date"></div>
          </div>
          <div class="filter-actions"><button type="button" class="btn btn--primary btn--sm" data-role="load">Generate</button></div>
          <div id="stmt-preview" style="margin-top:1rem">${U.emptyState("Choose a period", "Leave both dates blank for all posted transactions, then click Generate.", "file-text")}</div>
        </div>
        <div class="modal__footer">
          <button type="button" class="btn btn--ghost" data-role="cancel">Close</button>
          <button type="button" class="btn btn--secondary" data-role="csv" disabled>Export CSV</button>
          <button type="button" class="btn btn--primary" data-role="print" disabled>Print</button>
        </div>
      </div>
    </div>`;
    const close = () => { host.innerHTML = ""; };
    let current = null;
    host.querySelector('[data-role="cancel"]').addEventListener("click", close);
    host.querySelector('[data-role="backdrop"]').addEventListener("click", e => { if (e.target.dataset.role === "backdrop") close(); });
    host.querySelector('[data-role="load"]').addEventListener("click", async () => {
      const btn = host.querySelector('[data-role="load"]');
      btn.disabled = true; btn.textContent = "Generating…";
      try {
        current = await global.OcsonAPI.getCustomerStatement({
          customerId,
          from: host.querySelector("#stmt-from").value,
          to: host.querySelector("#stmt-to").value
        });
        host.querySelector("#stmt-preview").innerHTML = statementHtml(current);
        host.querySelector('[data-role="csv"]').disabled = false;
        host.querySelector('[data-role="print"]').disabled = false;
      } catch (err) { U.toast(U.friendlyError(err), "error"); }
      finally { btn.disabled = false; btn.textContent = "Generate"; }
    });
    host.querySelector('[data-role="csv"]').addEventListener("click", () => { if (current) exportStatementCsv(current); });
    host.querySelector('[data-role="print"]').addEventListener("click", () => {
      if (!current) return;
      const sheet = U.qs("#statement-print");
      sheet.innerHTML = statementHtml(current);
      sheet.hidden = false;
      const restore = () => { sheet.hidden = true; window.removeEventListener("afterprint", restore); };
      window.addEventListener("afterprint", restore);
      setTimeout(restore, 5000);
      window.print();
    });
  }

  function init() {
    customerId = U.getParam("id") || "";
    if (!customerId) {
      U.qs("#profile-name").textContent = "Customer ID missing";
      U.qs("#profile-hero").innerHTML = U.emptyState("Missing customer ID", "Open a customer from the customer register.", "alert-circle");
      return;
    }
    U.qsa(".tab").forEach(tab => tab.addEventListener("click", () => switchTab(tab.dataset.tab)));
    U.qs("#edit-customer")?.addEventListener("click", openEditDialog);
    U.qs("#change-status")?.addEventListener("click", openStatusDialog);
    U.qs("#print-statement")?.addEventListener("click", openStatementDialog);
    U.qs("#comm-form")?.addEventListener("submit", async e => {
      e.preventDefault();
      try {
        await global.OcsonAPI.recordCustomerCommunication({
          customerId,
          channel: U.qs("#comm-channel").value,
          subject: U.qs("#comm-subject").value.trim(),
          message: U.qs("#comm-message").value.trim()
        });
        e.target.reset();
        U.toast("Communication recorded.", "success");
        await load();
      } catch (err) { U.toast(U.friendlyError(err), "error"); }
    });
    initPhotoUpload();
    global.OcsonKyc.initUpload({ customerId, onUploaded: load });
    load();
  }

  global.OcsonCustomerProfile = { init, load };
})(window);
