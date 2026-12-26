/**
 * Ocson — Reports UI: portfolio, savings, arrears ageing, groups, cashflow,
 * journals, server-generated CSV/PDF exports and the transactional email queue.
 * All figures are derived server-side from posted UGX records only.
 */
(function (global) {
  "use strict";

  const U = global.OcsonUtils;
  const P = global.OcsonPermissions;
  const API = global.OcsonAPI;
  const METHODS = {
    portfolio: "getPortfolioReport",
    savings: "getSavingsReport",
    arrears: "getArrearsReport",
    groups: "getGroupReport",
    cashflow: "getCashflowReport",
    journal: "getJournalReport"
  };
  const EXPORT_TYPES = {
    portfolio: "portfolio", savings: "savings", arrears: "arrears",
    groups: "groups", cashflow: "cashflow", journal: "journal"
  };
  let activeTab = "portfolio";
  let currentReport = null;
  let currentChart = null;

  function badge(status) {
    const cls = {
      reconciled: "badge--success", posted: "badge--success", active: "badge--success",
      variance: "badge--warning", pending_provider: "badge--warning", queued: "badge--warning",
      failed: "badge--warning", sent: "badge--success"
    }[status] || "badge--subtle";
    return `<span class="badge ${cls}">${U.escapeHtml(status || "")}</span>`;
  }
  function money(n) { return U.escapeHtml(U.formatMoney(n)); }
  function labelFor(key) {
    return String(key || "")
      .replace(/Units$/i, " (UGX)")
      .replace(/Bps$/i, " (%)")
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .replace(/_/g, " ")
      .replace(/^./, c => c.toUpperCase());
  }
  function formatSummaryValue(key, value) {
    if (value === null || value === undefined) return "—";
    if (/Bps$/i.test(key)) return `${(Number(value) / 100).toFixed(1)}%`;
    if (/Units$/i.test(key) || /Balance|Arrears|Movement|Deposits|Withdrawals|Disbursed|Scheduled|Outstanding|Collected|Inflow|Outflow|Net/i.test(key)) {
      return money(value);
    }
    return U.escapeHtml(new Intl.NumberFormat("en-UG").format(Number(value) || 0));
  }

  function filterPayload() {
    return {
      from: U.qs("#rp-from").value,
      to: U.qs("#rp-to").value,
      asOfDate: U.qs("#rp-asof").value,
      branchId: U.qs("#rp-branch").value.trim(),
      productId: U.qs("#rp-product").value.trim(),
      accountId: U.qs("#rp-account").value.trim()
    };
  }

  function switchTab(tab) {
    activeTab = tab;
    U.qsa("[data-rp-tab]").forEach(b => {
      const on = b.dataset.rpTab === tab;
      b.classList.toggle("tab--active", on);
      b.setAttribute("aria-selected", String(on));
    });
    U.qs("#rp-panel-reports").hidden = tab === "exports" || tab === "email";
    U.qs("#rp-panel-exports").hidden = tab !== "exports";
    U.qs("#rp-panel-email").hidden = tab !== "email";
    const visible = {
      from: !["arrears", "groups"].includes(tab),
      to: !["arrears", "groups"].includes(tab),
      asof: tab === "arrears",
      branch: ["portfolio"].includes(tab),
      product: ["portfolio", "savings"].includes(tab),
      account: ["cashflow"].includes(tab)
    };
    U.qs("#rp-from").closest(".filter-field").hidden = !visible.from;
    U.qs("#rp-to").closest(".filter-field").hidden = !visible.to;
    U.qs("#rp-asof-field").hidden = !visible.asof;
    U.qs("#rp-branch-field").hidden = !visible.branch;
    U.qs("#rp-product-field").hidden = !visible.product;
    U.qs("#rp-account-field").hidden = !visible.account;
    U.refreshIcons();
  }

  function renderSummary(summary) {
    const keys = Object.keys(summary || {}).filter(k => k !== "buckets");
    if (!keys.length) { U.qs("#rp-summary").innerHTML = ""; return; }
    U.qs("#rp-summary").innerHTML = keys.map(k => {
      const val = k === "buckets" ? "" : formatSummaryValue(k, summary[k]);
      return `<div class="card card--pad"><p class="muted" style="margin:0">${labelFor(k)}</p><h2 style="margin:.35rem 0 0">${val}</h2></div>`;
    }).join("");
  }

  function renderBuckets(buckets) {
    if (!buckets || !buckets.length) return "";
    return `<div class="card card--pad"><h3>Arrears ageing buckets</h3><div class="table-wrap"><table class="data-table">
      <thead><tr><th>Bucket (days overdue)</th><th class="num">Accounts</th><th class="num">Arrears</th></tr></thead>
      <tbody>${buckets.map(b => `<tr><td>${U.escapeHtml(b.bucket)}</td><td class="num">${b.count}</td><td class="num">${money(b.arrearsUnits)}</td></tr>`).join("")}</tbody>
      </table></div></div>`;
  }

  function tableHtml(columns, rows) {
    if (!rows || !rows.length) return U.emptyState("No records in this period", "Post transactions or widen the date range to derive report figures.", "bar-chart-3");
    return `<div class="table-wrap"><table class="data-table"><thead><tr>${columns.map(c => `<th>${U.escapeHtml(labelFor(c))}</th>`).join("")}</tr></thead>
      <tbody>${rows.map(r => `<tr>${columns.map(c => `<td>${U.escapeHtml(r[c] == null ? "—" : r[c])}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  }

  function renderChart(report) {
    const host = U.qs("#rp-chart");
    if (currentChart) { currentChart.destroy(); currentChart = null; }
    if (!global.Chart) { host.innerHTML = ""; return; }
    let labels = [], values = [], title = "";
    if (activeTab === "arrears" && report.summary && report.summary.buckets) {
      title = "Arrears by ageing bucket (UGX)";
      labels = report.summary.buckets.map(b => b.bucket);
      values = report.summary.buckets.map(b => b.arrearsUnits);
    } else if (activeTab === "cashflow") {
      title = "Cash inflows vs outflows (UGX)";
      labels = ["Inflows", "Outflows"];
      values = [report.summary.inflowUnits, report.summary.outflowUnits];
    } else if (activeTab === "savings") {
      title = "Savings movements (UGX)";
      labels = ["Deposits", "Withdrawals", "Interest"];
      values = [report.summary.totalDepositsUnits, report.summary.totalWithdrawalsUnits, report.summary.totalInterestUnits];
    }
    if (!labels.length) { host.innerHTML = ""; return; }
    host.innerHTML = `<div class="card card--pad"><h3>${U.escapeHtml(title)}</h3><canvas id="rp-chart-canvas" height="110" aria-label="${U.escapeHtml(title)}"></canvas></div>`;
    currentChart = new global.Chart(U.qs("#rp-chart-canvas"), {
      type: "bar",
      data: { labels, datasets: [{ label: "UGX", data: values, backgroundColor: "#1f7a5c", borderRadius: 4 }] },
      options: { responsive: true, maintainAspectRatio: true, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true } } }
    });
  }

  function renderReport(report) {
    currentReport = report;
    U.qs("#rp-notices").innerHTML = report.truncated
      ? `<div class="notice notice--info">Bounded server read limit reached. This report covers a capped set of posted records; reconcile against the ledger before financial close.</div>` : "";
    renderSummary(report.summary);
    renderChart(report);
    U.qs("#rp-result").innerHTML = (activeTab === "arrears" ? renderBuckets(report.summary?.buckets) : "") +
      tableHtml(report.columns, report.rows);
    U.refreshIcons();
  }

  async function loadReport() {
    const host = U.qs("#rp-result");
    U.setLoading(host, true, "Deriving report from posted records…");
    try {
      const method = METHODS[activeTab];
      if (!method) return;
      const report = await API[method](filterPayload());
      U.setLoading(host, false);
      renderReport(report);
    } catch (err) {
      U.setLoading(host, false);
      currentReport = null;
      U.qs("#rp-summary").innerHTML = "";
      U.qs("#rp-chart").innerHTML = "";
      host.innerHTML = U.emptyState("Unable to generate report", U.friendlyError(err), "alert-circle");
      U.toast(U.friendlyError(err), "error");
    }
  }

  function printReport() {
    if (!currentReport) { U.toast("Generate a report first.", "warning"); return; }
    const r = currentReport;
    const sheet = U.qs("#rp-print-sheet");
    sheet.innerHTML = `<div class="brand-lockup"><span class="brand-lockup__text">${U.escapeHtml(global.OcsonBranding.get().displayName || "OCSON")}</span></div>
      <h2>${U.escapeHtml(labelFor(activeTab))} report</h2>
      <p class="muted">UGX · Africa/Kampala · Generated ${U.escapeHtml(U.formatDateTime(r.generatedAt))}${r.truncated ? " · Bounded read limit reached" : ""}</p>
      <p>${Object.entries(r.summary || {}).filter(([k]) => k !== "buckets").map(([k, v]) => `${U.escapeHtml(labelFor(k))}: <strong>${formatSummaryValue(k, v)}</strong>`).join(" · ")}</p>
      ${tableHtml(r.columns, r.rows)}`;
    sheet.hidden = false;
    const restore = () => { sheet.hidden = true; window.removeEventListener("afterprint", restore); };
    window.addEventListener("afterprint", restore);
    setTimeout(restore, 5000);
    window.print();
  }

  function downloadBlob(content, fileName, contentType) {
    const blob = new Blob([content], { type: contentType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = fileName;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function runExport(formatOverride = null, typeOverride = null) {
    const reportType = typeOverride || (activeTab === "exports" ? U.qs("#ex-type").value : EXPORT_TYPES[activeTab]);
    const format = formatOverride || (activeTab === "exports" ? U.qs("#ex-format").value : "csv");
    const filters = activeTab === "exports" ? {
      from: U.qs("#ex-from").value, to: U.qs("#ex-to").value, asOfDate: U.qs("#ex-asof").value
    } : filterPayload();
    try {
      const res = await API.exportReport({ reportType, format, filters });
      if (format === "csv") {
        downloadBlob("\uFEFF" + res.content, res.fileName, res.contentType);
      } else {
        await downloadPdf(res.pdfData, res.fileName);
      }
      U.qs("#ex-result").innerHTML = `<div class="notice notice--info">Generated <strong>${U.escapeHtml(res.fileName)}</strong> · ${res.pdfData ? res.pdfData.rowCount : "see downloaded file"} rows${res.truncated ? " · bounded read limit reached" : ""} · ${U.escapeHtml(U.formatDateTime(res.generatedAt))}</div>`;
      U.toast(`Export ${res.fileName} ready.`, "success");
    } catch (err) { U.toast(U.friendlyError(err), "error"); }
  }

  async function downloadPdf(data, fileName) {
    if (!global.jspdf || !global.jspdf.jsPDF) {
      throw new Error("jsPDF is unavailable; use CSV or Print instead.");
    }
    const { jsPDF } = global.jspdf;
    const doc = new jsPDF({ orientation: "landscape", unit: "pt", format: "a4" });
    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();
    let y = 40;
    doc.setFontSize(14);
    doc.text(data.title || "Ocson report", 36, y);
    y += 18;
    doc.setFontSize(8);
    doc.text(`UGX · Africa/Kampala · ${data.rowCount} rows${data.truncated ? " (bounded)" : ""}`, 36, y);
    y += 20;
    const cols = data.headers.length;
    const colWidth = (pageWidth - 72) / Math.max(1, cols);
    const drawHeader = () => {
      doc.setFillColor(15, 61, 62);
      doc.rect(36, y, pageWidth - 72, 20, "F");
      doc.setTextColor(255, 255, 255);
      doc.setFontSize(8);
      data.headers.forEach((h, i) => doc.text(String(h).slice(0, 22), 40 + i * colWidth, y + 13));
      doc.setTextColor(0, 0, 0);
      y += 22;
    };
    drawHeader();
    doc.setFontSize(7);
    for (const row of data.rows) {
      if (y > pageHeight - 44) { doc.addPage(); y = 36; drawHeader(); doc.setFontSize(7); }
      row.forEach((cell, i) => doc.text(String(cell).slice(0, 34), 40 + i * colWidth, y + 10));
      y += 15;
    }
    doc.save(fileName.replace(/\.json$/i, ".pdf"));
  }

  /* ------------------------------ Email queue ------------------------------- */
  async function loadEmailQueue() {
    const badgeHost = U.qs("#em-provider");
    const host = U.qs("#em-queue");
    U.setLoading(host, true, "Loading email queue…");
    try {
      const [status, queue] = await Promise.all([API.getEmailProviderStatus(), API.getEmailQueue()]);
      U.setLoading(host, false);
      badgeHost.innerHTML = status.configured
        ? badge("sent") + ` <span class="muted">${U.escapeHtml(status.provider)} · ${U.escapeHtml(status.fromAddress)}</span>`
        : badge("pending_provider") + ` <span class="muted">Provider credentials not configured; delivery is disabled.</span>`;
      const items = queue.items || [];
      host.innerHTML = items.length ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>Customer</th><th>Recipient</th><th>Subject</th><th>Category</th><th>Status</th><th>Queued</th></tr></thead>
        <tbody>${items.map(i => `<tr><td><code>${U.escapeHtml(i.customerId)}</code></td><td>${U.escapeHtml(i.to)}</td><td>${U.escapeHtml(i.subject)}</td>
          <td>${U.escapeHtml(i.category)}</td><td>${badge(i.status)}</td><td>${U.escapeHtml(U.formatDateTime(i.queuedAt))}</td></tr>`).join("")}</tbody></table></div>`
        : U.emptyState("No queued emails", "Queue a customer message to record it in the audited email queue.", "mail");
      P.applyGating(host);
      U.refreshIcons(host);
    } catch (err) {
      U.setLoading(host, false);
      host.innerHTML = U.emptyState("Unable to load email queue", U.friendlyError(err), "alert-circle");
      U.toast(U.friendlyError(err), "error");
    }
  }

  function init() {
    const tab = new URLSearchParams(location.search).get("tab");
    switchTab(tab && (METHODS[tab] || ["exports", "email"].includes(tab)) ? tab : "portfolio");
    U.qsa("[data-rp-tab]").forEach(b => b.addEventListener("click", () => {
      switchTab(b.dataset.rpTab);
      if (METHODS[activeTab]) loadReport();
      if (activeTab === "email") loadEmailQueue();
    }));
    U.qs("#rp-filters").addEventListener("submit", e => { e.preventDefault(); loadReport(); });
    U.qs("#rp-print").addEventListener("click", printReport);
    U.qs("#rp-export-csv").addEventListener("click", () => runExport("csv"));
    U.qs("#rp-export-pdf").addEventListener("click", () => runExport("pdf-data"));
    U.qs("#ex-run").addEventListener("click", () => runExport());
    U.qs("#em-form").addEventListener("submit", async e => {
      e.preventDefault();
      try {
        const res = await API.queueCustomerEmail({
          customerId: U.qs("#em-customer").value.trim(),
          category: U.qs("#em-category").value,
          subject: U.qs("#em-subject").value.trim(),
          body: U.qs("#em-body").value.trim()
        });
        e.target.reset();
        U.toast(res.providerConfigured ? "Email queued for delivery." : "Email recorded as pending_provider (no provider configured).", "success");
        await loadEmailQueue();
      } catch (err) { U.toast(U.friendlyError(err), "error"); }
    });
    U.qs("#em-send").addEventListener("click", async () => {
      if (!await U.confirmDialog({ title: "Deliver queued emails", message: "Attempt to deliver queued messages through the configured provider. Only 2xx provider responses are marked as sent.", confirmLabel: "Deliver queued" })) return;
      try {
        const res = await API.sendQueuedEmails({ limit: 25 });
        U.toast(`Attempted ${res.attempted}: ${res.sent} sent, ${res.failed} failed.`, res.failed ? "warning" : "success");
        await loadEmailQueue();
      } catch (err) { U.toast(U.friendlyError(err), "error"); }
    });
    P.applyGating(document.body);
    if (METHODS[activeTab]) loadReport();
    if (activeTab === "email") loadEmailQueue();
  }

  global.OcsonReports = { init, loadReport, loadEmailQueue, runExport };
})(window);
