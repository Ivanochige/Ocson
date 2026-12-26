/**
 * Ocson — savings products, accounts, postings, interest, statements and receipts.
 * All postings are performed by Cloud Functions; posted entries are immutable and
 * corrected only by audited reversal entries.
 */
(function (global) {
  "use strict";

  const U = global.OcsonUtils;
  const P = global.OcsonPermissions;
  const API = global.OcsonAPI;
  let cursorStack = [null];
  let page = 0;
  let hasMore = false;
  let products = [];
  let activeAccountId = "";
  let activeDetail = null;

  function modalHost() {
    let host = U.qs("#modal-host");
    if (!host) { host = document.createElement("div"); host.id = "modal-host"; document.body.appendChild(host); }
    return host;
  }

  function closeModal() { U.qs("#modal-host")?.replaceChildren(); }

  function openModal({ title, body, footer = "", wide = false, onSubmit = null }) {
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
    return host;
  }

  function amountInput(id, label, required = true) {
    return `<div class="form-group"><label for="${id}">${U.escapeHtml(label)}${required ? " *" : ""}</label>
      <input id="${id}" name="${id}" type="text" inputmode="numeric" placeholder="Whole UGX, e.g. 50000" ${required ? "required" : ""}></div>`;
  }

  function parseAmount(value, label) {
    const raw = String(value || "").replace(/,/g, "").trim();
    if (!/^\d+$/.test(raw)) throw new Error(`${label} must be a whole UGX amount (no decimals).`);
    const num = Number(raw);
    if (!Number.isSafeInteger(num) || num <= 0) throw new Error(`${label} must be greater than zero.`);
    return num;
  }

  function idempotencyKey() {
    return (global.crypto && global.crypto.randomUUID)
      ? global.crypto.randomUUID()
      : `ocson-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }

  function badge(status) {
    const cls = { active: "badge--success", posted: "badge--success", inactive: "badge--subtle", dormant: "badge--warning", closed: "badge--danger", reversed: "badge--info" }[status] || "badge--subtle";
    return `<span class="badge ${cls}">${U.escapeHtml(status || "active")}</span>`;
  }

  function productName(id) {
    return products.find(p => p.productId === id)?.name || id || "—";
  }

  async function loadProducts() {
    try {
      const res = await API.listSavingsProducts();
      products = res.items || [];
      const select = U.qs("#s-product");
      const current = select.value;
      select.innerHTML = `<option value="">All products</option>${products.map(p =>
        `<option value="${U.escapeHtml(p.productId)}">${U.escapeHtml(p.name)} (${U.escapeHtml(p.code)})</option>`).join("")}`;
      select.value = current;
      renderProducts();
    } catch (err) {
      U.qs("#products-list").innerHTML = U.emptyState("Unable to load products", U.friendlyError(err), "alert-circle");
    }
  }

  function renderProducts() {
    const host = U.qs("#products-list");
    if (!products.length) {
      host.innerHTML = U.emptyState("No savings products", "Create a savings product with UGX limits and an interest rate.", "piggy-bank");
      return;
    }
    host.innerHTML = `<div class="table-wrap"><table class="data-table">
      <thead><tr><th>Code</th><th>Name</th><th>Min opening</th><th>Deposit range</th><th>Interest p.a.</th><th>Withdrawals</th><th>Status</th><th>Action</th></tr></thead>
      <tbody>${products.map(p => `<tr>
        <td><code>${U.escapeHtml(p.code)}</code></td><td>${U.escapeHtml(p.name)}</td>
        <td class="num">${U.escapeHtml(U.formatMoney(p.minOpeningBalanceUnits))}</td>
        <td class="num">${U.escapeHtml(U.formatMoney(p.minDepositUnits))} – ${p.maxDepositUnits ? U.escapeHtml(U.formatMoney(p.maxDepositUnits)) : "No cap"}</td>
        <td class="num">${(p.interestRateAnnualBps / 100).toFixed(2)}% · ${U.escapeHtml(p.interestPostingFrequency)}</td>
        <td>${p.allowWithdrawal ? "Allowed" : "Blocked"}</td><td>${badge(p.status)}</td>
        <td><button type="button" class="btn btn--sm btn--ghost" data-edit-product="${U.escapeHtml(p.productId)}" data-permission="change_settings">Edit</button></td>
      </tr>`).join("")}</tbody></table></div>`;
    P.applyGating(host);
    U.qsa("[data-edit-product]", host).forEach(btn => btn.addEventListener("click", () => openProductDialog(p => p.productId === btn.dataset.editProduct)));
    U.refreshIcons(host);
  }

  function openProductDialog(existing = null) {
    const p = typeof existing === "function" ? products.find(existing) : existing;
    const fields = [
      ["code", "Product code *", p?.code || "", "text", true],
      ["name", "Product name *", p?.name || "", "text", true],
      ["description", "Description", p?.description || "", "text", false],
      ["minOpeningBalanceUnits", "Minimum opening balance (UGX)", p?.minOpeningBalanceUnits ?? 0, "numeric", false],
      ["minDepositUnits", "Minimum deposit (UGX)", p?.minDepositUnits ?? 0, "numeric", false],
      ["maxDepositUnits", "Maximum deposit (UGX, 0 = no cap)", p?.maxDepositUnits ?? 0, "numeric", false],
      ["interestRateAnnualBps", "Annual interest rate (%)", p ? (p.interestRateAnnualBps / 100).toFixed(2) : "0", "decimal", false]
    ];
    const host = openModal({
      title: p ? "Edit savings product" : "New savings product",
      wide: true,
      body: `<div class="form-grid">${fields.map(([key, label, value, kind, required]) =>
        `<div class="form-group"><label for="p-${key}">${U.escapeHtml(label)}</label>
          <input id="p-${key}" name="${key}" type="text" ${kind === "numeric" ? 'inputmode="numeric"' : ""} value="${U.escapeHtml(value)}" ${required ? "required" : ""}></div>`).join("")}
        <div class="form-group"><label for="p-frequency">Interest posting frequency</label><select id="p-frequency" name="interestPostingFrequency">
          ${["monthly", "quarterly", "annual"].map(f => `<option value="${f}" ${p?.interestPostingFrequency === f ? "selected" : ""}>${f}</option>`).join("")}</select></div>
        <div class="form-group"><label for="p-status">Status</label><select id="p-status" name="status">
          ${["active", "inactive"].map(s => `<option value="${s}" ${p?.status === s ? "selected" : ""}>${s}</option>`).join("")}</select></div>
        <div class="form-group"><label for="p-withdraw">Withdrawals</label><select id="p-withdraw" name="allowWithdrawal">
          <option value="true" ${p?.allowWithdrawal !== false ? "selected" : ""}>Allowed</option>
          <option value="false" ${p?.allowWithdrawal === false ? "selected" : ""}>Blocked</option></select></div>
      </div>`,
      footer: `<button type="submit" class="btn btn--primary">Save product</button>`,
      onSubmit: async e => {
        e.preventDefault();
        const form = e.target;
        const payload = {};
        U.qsa("[name]", form).forEach(el => { payload[el.name] = el.value.trim(); });
        payload.allowWithdrawal = payload.allowWithdrawal === "true";
        try {
          if (p) await API.updateSavingsProduct({ ...payload, productId: p.productId });
          else await API.createSavingsProduct(payload);
          closeModal();
          U.toast(p ? "Savings product updated and audited." : "Savings product created.", "success");
          await loadProducts();
        } catch (err) { U.toast(U.friendlyError(err), "error"); }
      }
    });
    host.querySelector('[data-role="form"] input').focus();
  }

  function renderAccounts(items) {
    const host = U.qs("#accounts-list");
    if (!items.length) {
      host.innerHTML = U.emptyState("No savings accounts", "Open a savings account for a registered customer to begin posting transactions.", "piggy-bank");
      return;
    }
    host.innerHTML = `<div class="table-wrap"><table class="data-table">
      <thead><tr><th>Account no.</th><th>Customer</th><th>Product</th><th>Status</th><th class="num">Balance</th><th>Opened</th><th>Action</th></tr></thead>
      <tbody>${items.map(a => `<tr>
        <td><code>${U.escapeHtml(a.accountId)}</code></td>
        <td><strong>${U.escapeHtml(a.customerName || a.customerId)}</strong><br><small class="muted">${U.escapeHtml(a.customerId)}</small></td>
        <td>${U.escapeHtml(productName(a.productId))}</td>
        <td>${badge(a.status)}</td>
        <td class="num"><strong>${U.escapeHtml(U.formatMoney(a.derivedBalanceUnits))}</strong></td>
        <td>${U.escapeHtml(U.formatDate(a.createdAt))}</td>
        <td><button type="button" class="btn btn--sm btn--ghost" data-open-account="${U.escapeHtml(a.accountId)}">Open details</button></td>
      </tr>`).join("")}</tbody></table></div>`;
    U.qsa("[data-open-account]", host).forEach(btn => btn.addEventListener("click", () => loadAccountDetail(btn.dataset.openAccount)));
    U.refreshIcons(host);
  }

  async function loadAccounts() {
    const host = U.qs("#accounts-list");
    U.setLoading(host, true, "Loading savings accounts…");
    try {
      const res = await API.searchSavingsAccounts({
        query: U.qs("#s-q")?.value || "",
        status: U.qs("#s-status")?.value || "",
        productId: U.qs("#s-product")?.value || "",
        customerId: U.qs("#s-customer")?.value || "",
        cursor: cursorStack[page] || "",
        pageSize: 15
      });
      U.setLoading(host, false);
      hasMore = Boolean(res.hasMore);
      if (hasMore && cursorStack.length <= page + 1) cursorStack.push(res.nextCursor);
      renderAccounts(res.items || []);
      U.qs("#s-prev").disabled = page === 0;
      U.qs("#s-next").disabled = !hasMore;
    } catch (err) {
      U.setLoading(host, false);
      host.innerHTML = U.emptyState("Unable to load savings accounts", U.friendlyError(err), "alert-circle");
      U.toast(U.friendlyError(err), "error");
    }
  }

  function openAccountDialog() {
    const host = openModal({
      title: "Open savings account",
      body: `<div class="form-group"><label for="oa-customer">Customer ID *</label><input id="oa-customer" required placeholder="CUS00001"></div>
        <div class="form-group"><label for="oa-product">Savings product *</label><select id="oa-product" required>
          ${products.filter(p => p.status === "active").map(p => `<option value="${U.escapeHtml(p.productId)}">${U.escapeHtml(p.name)} — min opening ${U.escapeHtml(U.formatMoney(p.minOpeningBalanceUnits))}</option>`).join("")}
        </select></div>
        ${amountInput("oa-opening", "Opening deposit (UGX, 0 allowed)")}
        <div class="form-group"><label for="oa-method">Deposit payment method</label><select id="oa-method">
          ${["cash", "bank_transfer", "mobile_money", "cheque", "other"].map(m => `<option value="${m}">${m.replace(/_/g, " ")}</option>`).join("")}</select></div>
        <div class="form-group"><label for="oa-notes">Notes</label><textarea id="oa-notes" rows="2"></textarea></div>`,
      footer: `<button type="submit" class="btn btn--primary">Open account</button>`,
      onSubmit: async e => {
        e.preventDefault();
        const opening = String(U.qs("#oa-opening").value).replace(/,/g, "").trim();
        if (!/^\d+$/.test(opening)) { U.toast("Opening deposit must be a whole UGX amount.", "error"); return; }
        try {
          const res = await API.openSavingsAccount({
            customerId: U.qs("#oa-customer").value.trim(),
            productId: U.qs("#oa-product").value,
            openingDepositUnits: Number(opening),
            paymentMethod: U.qs("#oa-method").value,
            notes: U.qs("#oa-notes").value.trim()
          });
          closeModal();
          U.toast(`Savings account ${res.accountId} opened.`, "success");
          cursorStack = [null]; page = 0;
          await loadAccounts();
          await loadAccountDetail(res.accountId);
        } catch (err) { U.toast(U.friendlyError(err), "error"); }
      }
    });
    host.querySelector("#oa-customer").focus();
  }

  function openPostingDialog(kind) {
    const isDeposit = kind === "deposit";
    const host = openModal({
      title: isDeposit ? "Record savings deposit" : "Record savings withdrawal",
      body: `<p class="muted">Account <code>${U.escapeHtml(activeAccountId)}</code> · current derived balance <strong>${U.escapeHtml(U.formatMoney(activeDetail?.account?.derivedBalanceUnits || 0))}</strong></p>
        ${amountInput("post-amount", isDeposit ? "Deposit amount (UGX)" : "Withdrawal amount (UGX)")}
        <div class="form-group"><label for="post-method">Payment method *</label><select id="post-method" required>
          ${["cash", "bank_transfer", "mobile_money", "cheque", "other"].map(m => `<option value="${m}">${m.replace(/_/g, " ")}</option>`).join("")}</select></div>
        <div class="form-group"><label for="post-notes">Notes</label><textarea id="post-notes" rows="2"></textarea></div>`,
      footer: `<button type="submit" class="btn btn--primary">Post ${kind}</button>`,
      onSubmit: async e => {
        e.preventDefault();
        try {
          const amountUnits = parseAmount(U.qs("#post-amount").value, "Amount");
          const payload = {
            accountId: activeAccountId, amountUnits,
            paymentMethod: U.qs("#post-method").value,
            notes: U.qs("#post-notes").value.trim(),
            idempotencyKey: idempotencyKey()
          };
          const res = isDeposit ? await API.recordSavingsDeposit(payload) : await API.recordSavingsWithdrawal(payload);
          closeModal();
          U.toast(res.duplicate ? "Duplicate request ignored (idempotency key matched)." : `${isDeposit ? "Deposit" : "Withdrawal"} ${res.transaction.reference} posted.`, "success");
          await loadAccountDetail(activeAccountId);
          await loadAccounts();
        } catch (err) { U.toast(U.friendlyError(err), "error"); }
      }
    });
    host.querySelector("#post-amount").focus();
  }

  async function reverseTransaction(transactionId, reference) {
    const reason = await U.promptDialog({
      title: `Reverse ${reference}`, label: "Reason (required, recorded in audit log)",
      placeholder: "Explain why this posted entry is being reversed", confirmLabel: "Post reversal", danger: true
    });
    if (!reason) return;
    try {
      const res = await API.reverseSavingsTransaction({ transactionId, reason });
      U.toast(`Reversal ${res.reversal.reference} posted; original entry preserved.`, "success");
      await loadAccountDetail(activeAccountId);
      await loadAccounts();
    } catch (err) { U.toast(U.friendlyError(err), "error"); }
  }

  function renderStatementSheet(st) {
    const brand = st.branding || global.OcsonBranding.get();
    const acct = st.account || {};
    const cust = st.customer || {};
    return `<div class="statement-header">
      <div class="brand-lockup">${brand.logoUrl
        ? `<img src="${U.escapeHtml(brand.logoUrl)}" alt="Organisation logo" class="brand-lockup__logo">`
        : `<span class="brand-lockup__text">${U.escapeHtml(brand.displayName || "OCSON")}</span>`}</div>
      <h2>Savings account statement</h2>
      <p><code>${U.escapeHtml(acct.accountId || "")}</code> · ${U.escapeHtml(cust.fullName || "")} · ${U.escapeHtml(productName(acct.productId))}</p>
      <p class="muted">Period: ${st.from || "All"} to ${st.to || "Today"} · Generated ${U.escapeHtml(U.formatDateTime(st.generatedAt))} · Currency: ${U.escapeHtml(brand.currency || "UGX")}</p>
    </div>
    ${st.rows.length ? `<div class="table-wrap"><table class="data-table">
      <thead><tr><th>Date</th><th>Reference</th><th>Type</th><th>Description</th><th class="num">Amount</th><th class="num">Balance</th></tr></thead>
      <tbody>${st.rows.map(r => `<tr><td>${U.escapeHtml(r.date)}</td><td><code>${U.escapeHtml(r.reference)}</code></td><td>${U.escapeHtml(r.type)}</td><td>${U.escapeHtml(r.description)}</td><td class="num">${U.escapeHtml(U.formatMoney(r.amountUnits))}</td><td class="num">${U.escapeHtml(U.formatMoney(r.balanceUnits))}</td></tr>`).join("")}</tbody>
    </table></div>` : U.emptyState("No postings in this period", "Deposits, withdrawals, interest and reversals will appear here.")}
    <p style="margin-top:1rem"><strong>Opening balance:</strong> ${U.escapeHtml(U.formatMoney(st.openingBalanceUnits))} · <strong>Closing balance:</strong> ${U.escapeHtml(U.formatMoney(st.closingBalanceUnits))}</p>`;
  }

  function printHtml(html) {
    const sheet = U.qs("#savings-print");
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
      title: "Savings statement",
      wide: true,
      body: `<div class="form-grid">
          <div class="form-group"><label for="st-from">From (optional)</label><input id="st-from" type="date"></div>
          <div class="form-group"><label for="st-to">To (optional)</label><input id="st-to" type="date"></div>
        </div>
        <div class="filter-actions"><button type="button" class="btn btn--primary btn--sm" data-role="generate">Generate</button></div>
        <div id="st-preview" style="margin-top:1rem">${U.emptyState("Choose a period", "Leave dates blank for all postings, then click Generate.", "file-text")}</div>`,
      footer: `<button type="button" class="btn btn--secondary" data-role="csv" disabled>Export CSV</button>
               <button type="button" class="btn btn--primary" data-role="print" disabled>Print</button>`
    });
    host.querySelector('[data-role="generate"]').addEventListener("click", async () => {
      const btn = host.querySelector('[data-role="generate"]');
      btn.disabled = true; btn.textContent = "Generating…";
      try {
        current = await API.getSavingsStatement({
          accountId: activeAccountId,
          from: host.querySelector("#st-from").value,
          to: host.querySelector("#st-to").value
        });
        host.querySelector("#st-preview").innerHTML = renderStatementSheet(current);
        host.querySelector('[data-role="csv"]').disabled = false;
        host.querySelector('[data-role="print"]').disabled = false;
      } catch (err) { U.toast(U.friendlyError(err), "error"); }
      finally { btn.disabled = false; btn.textContent = "Generate"; }
    });
    host.querySelector('[data-role="csv"]').addEventListener("click", () => {
      if (!current) return;
      U.exportCSV(`Ocson-savings-${activeAccountId}-${U.todayISO()}.csv`,
        ["Date", "Reference", "Type", "Description", "Amount (UGX)", "Balance (UGX)"],
        current.rows.map(r => [r.date, r.reference, r.type, r.description, r.amountUnits, r.balanceUnits]));
      U.toast("Statement exported as CSV.", "success");
    });
    host.querySelector('[data-role="print"]').addEventListener("click", () => {
      if (current) printHtml(renderStatementSheet(current));
    });
  }

  async function openReceipt(transactionId) {
    try {
      const r = await API.getSavingsReceipt(transactionId);
      const t = r.transaction;
      const brand = r.branding || global.OcsonBranding.get();
      printHtml(`<div class="statement-header">
        <div class="brand-lockup">${brand.logoUrl
          ? `<img src="${U.escapeHtml(brand.logoUrl)}" alt="Organisation logo" class="brand-lockup__logo">`
          : `<span class="brand-lockup__text">${U.escapeHtml(brand.displayName || "OCSON")}</span>`}</div>
        <h2>Savings transaction receipt</h2>
        <p class="muted">Generated ${U.escapeHtml(U.formatDateTime(r.generatedAt))} · Currency: ${U.escapeHtml(brand.currency || "UGX")}</p>
      </div>
      <dl class="detail-list">
        <div class="detail-row"><dt>Reference</dt><dd><code>${U.escapeHtml(t.reference)}</code></dd></div>
        <div class="detail-row"><dt>Date</dt><dd>${U.escapeHtml(U.formatDate(t.postedAt))}</dd></div>
        <div class="detail-row"><dt>Account</dt><dd>${U.escapeHtml(r.account?.accountId || t.accountId)}</dd></div>
        <div class="detail-row"><dt>Customer</dt><dd>${U.escapeHtml(r.customer?.fullName || t.customerId)}</dd></div>
        <div class="detail-row"><dt>Type</dt><dd>${U.escapeHtml(t.type)}</dd></div>
        <div class="detail-row"><dt>Amount</dt><dd><strong>${U.escapeHtml(U.formatMoney(t.amountUnits))}</strong></dd></div>
        <div class="detail-row"><dt>Payment method</dt><dd>${U.escapeHtml(t.paymentMethod || "—")}</dd></div>
        <div class="detail-row"><dt>Notes</dt><dd>${U.escapeHtml(t.notes || "—")}</dd></div>
        <div class="detail-row"><dt>Reversal of</dt><dd>${U.escapeHtml(t.reversalOf || "—")}</dd></div>
        <div class="detail-row"><dt>Posted by</dt><dd>${U.escapeHtml(t.createdBy)}</dd></div>
      </dl>`);
    } catch (err) { U.toast(U.friendlyError(err), "error"); }
  }

  function renderDetail(data) {
    const a = data.account;
    activeDetail = data;
    U.qs("#detail-title").textContent = `${a.accountId} · ${data.customer?.fullName || a.customerId}`;
    U.qs("#detail-summary").innerHTML = `
      <article class="card card--pad"><h3>Account</h3><dl class="detail-list">
        <div class="detail-row"><dt>Account number</dt><dd><code>${U.escapeHtml(a.accountId)}</code></dd></div>
        <div class="detail-row"><dt>Customer</dt><dd>${U.escapeHtml(data.customer?.fullName || a.customerId)} · ${U.escapeHtml(data.customer?.phone || "")}</dd></div>
        <div class="detail-row"><dt>Product</dt><dd>${U.escapeHtml(data.product?.name || a.productId)}</dd></div>
        <div class="detail-row"><dt>Status</dt><dd>${badge(a.status)}</dd></div>
        <div class="detail-row"><dt>Opened</dt><dd>${U.escapeHtml(U.formatDate(a.createdAt))}</dd></div>
      </dl></article>
      <article class="card card--pad"><h3>Derived balance</h3><dl class="detail-list">
        <div class="detail-row"><dt>Posted balance (transactions)</dt><dd><strong>${U.escapeHtml(U.formatMoney(data.computed.balanceUnits))}</strong></dd></div>
        <div class="detail-row"><dt>Total deposits</dt><dd>${U.escapeHtml(U.formatMoney(data.computed.depositsUnits))}</dd></div>
        <div class="detail-row"><dt>Total withdrawals</dt><dd>${U.escapeHtml(U.formatMoney(data.computed.withdrawalsUnits))}</dd></div>
        <div class="detail-row"><dt>Total interest</dt><dd>${U.escapeHtml(U.formatMoney(data.computed.interestUnits))}</dd></div>
        <div class="detail-row"><dt>Reversals posted</dt><dd>${U.escapeHtml(U.formatMoney(data.computed.reversalsUnits))}</dd></div>
        <div class="detail-row"><dt>Last interest date</dt><dd>${U.escapeHtml(a.lastInterestPostedDate || "—")}</dd></div>
      </dl></article>`;
    U.qs("#detail-warning").innerHTML = data.truncated
      ? `<div class="notice notice--info">Showing the latest ${data.transactions.length} postings only; balances are derived from the bounded transaction set. Use a dated statement for full history.</div>`
      : (data.mismatch ? `<div class="notice notice--info">Balance reconciliation note: derived transaction sum differs from the account memo; contact an administrator.</div>` : "");
    const rows = (data.statement || []).slice().reverse();
    U.qs("#detail-transactions").innerHTML = rows.length
      ? `<div class="table-wrap"><table class="data-table">
          <thead><tr><th>Date</th><th>Reference</th><th>Type</th><th class="num">Amount</th><th class="num">Balance</th><th>Notes</th><th>Actions</th></tr></thead>
          <tbody>${rows.map(r => `<tr>
            <td>${U.escapeHtml(r.date)}</td>
            <td><code>${U.escapeHtml(r.reference)}</code></td>
            <td>${U.escapeHtml(r.type)}${r.reversalOf ? ` <span class="badge badge--info">reversal</span>` : ""}</td>
            <td class="num">${U.escapeHtml(U.formatMoney(r.amountUnits))}</td>
            <td class="num">${U.escapeHtml(U.formatMoney(r.balanceUnits))}</td>
            <td>${U.escapeHtml(r.description)}</td>
            <td><button type="button" class="btn btn--sm btn--ghost" data-receipt="${U.escapeHtml(r.transactionId)}">Receipt</button>
              ${P.has("reverse_transactions") && !r.reversalOf ? `<button type="button" class="btn btn--sm btn--ghost" data-reverse="${U.escapeHtml(r.transactionId)}" data-ref="${U.escapeHtml(r.reference)}">Reverse</button>` : ""}</td>
          </tr>`).join("")}</tbody></table></div>`
      : U.emptyState("No posted transactions", "Deposits, withdrawals and interest will appear here.");
    U.qsa("[data-receipt]", U.qs("#detail-transactions")).forEach(btn =>
      btn.addEventListener("click", () => openReceipt(btn.dataset.receipt)));
    U.qsa("[data-reverse]", U.qs("#detail-transactions")).forEach(btn =>
      btn.addEventListener("click", () => reverseTransaction(btn.dataset.reverse, btn.dataset.ref)));
    U.refreshIcons(U.qs("#account-detail"));
    P.applyGating(U.qs("#account-detail"));
  }

  async function loadAccountDetail(accountId) {
    activeAccountId = accountId;
    U.qs("#account-detail").hidden = false;
    U.setLoading("#detail-summary", true, "Loading account…");
    try {
      const res = await API.getSavingsAccount(accountId);
      U.setLoading("#detail-summary", false);
      renderDetail(res);
      U.qs("#account-detail").scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (err) {
      U.setLoading("#detail-summary", false);
      U.toast(U.friendlyError(err), "error");
      U.qs("#account-detail").hidden = true;
    }
  }

  async function openInterestDialog() {
    const host = openModal({
      title: "Post savings interest",
      body: `<div class="form-group"><label for="int-account">Account (blank = all active accounts, max 100)</label><input id="int-account" placeholder="SAV-YYYY-00001"></div>
        <div class="form-group"><label for="int-date">As-of date (YYYY-MM-DD)</label><input id="int-date" type="date" value="${U.todayISO()}" required></div>
        <div class="form-group"><label for="int-rate">Interest rate override (%) — optional</label><input id="int-rate" type="text" inputmode="decimal" placeholder="Uses product rate when blank"></div>
        <div class="form-group"><label for="int-notes">Notes</label><input id="int-notes" maxlength="500"></div>
        <p class="muted">Interest uses simple annual rate on the posted balance for the days since the last interest posting, capped at 366 days. Postings are immutable and audited.</p>`,
      footer: `<button type="submit" class="btn btn--primary">Post interest</button>`,
      onSubmit: async e => {
        e.preventDefault();
        try {
          const payload = {
            accountId: U.qs("#int-account").value.trim(),
            asOfDate: U.qs("#int-date").value,
            notes: U.qs("#int-notes").value.trim()
          };
          if (U.qs("#int-rate").value.trim()) payload.rateOverrideBps = U.qs("#int-rate").value.trim();
          const res = await API.postSavingsInterest(payload);
          closeModal();
          U.toast(`Interest posted to ${res.postedCount} account(s).`, "success");
          if (activeAccountId) await loadAccountDetail(activeAccountId);
          await loadAccounts();
        } catch (err) { U.toast(U.friendlyError(err), "error"); }
      }
    });
    host.querySelector("#int-date").focus();
  }

  function init() {
    U.qs("#toggle-products")?.addEventListener("click", () => {
      const section = U.qs("#products-section");
      section.hidden = !section.hidden;
      U.refreshIcons(section);
    });
    U.qs("#close-products")?.addEventListener("click", () => { U.qs("#products-section").hidden = true; });
    U.qs("#add-product")?.addEventListener("click", () => openProductDialog());
    U.qs("#open-account")?.addEventListener("click", () => {
      if (!products.some(p => p.status === "active")) { U.toast("Create an active savings product first.", "warning"); return; }
      openAccountDialog();
    });
    U.qs("#post-interest")?.addEventListener("click", openInterestDialog);
    U.qs("#account-filters")?.addEventListener("submit", e => { e.preventDefault(); cursorStack = [null]; page = 0; loadAccounts(); });
    U.qs("#s-q")?.addEventListener("input", U.debounce(() => { cursorStack = [null]; page = 0; loadAccounts(); }, 350));
    U.qs("#s-clear")?.addEventListener("click", () => { U.qs("#account-filters").reset(); cursorStack = [null]; page = 0; loadAccounts(); });
    U.qs("#s-prev")?.addEventListener("click", () => { if (page > 0) { page--; loadAccounts(); } });
    U.qs("#s-next")?.addEventListener("click", () => { if (hasMore) { page++; loadAccounts(); } });
    U.qs("#close-detail")?.addEventListener("click", () => { U.qs("#account-detail").hidden = true; });
    U.qs("#detail-deposit")?.addEventListener("click", () => openPostingDialog("deposit"));
    U.qs("#detail-withdraw")?.addEventListener("click", () => openPostingDialog("withdrawal"));
    U.qs("#detail-statement")?.addEventListener("click", openStatementDialog);
    P.applyGating(document.body);
    loadProducts().finally(loadAccounts);
    U.refreshIcons();
  }

  global.OcsonSavings = { init, loadAccounts, loadAccountDetail, openProductDialog };
})(window);
