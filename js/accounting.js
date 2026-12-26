/**
 * Ocson — Accounting UI: financial statements, chart of accounts, double-entry
 * journals, general ledger, cashbook, expense vouchers, bank reconciliations
 * and accounting periods. All postings are immutable server-side.
 */
(function (global) {
  "use strict";

  const U = global.OcsonUtils;
  const P = global.OcsonPermissions;
  const API = global.OcsonAPI;
  let accounts = [], cashAccounts = [], bankAccounts = [], periods = [];
  let journalCursorStack = [null], journalPage = 0, journalHasMore = false;
  let expenseCursorStack = [null], expensePage = 0, expenseHasMore = false;
  let currentStatement = null;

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
  function accountName(id) {
    const a = accounts.find(x => x.accountId === id);
    return a ? `${a.code} · ${a.name}` : id || "—";
  }
  function accountTypeOptions(selected = "") {
    return ["asset", "liability", "equity", "income", "expense"]
      .map(t => `<option value="${t}" ${selected === t ? "selected" : ""}>${t}</option>`).join("");
  }
  function accountOptions(filterType = "", selected = "", includeBlank = false) {
    const list = accounts.filter(a => a.status === "active" && (!filterType || a.type === filterType));
    return `${includeBlank ? `<option value="">Select an account</option>` : ""}` +
      list.map(a => `<option value="${U.escapeHtml(a.accountId)}" ${selected === a.accountId ? "selected" : ""}>${U.escapeHtml(a.code)} · ${U.escapeHtml(a.name)} (${a.type})</option>`).join("");
  }
  function cashAccountOptions(selected = "") {
    return `<option value="">All accounts</option>` +
      [...cashAccounts.map(a => ({ accountId: a.cashAccountId, name: a.name })),
        ...bankAccounts.map(a => ({ accountId: a.bankAccountId, name: `${a.accountName} · ${a.institution}` }))]
        .map(a => `<option value="${U.escapeHtml(a.accountId)}" ${selected === a.accountId ? "selected" : ""}>${U.escapeHtml(a.name)}</option>`).join("");
  }
  function badge(status) {
    const cls = {
      active: "badge--success", posted: "badge--success", reconciled: "badge--success", open: "badge--success",
      reversal: "badge--warning", variance: "badge--warning", closed: "badge--subtle",
      inactive: "badge--subtle", system: "badge--subtle"
    }[status] || "badge--subtle";
    return `<span class="badge ${cls}">${U.escapeHtml(status || "")}</span>`;
  }
  function money(n) { return U.escapeHtml(U.formatMoney(n)); }

  function switchTab(tab) {
    U.qsa("[data-acc-tab]").forEach(b => {
      const on = b.dataset.accTab === tab;
      b.classList.toggle("tab--active", on);
      b.setAttribute("aria-selected", String(on));
    });
    U.qsa(".acc-panel").forEach(p => { p.hidden = p.id !== `acc-panel-${tab}`; });
    U.refreshIcons();
  }

  function renderStatements(s) {
    const inc = s.incomeStatement, bs = s.balanceSheet;
    const table = (title, rows, totalLabel, total) => `<article class="card card--pad">
      <h3>${U.escapeHtml(title)}</h3>
      ${rows.length ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>Code</th><th>Account</th><th class="num">Balance (UGX)</th></tr></thead>
        <tbody>${rows.map(r => `<tr><td><code>${U.escapeHtml(r.code)}</code></td><td>${U.escapeHtml(r.name)}</td><td class="num">${money(r.balanceUnits)}</td></tr>`).join("")}</tbody></table></div>` : U.emptyState("No accounts with activity", "Post journal entries to see derived figures.")}
      <p class="muted" style="margin-top:.75rem"><strong>${U.escapeHtml(totalLabel)}:</strong> ${money(total)}</p>
    </article>`;
    U.qs("#fs-result").innerHTML = `<div class="profile-grid">
      ${table("Income", inc.income, "Total income", inc.totalIncome)}
      ${table("Expenses", inc.expenses, "Total expenses", inc.totalExpenses)}
    </div>
    <div class="profile-grid" style="margin-top:1rem">
      <article class="card card--pad"><h3>Net result for period</h3><dl class="detail-list">
        <div class="detail-row"><dt>Total income</dt><dd>${money(inc.totalIncome)}</dd></div>
        <div class="detail-row"><dt>Total expenses</dt><dd>${money(inc.totalExpenses)}</dd></div>
        <div class="detail-row"><dt>${inc.netResult >= 0 ? "Net profit" : "Net loss"}</dt><dd><strong>${money(inc.netProfit || inc.netLoss)}</strong></dd></div>
      </dl></article>
      <article class="card card--pad"><h3>Balance sheet check</h3><dl class="detail-list">
        <div class="detail-row"><dt>Total assets</dt><dd>${money(bs.totalAssets)}</dd></div>
        <div class="detail-row"><dt>Liabilities + equity + cumulative result</dt><dd>${money(bs.totalLiabilitiesAndEquity)}</dd></div>
        <div class="detail-row"><dt>Balanced</dt><dd>${bs.balanced ? badge("reconciled") : badge("variance")}</dd></div>
      </dl></article>
    </div>
    <div class="profile-grid" style="margin-top:1rem">
      ${table("Assets", bs.assets, "Total assets", bs.totalAssets)}
      ${table("Liabilities", bs.liabilities, "Total liabilities", bs.totalLiabilities)}
      ${table("Equity", bs.equity, "Total equity", bs.totalEquity)}
    </div>`;
  }

  async function loadStatements() {
    const host = U.qs("#fs-result");
    U.setLoading(host, true, "Deriving financial statements from posted journals…");
    try {
      const s = await API.getFinancialStatements({
        from: U.qs("#fs-from").value, to: U.qs("#fs-to").value
      });
      U.setLoading(host, false);
      currentStatement = s;
      U.qs("#fs-notices").innerHTML = s.truncated
        ? `<div class="notice notice--info">Bounded posting limit reached; figures cover the most recent posted journal lines. Reconcile with an administrator for a full close.</div>` : "";
      renderStatements(s);
    } catch (err) {
      U.setLoading(host, false);
      host.innerHTML = U.emptyState("Unable to generate statements", U.friendlyError(err), "alert-circle");
      U.toast(U.friendlyError(err), "error");
    }
  }

  async function loadTrialBalance() {
    const host = U.qs("#tb-result");
    U.setLoading(host, true, "Preparing trial balance…");
    try {
      const tb = await API.getTrialBalance({ asOfDate: U.qs("#fs-to").value });
      U.setLoading(host, false);
      U.qs("#tb-result").innerHTML = `<div class="card card--pad"><div class="section-heading"><h2>Trial balance as at ${U.escapeHtml(tb.asOfDate)}</h2>
        ${tb.balanced ? badge("reconciled") : badge("variance")}</div>
        ${tb.rows.length ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>Code</th><th>Account</th><th>Type</th><th class="num">Debit</th><th class="num">Credit</th><th class="num">Balance</th></tr></thead>
          <tbody>${tb.rows.map(r => `<tr><td><code>${U.escapeHtml(r.code)}</code></td><td>${U.escapeHtml(r.name)}</td><td>${U.escapeHtml(r.type)}</td>
            <td class="num">${money(r.debitUnits)}</td><td class="num">${money(r.creditUnits)}</td><td class="num"><strong>${money(r.balanceUnits)}</strong></td></tr>`).join("")}</tbody>
          <tfoot><tr><th colspan="3">Totals</th><th class="num">${money(tb.totalDebitUnits)}</th><th class="num">${money(tb.totalCreditUnits)}</th><th></th></tr></tfoot>
          </table></div>` : U.emptyState("No accounts configured", "Seed the default chart of accounts first.", "book-open")}
        ${tb.truncated ? `<div class="notice notice--info">Bounded posting limit reached.</div>` : ""}
      </div>`;
    } catch (err) {
      U.setLoading(host, false);
      U.toast(U.friendlyError(err), "error");
    }
  }

  function printStatements() {
    if (!currentStatement) return;
    const s = currentStatement, inc = s.incomeStatement, bs = s.balanceSheet;
    const rows = arr => arr.map(r => `<tr><td>${U.escapeHtml(r.code)}</td><td>${U.escapeHtml(r.name)}</td><td class="num">${money(r.balanceUnits)}</td></tr>`).join("");
    const sheet = U.qs("#acc-print");
    sheet.innerHTML = `<div class="brand-lockup"><span class="brand-lockup__text">${U.escapeHtml(global.OcsonBranding.get().displayName || "OCSON")}</span></div>
      <h2>Financial statements</h2><p>Period: ${U.escapeHtml(s.from || "Start")} to ${U.escapeHtml(s.to || "Today")} · UGX · Generated ${U.escapeHtml(U.formatDateTime(s.generatedAt))}</p>
      <h3>Income statement</h3><table class="data-table"><tbody>${rows(inc.income)}${rows(inc.expenses)}
        <tr><th colspan="2">Net ${inc.netResult >= 0 ? "profit" : "loss"}</th><th class="num">${money(inc.netProfit || inc.netLoss)}</th></tr></tbody></table>
      <h3>Balance sheet</h3><table class="data-table"><tbody>${rows(bs.assets)}${rows(bs.liabilities)}${rows(bs.equity)}
        <tr><th colspan="2">Total assets</th><th class="num">${money(bs.totalAssets)}</th></tr>
        <tr><th colspan="2">Liabilities + equity + cumulative result</th><th class="num">${money(bs.totalLiabilitiesAndEquity)}</th></tr></tbody></table>`;
    sheet.hidden = false;
    const restore = () => { sheet.hidden = true; window.removeEventListener("afterprint", restore); };
    window.addEventListener("afterprint", restore);
    setTimeout(restore, 5000);
    window.print();
  }

  /* --------------------------- Chart of accounts ---------------------------- */
  function renderAccounts() {
    const host = U.qs("#accounts-list");
    if (!accounts.length) {
      host.innerHTML = U.emptyState("No accounts configured", "Seed the default Ocson chart of accounts to begin double-entry posting.", "book-open");
      return;
    }
    host.innerHTML = `<div class="table-wrap"><table class="data-table"><thead><tr><th>Code</th><th>Account</th><th>Type</th><th>Normal balance</th><th>Description</th><th>Status</th><th>Action</th></tr></thead>
      <tbody>${accounts.map(a => `<tr><td><code>${U.escapeHtml(a.code)}</code></td><td><strong>${U.escapeHtml(a.name)}</strong></td>
        <td>${U.escapeHtml(a.type)}</td><td>${U.escapeHtml(a.normalBalance)}</td><td>${U.escapeHtml(a.description || "—")}</td>
        <td>${badge(a.status)}</td>
        <td>${!a.system ? `<button type="button" class="btn btn--sm btn--ghost" data-acc-edit="${U.escapeHtml(a.accountId)}" data-permission="change_settings">Edit</button>` : badge("system")}</td>
      </tr>`).join("")}</tbody></table></div>`;
    P.applyGating(host);
    U.qsa("[data-acc-edit]", host).forEach(b => b.addEventListener("click", () => openAccountDialog(accounts.find(a => a.accountId === b.dataset.accEdit))));
    U.refreshIcons(host);
  }

  function openAccountDialog(a = null) {
    openModal({
      title: a ? `Edit account ${a.code}` : "New ledger account",
      body: `<div class="form-grid">
          ${a ? "" : `<div class="form-group"><label for="ac-code">Account code *</label><input id="ac-code" required maxlength="30" placeholder="5200"></div>`}
          <div class="form-group"><label for="ac-name">Account name *</label><input id="ac-name" required maxlength="200" value="${U.escapeHtml(a?.name || "")}"></div>
          ${a ? "" : `<div class="form-group"><label for="ac-type">Account type *</label><select id="ac-type" required>${accountTypeOptions()}</select></div>`}
          <div class="form-group"><label for="ac-status">Status</label><select id="ac-status">
            ${["active", "inactive"].map(s => `<option value="${s}" ${a?.status === s ? "selected" : ""}>${s}</option>`).join("")}</select></div>
        </div>
        <div class="form-group"><label for="ac-desc">Description</label><textarea id="ac-desc" rows="2" maxlength="500">${U.escapeHtml(a?.description || "")}</textarea></div>`,
      footer: `<button type="submit" class="btn btn--primary">${a ? "Save account" : "Create account"}</button>`,
      onSubmit: async e => {
        e.preventDefault();
        try {
          if (a) {
            await API.updateAccount({ accountId: a.accountId, name: U.qs("#ac-name").value.trim(), status: U.qs("#ac-status").value, description: U.qs("#ac-desc").value.trim() });
          } else {
            await API.createAccount({ code: U.qs("#ac-code").value.trim(), name: U.qs("#ac-name").value.trim(), type: U.qs("#ac-type").value, description: U.qs("#ac-desc").value.trim() });
          }
          closeModal(); U.toast(a ? "Account updated and audited." : "Account created.", "success");
          await reloadReferenceData();
        } catch (err) { U.toast(U.friendlyError(err), "error"); }
      }
    });
  }

  /* ---------------------------- Journal entries ----------------------------- */
  function renderJournals(items) {
    const host = U.qs("#journals-list");
    if (!items.length) {
      host.innerHTML = U.emptyState("No journal entries", "Post a balanced double-entry journal or record an expense.", "book-open");
      return;
    }
    host.innerHTML = `<div class="table-wrap"><table class="data-table"><thead><tr><th>Reference</th><th>Date</th><th>Type</th><th>Description</th><th class="num">Debits</th><th class="num">Credits</th><th>Status</th><th>Action</th></tr></thead>
      <tbody>${items.map(e => `<tr><td><code>${U.escapeHtml(e.reference)}</code></td><td>${U.escapeHtml(e.postingDate)}</td>
        <td>${U.escapeHtml(e.type)}</td><td>${U.escapeHtml(e.description)}</td><td class="num">${money(e.debitUnits)}</td><td class="num">${money(e.creditUnits)}</td>
        <td>${badge(e.status)}</td>
        <td><div class="filter-actions">
          <button type="button" class="btn btn--sm btn--ghost" data-jn-view="${U.escapeHtml(e.journalEntryId)}">Lines</button>
          ${e.type !== "reversal" && P.has("reverse_transactions") ? `<button type="button" class="btn btn--sm btn--ghost" data-jn-reverse="${U.escapeHtml(e.journalEntryId)}" data-ref="${U.escapeHtml(e.reference)}">Reverse</button>` : ""}
        </div></td></tr>`).join("")}</tbody></table></div>`;
    P.applyGating(host);
    U.qsa("[data-jn-view]", host).forEach(b => b.addEventListener("click", () => openJournalDetail(b.dataset.jnView)));
    U.qsa("[data-jn-reverse]", host).forEach(b => b.addEventListener("click", () => reverseJournal(b.dataset.jnReverse, b.dataset.ref)));
    U.refreshIcons(host);
  }

  async function loadJournals() {
    const host = U.qs("#journals-list");
    U.setLoading(host, true, "Loading journal entries…");
    try {
      const res = await API.searchJournalEntries({
        from: U.qs("#jn-from").value, to: U.qs("#jn-to").value,
        type: U.qs("#jn-type").value, cursor: journalCursorStack[journalPage] || "", pageSize: 15
      });
      U.setLoading(host, false);
      journalHasMore = Boolean(res.hasMore);
      if (journalHasMore && journalCursorStack.length <= journalPage + 1) journalCursorStack.push(res.nextCursor);
      renderJournals(res.items || []);
      U.qs("#jn-prev").disabled = journalPage === 0;
      U.qs("#jn-next").disabled = !journalHasMore;
    } catch (err) {
      U.setLoading(host, false);
      host.innerHTML = U.emptyState("Unable to load journals", U.friendlyError(err), "alert-circle");
      U.toast(U.friendlyError(err), "error");
    }
  }

  async function openJournalDetail(journalEntryId) {
    try {
      const res = await API.getJournalEntry(journalEntryId);
      const e = res.entry;
      openModal({
        title: `Journal ${e.reference}`, wide: true,
        body: `<p class="muted">${U.escapeHtml(e.postingDate)} · ${U.escapeHtml(e.description)} · ${badge(e.status)}</p>
          <div class="table-wrap"><table class="data-table"><thead><tr><th>#</th><th>Account</th><th>Memo</th><th class="num">Debit</th><th class="num">Credit</th></tr></thead>
          <tbody>${res.lines.map(l => `<tr><td>${l.lineNumber}</td><td>${U.escapeHtml(accountName(l.accountId))}</td><td>${U.escapeHtml(l.memo || "—")}</td>
            <td class="num">${money(l.debitUnits)}</td><td class="num">${money(l.creditUnits)}</td></tr>`).join("")}</tbody>
          <tfoot><tr><th colspan="3">Totals</th><th class="num">${money(e.debitUnits)}</th><th class="num">${money(e.creditUnits)}</th></tr></tfoot></table></div>
          ${e.reversalOf ? `<p class="muted">Reversal of ${U.escapeHtml(e.reversalOf)} · ${U.escapeHtml(e.reversalReason)}</p>` : ""}`
      });
    } catch (err) { U.toast(U.friendlyError(err), "error"); }
  }

  async function reverseJournal(journalEntryId, reference) {
    const reason = await U.promptDialog({
      title: `Reverse ${reference}`, label: "Reversal reason (required, audited)",
      placeholder: "Explain why this posted journal is being reversed", confirmLabel: "Post reversal", danger: true
    });
    if (!reason) return;
    try {
      const res = await API.reverseJournalEntry({ journalEntryId, reason });
      U.toast(res.duplicate ? "This journal was already reversed." : `Compensating reversal ${res.reference} posted.`, "success");
      await loadJournals();
      await loadStatements();
    } catch (err) { U.toast(U.friendlyError(err), "error"); }
  }

  function openPostJournalDialog() {
    if (!accounts.length) { U.toast("Seed the chart of accounts first.", "warning"); return; }
    const lineHtml = () => `<div class="journal-line form-grid" style="grid-template-columns:2fr 1fr 1fr auto;gap:.5rem;margin-bottom:.5rem">
      <select class="jl-account" required>${accountOptions("", "", true)}</select>
      <input class="jl-debit" inputmode="numeric" placeholder="Debit UGX">
      <input class="jl-credit" inputmode="numeric" placeholder="Credit UGX">
      <button type="button" class="btn btn--sm btn--ghost jl-remove" aria-label="Remove line"><i data-lucide="trash-2" aria-hidden="true"></i></button>
    </div>`;
    const host = openModal({
      title: "Post double-entry journal", wide: true,
      body: `<p class="muted">Every journal must have at least two lines with equal total debits and credits in whole UGX. Posted journals are immutable; corrections use audited reversals.</p>
        <div class="form-grid">
          <div class="form-group"><label for="pj-date">Posting date *</label><input id="pj-date" type="date" required value="${U.todayISO()}"></div>
          <div class="form-group"><label for="pj-type">Entry type</label><select id="pj-type">
            <option value="journal">Journal</option><option value="adjustment">Adjustment</option></select></div>
        </div>
        <div class="form-group"><label for="pj-desc">Description *</label><input id="pj-desc" required maxlength="500"></div>
        <div id="pj-lines">${lineHtml()}${lineHtml()}</div>
        <div class="filter-actions"><button type="button" class="btn btn--sm btn--ghost" id="pj-add">Add line</button></div>
        <p id="pj-balance" class="muted" style="margin-top:.75rem"></p>`,
      footer: `<button type="submit" class="btn btn--primary">Post journal</button>`,
      onSubmit: async e => {
        e.preventDefault();
        const lines = U.qsa(".journal-line", e.target).map(row => ({
          accountId: row.querySelector(".jl-account").value,
          debitUnits: row.querySelector(".jl-debit").value.trim() || "0",
          creditUnits: row.querySelector(".jl-credit").value.trim() || "0"
        }));
        try {
          const res = await API.postJournalEntry({
            postingDate: U.qs("#pj-date").value, description: U.qs("#pj-desc").value.trim(),
            type: U.qs("#pj-type").value, lines, idempotencyKey: idempotencyKey()
          });
          closeModal();
          U.toast(res.duplicate ? `Duplicate request ignored (${res.reference}).` : `Journal ${res.reference} posted.`, "success");
          await loadJournals();
          await loadStatements();
        } catch (err) { U.toast(U.friendlyError(err), "error"); }
      },
      onReady: host => {
        const update = () => {
          let debit = 0, credit = 0;
          U.qsa(".journal-line", host).forEach(row => {
            debit += Number(row.querySelector(".jl-debit").value.replace(/,/g, "")) || 0;
            credit += Number(row.querySelector(".jl-credit").value.replace(/,/g, "")) || 0;
          });
          U.qs("#pj-balance", host).textContent = `Debits ${U.formatMoney(debit)} · Credits ${U.formatMoney(credit)} · ${debit === credit && debit > 0 ? "Balanced" : "Not balanced"}`;
        };
        host.addEventListener("input", update);
        host.querySelector("#pj-add").addEventListener("click", () => {
          U.qs("#pj-lines", host).insertAdjacentHTML("beforeend", lineHtml());
          U.refreshIcons(host);
          update();
        });
        host.addEventListener("click", e => {
          if (e.target.closest(".jl-remove")) {
            const rows = U.qsa(".journal-line", host);
            if (rows.length > 2) { e.target.closest(".journal-line").remove(); update(); }
          }
        });
        update();
        U.refreshIcons(host);
      }
    });
    return host;
  }

  /* ----------------------------- General ledger ----------------------------- */
  async function loadLedger() {
    const accountId = U.qs("#lg-account").value;
    const host = U.qs("#ledger-result");
    if (!accountId) { host.innerHTML = ""; return; }
    U.setLoading(host, true, "Loading ledger…");
    try {
      const res = await API.getGeneralLedger({
        accountId, from: U.qs("#lg-from").value, to: U.qs("#lg-to").value
      });
      U.setLoading(host, false);
      host.innerHTML = `<p class="muted">${U.escapeHtml(res.account.code)} · ${U.escapeHtml(res.account.name)} · normal balance ${U.escapeHtml(res.account.normalBalance)} ·
        opening ${money(res.openingBalanceUnits)} · closing <strong>${money(res.closingBalanceUnits)}</strong></p>
        ${res.rows.length ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>Date</th><th>Reference</th><th>Memo</th><th class="num">Debit</th><th class="num">Credit</th><th class="num">Running balance</th></tr></thead>
          <tbody>${res.rows.map(l => `<tr><td>${U.escapeHtml(l.postingDate)}</td><td><a href="transactions.html"><code>${U.escapeHtml(l.journalEntryId)}</code></a></td>
            <td>${U.escapeHtml(l.memo || "—")}</td><td class="num">${money(l.debitUnits)}</td><td class="num">${money(l.creditUnits)}</td>
            <td class="num"><strong>${money(l.balanceUnits)}</strong></td></tr>`).join("")}</tbody></table></div>` : U.emptyState("No posted lines", "This account has no postings in the selected period.", "book-open")}
        ${res.truncated ? `<div class="notice notice--info">Bounded posting limit reached.</div>` : ""}`;
    } catch (err) {
      U.setLoading(host, false);
      host.innerHTML = U.emptyState("Unable to load ledger", U.friendlyError(err), "alert-circle");
      U.toast(U.friendlyError(err), "error");
    }
  }

  /* -------------------------- Cash and bank accounts ------------------------ */
  function renderCashAccounts() {
    const list = [
      ...cashAccounts.map(a => ({ ...a, label: a.name, kind: "Cash" })),
      ...bankAccounts.map(a => ({ ...a, label: `${a.accountName} · ${a.institution} · ${a.accountNumber}`, kind: a.channelType === "mobile_money" ? "Mobile money" : "Bank" }))
    ];
    const host = U.qs("#cash-accounts-list");
    host.innerHTML = list.length ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>Type</th><th>Account</th><th>Branch</th><th class="num">Opening balance</th><th>Status</th></tr></thead>
      <tbody>${list.map(a => `<tr><td>${U.escapeHtml(a.kind)}</td><td><strong>${U.escapeHtml(a.label)}</strong></td><td>${U.escapeHtml(a.branchId || "—")}</td>
        <td class="num">${money(a.openingBalanceUnits)}</td><td>${badge(a.status)}</td></tr>`).join("")}</tbody></table></div>`
      : U.emptyState("No cash or bank accounts", "Register a cash till, bank account or mobile money wallet.", "wallet");
    U.qs("#cb-account").innerHTML = cashAccountOptions();
    U.qs("#rc-account").innerHTML = cashAccountOptions();
    U.refreshIcons(host);
  }

  function openCashAccountDialog(kind) {
    const isBank = kind === "bank";
    openModal({
      title: isBank ? "New bank / mobile money account" : "New cash account",
      body: `<div class="form-grid">
          <div class="form-group"><label for="ca-name">${isBank ? "Account name" : "Cash account name"} *</label><input id="ca-name" required maxlength="150"></div>
          ${isBank ? `<div class="form-group"><label for="ca-inst">Institution *</label><input id="ca-inst" required maxlength="150"></div>
            <div class="form-group"><label for="ca-number">Account number *</label><input id="ca-number" required maxlength="60"></div>
            <div class="form-group"><label for="ca-channel">Channel type</label><select id="ca-channel"><option value="bank">Bank</option><option value="mobile_money">Mobile money</option></select></div>` : ""}
          <div class="form-group"><label for="ca-branch">Branch (optional)</label><input id="ca-branch" maxlength="100"></div>
          <div class="form-group"><label for="ca-opening">Opening balance (UGX)</label><input id="ca-opening" inputmode="numeric" value="0"></div>
        </div>`,
      footer: `<button type="submit" class="btn btn--primary">Create account</button>`,
      onSubmit: async e => {
        e.preventDefault();
        const payload = {
          openingBalanceUnits: U.qs("#ca-opening").value.trim() || "0",
          branchId: U.qs("#ca-branch").value.trim()
        };
        if (isBank) {
          payload.accountName = U.qs("#ca-name").value.trim();
          payload.institution = U.qs("#ca-inst").value.trim();
          payload.accountNumber = U.qs("#ca-number").value.trim();
          payload.channelType = U.qs("#ca-channel").value;
        } else payload.name = U.qs("#ca-name").value.trim();
        try {
          if (isBank) await API.createBankAccount(payload); else await API.createCashAccount(payload);
          closeModal(); U.toast("Account created and audited.", "success");
          await reloadReferenceData();
        } catch (err) { U.toast(U.friendlyError(err), "error"); }
      }
    });
  }

  async function loadCashbook() {
    const accountId = U.qs("#cb-account").value;
    const host = U.qs("#cashbook-result");
    if (!accountId) { host.innerHTML = ""; return; }
    U.setLoading(host, true, "Loading cashbook…");
    try {
      const res = await API.getCashbook({
        accountId, from: U.qs("#cb-from").value, to: U.qs("#cb-to").value
      });
      U.setLoading(host, false);
      const b = res.books[0];
      host.innerHTML = `<p class="muted">Opening ${money(b.openingBalanceUnits)} · Inflows ${money(b.inflowUnits)} · Outflows ${money(b.outflowUnits)} ·
        Closing <strong>${money(b.closingBalanceUnits)}</strong></p>
        ${b.rows.length ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>Date</th><th>Reference</th><th>Description</th><th class="num">Inflow</th><th class="num">Outflow</th></tr></thead>
          <tbody>${b.rows.map(r => `<tr><td>${U.escapeHtml(r.date)}</td><td><code>${U.escapeHtml(r.reference)}</code></td><td>${U.escapeHtml(r.description || "—")}</td>
            <td class="num">${r.inflowUnits ? money(r.inflowUnits) : "—"}</td><td class="num">${r.outflowUnits ? money(r.outflowUnits) : "—"}</td></tr>`).join("")}</tbody></table></div>`
          : U.emptyState("No cashbook movements", "Post journals against this account to record inflows and outflows.", "arrow-left-right")}`;
    } catch (err) {
      U.setLoading(host, false);
      host.innerHTML = U.emptyState("Unable to load cashbook", U.friendlyError(err), "alert-circle");
      U.toast(U.friendlyError(err), "error");
    }
  }

  /* ------------------------------- Expenses --------------------------------- */
  function renderExpenses(items) {
    const host = U.qs("#expenses-list");
    if (!items.length) {
      host.innerHTML = U.emptyState("No expense vouchers", "Record an expense with an expense category and funding account.", "receipt");
      return;
    }
    host.innerHTML = `<div class="table-wrap"><table class="data-table"><thead><tr><th>Voucher</th><th>Date</th><th>Payee</th><th>Description</th><th>Category</th><th>Paid from</th><th class="num">Amount</th><th>Receipt</th></tr></thead>
      <tbody>${items.map(e => `<tr><td><code>${U.escapeHtml(e.reference)}</code></td><td>${U.escapeHtml(e.expenseDate)}</td>
        <td>${U.escapeHtml(e.payee)}</td><td>${U.escapeHtml(e.description)}</td><td>${U.escapeHtml(accountName(e.categoryAccountId))}</td>
        <td>${U.escapeHtml(accountName(e.paymentAccountId))}</td><td class="num"><strong>${money(e.amountUnits)}</strong></td>
        <td>${e.documentId && global.OcsonUploads ? `<button type="button" class="btn btn--sm btn--ghost" data-ex-receipt="${U.escapeHtml(e.documentId)}" data-permission="access_confidential_documents">View</button>` : "—"}</td>
      </tr>`).join("")}</tbody></table></div>`;
    P.applyGating(host);
    U.qsa("[data-ex-receipt]", host).forEach(b => b.addEventListener("click", () => global.OcsonUploads.openDocument(b.dataset.exReceipt)));
    U.refreshIcons(host);
  }

  async function loadExpenses() {
    const host = U.qs("#expenses-list");
    U.setLoading(host, true, "Loading expenses…");
    try {
      const res = await API.searchExpenses({
        from: U.qs("#ex-from").value, to: U.qs("#ex-to").value,
        categoryAccountId: U.qs("#ex-category").value,
        cursor: expenseCursorStack[expensePage] || "", pageSize: 15
      });
      U.setLoading(host, false);
      expenseHasMore = Boolean(res.hasMore);
      if (expenseHasMore && expenseCursorStack.length <= expensePage + 1) expenseCursorStack.push(res.nextCursor);
      renderExpenses(res.items || []);
    } catch (err) {
      U.setLoading(host, false);
      host.innerHTML = U.emptyState("Unable to load expenses", U.friendlyError(err), "alert-circle");
      U.toast(U.friendlyError(err), "error");
    }
  }

  function openExpenseDialog() {
    const expenseAccounts = accounts.filter(a => a.type === "expense" && a.status === "active");
    const assetAccounts = accounts.filter(a => a.type === "asset" && a.status === "active");
    if (!expenseAccounts.length || !assetAccounts.length) {
      U.toast("Configure active expense and asset (cash/bank) accounts first.", "warning");
      return;
    }
    openModal({
      title: "Record expense voucher",
      body: `<div class="form-grid">
          <div class="form-group"><label for="ex-date">Expense date *</label><input id="ex-date" type="date" required value="${U.todayISO()}"></div>
          <div class="form-group"><label for="ex-amount">Amount (UGX) *</label><input id="ex-amount" inputmode="numeric" required></div>
          <div class="form-group"><label for="ex-payee">Payee *</label><input id="ex-payee" required maxlength="200"></div>
          <div class="form-group"><label for="ex-method">Payment method</label><select id="ex-method">
            ${["cash", "bank_transfer", "mobile_money", "cheque", "other"].map(m => `<option value="${m}">${m.replace(/_/g, " ")}</option>`).join("")}</select></div>
          <div class="form-group"><label for="ex-cat">Expense category *</label><select id="ex-cat" required>${accountOptions("expense", "", true)}</select></div>
          <div class="form-group"><label for="ex-pay">Paid from (asset account) *</label><select id="ex-pay" required>${accountOptions("asset", "", true)}</select></div>
        </div>
        <div class="form-group"><label for="ex-desc">Description *</label><input id="ex-desc" required maxlength="500"></div>
        <div class="form-group"><label for="ex-notes">Notes</label><textarea id="ex-notes" rows="2" maxlength="1000"></textarea></div>
        <div class="form-group"><label for="ex-file">Receipt (optional, confidential)</label><input id="ex-file" type="file" accept="image/jpeg,image/png,image/webp,application/pdf"></div>`,
      footer: `<button type="submit" class="btn btn--primary">Post expense</button>`,
      onSubmit: async e => {
        e.preventDefault();
        try {
          const res = await API.recordExpense({
            expenseDate: U.qs("#ex-date").value,
            amountUnits: U.qs("#ex-amount").value.trim(),
            payee: U.qs("#ex-payee").value.trim(),
            paymentMethod: U.qs("#ex-method").value,
            categoryAccountId: U.qs("#ex-cat").value,
            paymentAccountId: U.qs("#ex-pay").value,
            description: U.qs("#ex-desc").value.trim(),
            notes: U.qs("#ex-notes").value.trim(),
            idempotencyKey: idempotencyKey()
          });
          if (res.duplicate) {
            U.toast(`Duplicate request ignored (${res.expense?.reference}).`, "warning");
            closeModal();
            return;
          }
          const file = U.qs("#ex-file").files[0];
          if (file && global.OcsonUploads) {
            try {
              const upload = await global.OcsonUploads.upload({
                folder: "expense-receipts", relatedId: res.expenseId, file, purpose: "expense receipt"
              });
              await API.attachExpenseReceipt({ expenseId: res.expenseId, documentId: upload.recordId });
            } catch (uploadErr) {
              U.toast(`Expense ${res.reference} posted, but receipt upload failed: ${U.friendlyError(uploadErr)}`, "warning");
            }
          }
          closeModal();
          U.toast(`Expense ${res.reference} posted with balanced journal ${res.journalEntryId}.`, "success");
          await loadExpenses();
          await loadJournals();
          await loadStatements();
        } catch (err) { U.toast(U.friendlyError(err), "error"); }
      }
    });
  }

  /* ------------------------------ Reconciliation ---------------------------- */
  async function loadReconciliations() {
    const host = U.qs("#recon-list");
    try {
      const res = await API.getBankReconciliations();
      host.innerHTML = res.items.length ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>Statement date</th><th>Account</th><th class="num">Book balance</th><th class="num">Statement balance</th><th class="num">Adjustments</th><th class="num">Difference</th><th>Status</th></tr></thead>
        <tbody>${res.items.map(r => `<tr><td>${U.escapeHtml(r.statementDate)}</td><td>${U.escapeHtml(r.accountName)}</td>
          <td class="num">${money(r.bookBalanceUnits)}</td><td class="num">${money(r.statementClosingBalanceUnits)}</td>
          <td class="num">${money(r.adjustmentsUnits)}</td><td class="num">${money(r.differenceUnits)}</td><td>${badge(r.status)}</td></tr>`).join("")}</tbody></table></div>`
        : U.emptyState("No reconciliations recorded", "Reconcile a cash or bank account against a statement.", "scale");
    } catch (err) {
      host.innerHTML = U.emptyState("Unable to load reconciliations", U.friendlyError(err), "alert-circle");
      U.toast(U.friendlyError(err), "error");
    }
  }

  /* -------------------------------- Periods -------------------------------- */
  function renderPeriods() {
    const host = U.qs("#periods-list");
    host.innerHTML = periods.length ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>Period</th><th>From</th><th>To</th><th>Status</th><th>Reason</th><th>Action</th></tr></thead>
      <tbody>${periods.map(p => `<tr><td><strong>${U.escapeHtml(p.name)}</strong></td><td>${U.escapeHtml(p.startDate)}</td><td>${U.escapeHtml(p.endDate)}</td>
        <td>${badge(p.status)}</td><td>${U.escapeHtml(p.closedReason || "—")}</td>
        <td>${p.status === "open" ? `<button type="button" class="btn btn--sm btn--ghost" data-p-close="${U.escapeHtml(p.periodId)}" data-permission="change_settings">Close</button>` : "—"}</td></tr>`).join("")}</tbody></table></div>`
      : U.emptyState("No accounting periods configured", "Postings are unrestricted until an accounting period is created.", "calendar");
    P.applyGating(host);
    U.qsa("[data-p-close]", host).forEach(b => b.addEventListener("click", () => closePeriod(b.dataset.pClose)));
    U.refreshIcons(host);
  }

  async function closePeriod(periodId) {
    const reason = await U.promptDialog({
      title: "Close accounting period", label: "Closure reason (required, audited)",
      placeholder: "Explain why this period is being closed", confirmLabel: "Close period", danger: true
    });
    if (!reason) return;
    try {
      await API.closeAccountingPeriod({ periodId, reason });
      U.toast("Accounting period closed and audited.", "success");
      await reloadReferenceData();
    } catch (err) { U.toast(U.friendlyError(err), "error"); }
  }

  function openPeriodDialog() {
    openModal({
      title: "New accounting period",
      body: `<div class="form-group"><label for="ap-name">Period name *</label><input id="ap-name" required maxlength="120" placeholder="FY 2026"></div>
        <div class="form-grid">
          <div class="form-group"><label for="ap-start">Start date *</label><input id="ap-start" type="date" required></div>
          <div class="form-group"><label for="ap-end">End date *</label><input id="ap-end" type="date" required></div>
        </div>`,
      footer: `<button type="submit" class="btn btn--primary">Create period</button>`,
      onSubmit: async e => {
        e.preventDefault();
        try {
          await API.createAccountingPeriod({
            name: U.qs("#ap-name").value.trim(), startDate: U.qs("#ap-start").value, endDate: U.qs("#ap-end").value
          });
          closeModal(); U.toast("Accounting period created.", "success");
          await reloadReferenceData();
        } catch (err) { U.toast(U.friendlyError(err), "error"); }
      }
    });
  }

  /* ------------------------------- Reference data --------------------------- */
  async function reloadReferenceData() {
    const [acc, cash, bank, per] = await Promise.all([
      API.listChartOfAccounts(), API.listCashAndBankAccounts(), API.listAccountingPeriods()
    ]).then(([a, cb, p]) => [a.items || [], cb.cashAccounts || [], cb.bankAccounts || [], p.items || []]);
    accounts = acc; cashAccounts = cash; bankAccounts = bank; periods = per;
    U.qs("#lg-account").innerHTML = accountOptions("", U.qs("#lg-account").value);
    U.qs("#ex-category").innerHTML = `<option value="">All categories</option>` + accountOptions("expense");
    renderAccounts(); renderCashAccounts(); renderPeriods();
  }

  function init() {
    const view = document.body.dataset.accountingView || "accounting";
    const initialTab = view === "accounting" ? (new URLSearchParams(location.search).get("tab") || "overview") : view;
    if (view !== "accounting") U.qs("#acc-tabs").hidden = true;
    switchTab(initialTab);

    U.qsa("[data-acc-tab]").forEach(b => b.addEventListener("click", () => {
      switchTab(b.dataset.accTab);
      if (b.dataset.accTab === "overview") loadStatements();
      if (b.dataset.accTab === "accounts") renderAccounts();
      if (b.dataset.accTab === "journals") loadJournals();
      if (b.dataset.accTab === "cashbook") renderCashAccounts();
      if (b.dataset.accTab === "expenses") loadExpenses();
      if (b.dataset.accTab === "reconciliation") loadReconciliations();
    }));
    U.qsa('[data-acc-action="post-journal"]').forEach(b => b.addEventListener("click", openPostJournalDialog));
    U.qsa('[data-acc-action="record-expense"]').forEach(b => b.addEventListener("click", openExpenseDialog));
    U.qs("#fs-form")?.addEventListener("submit", e => { e.preventDefault(); loadStatements(); });
    U.qs("#fs-to")?.addEventListener("change", loadTrialBalance);
    U.qs("#tb-generate")?.addEventListener("click", loadTrialBalance);
    U.qs("#fs-print")?.addEventListener("click", printStatements);
    U.qs("#acc-seed")?.addEventListener("click", async () => {
      if (!await U.confirmDialog({ title: "Seed default chart of accounts", message: "Adds the standard Ocson accounts if the chart is empty. No posted data is modified.", confirmLabel: "Seed chart" })) return;
      try {
        const res = await API.seedChartOfAccounts();
        U.toast(res.alreadyConfigured ? "Chart of accounts already configured." : `Seeded ${res.seeded} accounts.`, "success");
        await reloadReferenceData();
      } catch (err) { U.toast(U.friendlyError(err), "error"); }
    });
    U.qs("#acc-new-account")?.addEventListener("click", () => openAccountDialog());
    U.qs("#journal-filters")?.addEventListener("submit", e => { e.preventDefault(); journalPage = 0; journalCursorStack = [null]; loadJournals(); });
    U.qs("#jn-prev")?.addEventListener("click", () => { if (journalPage > 0) { journalPage--; loadJournals(); } });
    U.qs("#jn-next")?.addEventListener("click", () => { if (journalHasMore) { journalPage++; loadJournals(); } });
    U.qs("#ledger-form")?.addEventListener("submit", e => { e.preventDefault(); loadLedger(); });
    U.qs("#acc-new-cash")?.addEventListener("click", () => openCashAccountDialog("cash"));
    U.qs("#acc-new-bank")?.addEventListener("click", () => openCashAccountDialog("bank"));
    U.qs("#cashbook-form")?.addEventListener("submit", e => { e.preventDefault(); loadCashbook(); });
    U.qs("#expense-filters")?.addEventListener("submit", e => { e.preventDefault(); expensePage = 0; expenseCursorStack = [null]; loadExpenses(); });
    U.qs("#recon-form")?.addEventListener("submit", async e => {
      e.preventDefault();
      try {
        const res = await API.recordBankReconciliation({
          bankAccountId: U.qs("#rc-account").value,
          statementDate: U.qs("#rc-date").value,
          statementClosingBalanceUnits: U.qs("#rc-balance").value.trim(),
          adjustmentsUnits: U.qs("#rc-adj").value.trim() || "0",
          notes: U.qs("#rc-notes").value.trim()
        });
        U.toast(res.differenceUnits === 0 ? "Account reconciled with zero variance."
          : `Variance of ${U.formatMoney(res.differenceUnits)} UGX recorded for review.`, res.differenceUnits === 0 ? "success" : "warning");
        await loadReconciliations();
      } catch (err) { U.toast(U.friendlyError(err), "error"); }
    });
    U.qs("#acc-new-period")?.addEventListener("click", openPeriodDialog);

    reloadReferenceData()
      .catch(err => U.toast(U.friendlyError(err), "error"))
      .finally(() => {
        P.applyGating(document.body);
        const tasks = [loadStatements(), loadJournals(), loadExpenses(), loadReconciliations()];
        if (initialTab === "cashbook") tasks.push(loadCashbook());
        if (initialTab === "ledger") tasks.push(loadLedger());
        return Promise.all(tasks);
      });
    U.refreshIcons();
  }

  global.OcsonAccounting = { init, loadStatements, loadJournals, loadExpenses, loadReconciliations, reloadReferenceData };
})(window);
