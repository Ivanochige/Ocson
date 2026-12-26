/**
 * Ocson — posted loan repayment register with receipts and audited reversals.
 */
(function (global) {
  "use strict";

  const U = global.OcsonUtils;
  const P = global.OcsonPermissions;
  const API = global.OcsonAPI;
  let items = [];

  function badge(type) {
    const cls = type === "reversal" ? "badge--warning" : "badge--success";
    return `<span class="badge ${cls}">${U.escapeHtml(type)}</span>`;
  }

  function render(data) {
    items = data.items || [];
    U.qs("#repayment-count").textContent = `${items.length} posting${items.length === 1 ? "" : "s"}${data.truncated ? " (latest 100)" : ""}`;
    const host = U.qs("#repayments-list");
    if (!items.length) {
      host.innerHTML = U.emptyState("No posted repayments", "Record repayments on a disbursed loan to see them here.", "arrow-down-left");
      return;
    }
    host.innerHTML = `<div class="table-wrap"><table class="data-table">
      <thead><tr><th>Date</th><th>Reference</th><th>Loan / customer</th><th>Type</th><th class="num">Amount</th><th class="num">Principal</th><th class="num">Interest</th><th class="num">Fees / penalties</th><th>Method</th><th>Actions</th></tr></thead>
      <tbody>${items.map(r => `<tr>
        <td>${U.escapeHtml(r.postedDate)}</td>
        <td><code>${U.escapeHtml(r.reference)}</code></td>
        <td><a href="loans.html?loanId=${encodeURIComponent(r.loanId)}"><code>${U.escapeHtml(r.loanId)}</code></a><br>
          <small class="muted">${U.escapeHtml(r.loanCustomerName || r.customerId)}</small></td>
        <td>${badge(r.type)}</td>
        <td class="num"><strong>${U.escapeHtml(U.formatMoney(r.amountUnits))}</strong></td>
        <td class="num">${U.escapeHtml(U.formatMoney(r.allocations.principal))}</td>
        <td class="num">${U.escapeHtml(U.formatMoney(r.allocations.interest))}</td>
        <td class="num">${U.escapeHtml(U.formatMoney(r.allocations.fees + r.allocations.penalties))}</td>
        <td>${U.escapeHtml(r.paymentMethod || "—")}</td>
        <td><button type="button" class="btn btn--sm btn--ghost" data-receipt="${U.escapeHtml(r.repaymentId)}">Receipt</button>
          ${P.has("reverse_transactions") && r.type === "payment" ? `<button type="button" class="btn btn--sm btn--ghost" data-reverse="${U.escapeHtml(r.repaymentId)}" data-ref="${U.escapeHtml(r.reference)}">Reverse</button>` : ""}</td>
      </tr>`).join("")}</tbody></table></div>`;
    U.qsa("[data-receipt]", host).forEach(b => b.addEventListener("click", () => openReceipt(b.dataset.receipt)));
    U.qsa("[data-reverse]", host).forEach(b => b.addEventListener("click", () => reverse(b.dataset.reverse, b.dataset.ref)));
    U.refreshIcons(host);
    P.applyGating(host);
  }

  async function load() {
    const host = U.qs("#repayments-list");
    U.setLoading(host, true, "Loading posted repayments…");
    try {
      const data = await API.searchLoanRepayments({
        loanId: U.qs("#rp-loan").value.trim(),
        type: U.qs("#rp-type").value
      });
      U.setLoading(host, false);
      render(data);
    } catch (err) {
      U.setLoading(host, false);
      host.innerHTML = U.emptyState("Unable to load repayments", U.friendlyError(err), "alert-circle");
      U.toast(U.friendlyError(err), "error");
    }
  }

  function printHtml(html) {
    const sheet = U.qs("#repayment-print");
    sheet.innerHTML = html;
    sheet.hidden = false;
    const restore = () => { sheet.hidden = true; window.removeEventListener("afterprint", restore); };
    window.addEventListener("afterprint", restore);
    setTimeout(restore, 5000);
    window.print();
  }

  async function openReceipt(repaymentId) {
    try {
      const r = await API.getLoanRepaymentReceipt(repaymentId);
      const p = r.repayment;
      const brand = r.branding || global.OcsonBranding.get();
      printHtml(`<div class="statement-header">
        <div class="brand-lockup">${brand.logoUrl
          ? `<img src="${U.escapeHtml(brand.logoUrl)}" alt="Organisation logo" class="brand-lockup__logo">`
          : `<span class="brand-lockup__text">${U.escapeHtml(brand.displayName || "OCSON")}</span>`}</div>
        <h2>Loan repayment receipt</h2>
        <p>${U.escapeHtml(r.loan?.loanId || p.loanId)} · ${U.escapeHtml(r.customer?.fullName || p.customerId)}</p>
        <p class="muted">Generated ${U.escapeHtml(U.formatDateTime(r.generatedAt))} · Currency: ${U.escapeHtml(brand.currency || "UGX")}</p>
      </div>
      <dl class="detail-list">
        <div class="detail-row"><dt>Reference</dt><dd><code>${U.escapeHtml(p.reference)}</code></dd></div>
        <div class="detail-row"><dt>Date</dt><dd>${U.escapeHtml(U.formatDate(p.postedAt))}</dd></div>
        <div class="detail-row"><dt>Type</dt><dd>${U.escapeHtml(p.type)}</dd></div>
        <div class="detail-row"><dt>Amount</dt><dd><strong>${U.escapeHtml(U.formatMoney(p.amountUnits))}</strong></dd></div>
        <div class="detail-row"><dt>Principal / interest / fees</dt><dd>${U.escapeHtml(U.formatMoney(p.allocations.principal))} / ${U.escapeHtml(U.formatMoney(p.allocations.interest))} / ${U.escapeHtml(U.formatMoney(p.allocations.fees + p.allocations.penalties))}</dd></div>
        <div class="detail-row"><dt>Isolated overpayment</dt><dd>${U.escapeHtml(U.formatMoney(p.overpaymentUnits))}</dd></div>
        <div class="detail-row"><dt>Payment method</dt><dd>${U.escapeHtml(p.paymentMethod || "—")}</dd></div>
        <div class="detail-row"><dt>Reversal of</dt><dd>${U.escapeHtml(p.reversalOf || "—")}</dd></div>
        <div class="detail-row"><dt>Notes</dt><dd>${U.escapeHtml(p.notes || "—")}</dd></div>
        <div class="detail-row"><dt>Posted by</dt><dd>${U.escapeHtml(p.createdBy)}</dd></div>
      </dl>`);
    } catch (err) { U.toast(U.friendlyError(err), "error"); }
  }

  async function reverse(repaymentId, reference) {
    const reason = await U.promptDialog({
      title: `Reverse ${reference}`, label: "Reason (required, recorded in audit log)",
      placeholder: "Explain why this posted repayment is being reversed", confirmLabel: "Post reversal", danger: true
    });
    if (!reason) return;
    try {
      const res = await API.reverseLoanRepayment({ repaymentId, reason });
      U.toast(`Reversal ${res.reversal.reference} posted; original entry preserved.`, "success");
      await load();
    } catch (err) { U.toast(U.friendlyError(err), "error"); }
  }

  function init() {
    U.qs("#repayment-filters")?.addEventListener("submit", e => { e.preventDefault(); load(); });
    U.qs("#rp-clear")?.addEventListener("click", () => { U.qs("#repayment-filters").reset(); load(); });
    U.qs("#export-repayments")?.addEventListener("click", () => {
      if (!items.length) { U.toast("No postings to export.", "warning"); return; }
      U.exportCSV(`Ocson-repayments-${U.todayISO()}.csv`,
        ["Date", "Reference", "Loan", "Customer", "Type", "Amount (UGX)", "Principal", "Interest", "Fees", "Penalties", "Overpayment", "Method", "Notes"],
        items.map(r => [r.postedDate, r.reference, r.loanId, r.loanCustomerName || r.customerId, r.type, r.amountUnits,
          r.allocations.principal, r.allocations.interest, r.allocations.fees, r.allocations.penalties, r.overpaymentUnits, r.paymentMethod, r.notes]));
      U.toast("Repayment register exported as CSV.", "success");
    });
    load();
    U.refreshIcons();
  }

  global.OcsonRepayments = { init, load };
})(window);
