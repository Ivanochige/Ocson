/**
 * Ocson — Dashboard.
 * All figures come from actual posted Firestore records returned by the
 * authorised Cloud Function `getDashboardData`. Never renders fabricated data.
 */
(function (global) {
  "use strict";

  const U = global.OcsonUtils;
  const charts = {};

  const KPI_DEFS = [
    { key: "totalCustomers", label: "Total customers", icon: "users" },
    { key: "activeCustomers", label: "Active customers", icon: "user-check" },
    { key: "totalSavings", label: "Total savings balances", icon: "piggy-bank", money: true },
    { key: "savingsDepositsToday", label: "Savings deposits today", icon: "arrow-down-left", money: true },
    { key: "savingsWithdrawalsToday", label: "Savings withdrawals today", icon: "arrow-up-right", money: true },
    { key: "totalLoansIssued", label: "Total loans issued", icon: "banknote" },
    { key: "activeLoans", label: "Active loans", icon: "file-check-2" },
    { key: "outstandingPortfolio", label: "Outstanding loan portfolio", icon: "landmark", money: true },
    { key: "totalRepayments", label: "Total repayments received", icon: "rotate-ccw", money: true },
    { key: "loansInArrears", label: "Loans in arrears", icon: "alert-triangle" },
    { key: "par", label: "Portfolio at Risk (PAR 30)", icon: "activity", percent: true },
    { key: "totalCash", label: "Total cash available", icon: "wallet", money: true },
    { key: "totalBank", label: "Total bank balances", icon: "building-2", money: true },
    { key: "totalIncome", label: "Total income", icon: "trending-up", money: true },
    { key: "totalExpenses", label: "Total expenses", icon: "trending-down", money: true },
    { key: "netProfit", label: "Net profit / (loss)", icon: "scale", money: true }
  ];

  function valueText(def, value) {
    const n = Number(value || 0);
    if (def.percent) return `${n.toFixed(2)}%`;
    if (def.money) return U.formatCompactMoney(n);
    return new Intl.NumberFormat("en-UG").format(n);
  }

  function renderKpis(kpis) {
    const host = U.qs("#dashboard-kpis");
    if (!host) return;
    host.innerHTML = KPI_DEFS.map(def => `
      <article class="kpi-card">
        <div class="kpi-card__top">
          <span class="kpi-card__label">${U.escapeHtml(def.label)}</span>
          <span class="kpi-card__icon"><i data-lucide="${def.icon}" aria-hidden="true"></i></span>
        </div>
        <strong class="kpi-card__value">${U.escapeHtml(valueText(def, kpis[def.key]))}</strong>
      </article>`).join("");
    U.refreshIcons(host);
  }

  function destroyCharts() {
    Object.values(charts).forEach(c => { try { c.destroy(); } catch (_) {} });
    Object.keys(charts).forEach(k => delete charts[k]);
  }

  function canvasChart(id, config) {
    const canvas = document.getElementById(id);
    if (!canvas || !global.Chart) return;
    const isDark = document.documentElement.dataset.theme === "dark";
    const textColor = isDark ? "#cbd5e1" : "#475569";
    const gridColor = isDark ? "rgba(148,163,184,0.14)" : "rgba(15,61,62,0.08)";
    charts[id] = new global.Chart(canvas, {
      ...config,
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { labels: { color: textColor, usePointStyle: true } } },
        scales: (config.type === "doughnut" || config.type === "pie") ? {} : {
          x: { ticks: { color: textColor }, grid: { color: gridColor } },
          y: { ticks: { color: textColor }, grid: { color: gridColor }, beginAtZero: true }
        },
        ...(config.options || {})
      }
    });
  }

  function renderCharts(data) {
    destroyCharts();
    const s = data.series || {};
    const palette = ["#0f3d3e", "#1f7a5c", "#d4a24c", "#3b82f6", "#e11d48", "#8b5cf6"];

    if (s.savings && s.savings.length) {
      canvasChart("chart-savings", {
        type: "bar",
        data: {
          labels: s.savings.map(x => x.label),
          datasets: [
            { label: "Deposits", data: s.savings.map(x => x.deposits), backgroundColor: "#1f7a5c" },
            { label: "Withdrawals", data: s.savings.map(x => x.withdrawals), backgroundColor: "#d4a24c" }
          ]
        }
      });
    }

    if (s.lending && s.lending.length) {
      canvasChart("chart-lending", {
        type: "line",
        data: {
          labels: s.lending.map(x => x.label),
          datasets: [
            { label: "Disbursements", data: s.lending.map(x => x.disbursed), borderColor: "#0f3d3e", tension: 0.3 },
            { label: "Repayments", data: s.lending.map(x => x.repaid), borderColor: "#1f7a5c", tension: 0.3 }
          ]
        }
      });
    }

    if (s.portfolioByProduct && Object.keys(s.portfolioByProduct).length) {
      canvasChart("chart-portfolio", {
        type: "doughnut",
        data: {
          labels: Object.keys(s.portfolioByProduct),
          datasets: [{ data: Object.values(s.portfolioByProduct), backgroundColor: palette }]
        }
      });
    }

    if (s.incomeExpenses && s.incomeExpenses.length) {
      canvasChart("chart-income", {
        type: "bar",
        data: {
          labels: s.incomeExpenses.map(x => x.label),
          datasets: [
            { label: "Income", data: s.incomeExpenses.map(x => x.income), backgroundColor: "#1f7a5c" },
            { label: "Expenses", data: s.incomeExpenses.map(x => x.expenses), backgroundColor: "#e11d48" }
          ]
        }
      });
    }
  }

  function renderEmpty(msg) {
    U.qsa("[data-chart-host]").forEach(el => {
      el.innerHTML = U.emptyState("No live financial records", msg, "chart-no-axes-combined");
    });
  }

  function renderRecent(items) {
    const host = U.qs("#dashboard-recent");
    if (!host) return;
    if (!items || !items.length) {
      host.innerHTML = U.emptyState("No posted transactions", "Posted savings, loan and accounting transactions will appear here.", "receipt-text");
      return;
    }
    host.innerHTML = `<div class="table-wrap"><table class="data-table">
      <thead><tr><th>Reference</th><th>Type</th><th>Description</th><th class="num">Amount</th><th>Date</th><th>Status</th></tr></thead>
      <tbody>${items.map(t => `<tr>
        <td><code>${U.escapeHtml(t.reference || t.id)}</code></td>
        <td>${U.escapeHtml(t.type || "—")}</td>
        <td>${U.escapeHtml(t.description || "—")}</td>
        <td class="num">${U.escapeHtml(U.formatMoney(t.amount))}</td>
        <td>${U.escapeHtml(U.formatDate(t.date))}</td>
        <td><span class="badge badge--success">${U.escapeHtml(t.status || "posted")}</span></td>
      </tr>`).join("")}</tbody></table></div>`;
  }

  function getFilters() {
    return {
      from: U.qs("#filter-from")?.value || "",
      to: U.qs("#filter-to")?.value || "",
      branchId: U.qs("#filter-branch")?.value || "",
      productId: U.qs("#filter-product")?.value || "",
      transactionType: U.qs("#filter-type")?.value || "",
      accountStatus: U.qs("#filter-status")?.value || ""
    };
  }

  async function load() {
    const status = U.qs("#dashboard-status");
    U.setLoading("#dashboard-body", true, "Loading live financial records…");
    try {
      const data = await global.OcsonAPI.getDashboardData(getFilters());
      U.setLoading("#dashboard-body", false);
      const kpis = data.kpis || {};
      const hasLive = Boolean(data.hasLiveRecords);
      const notice = U.qs("#dashboard-live-notice");
      if (notice) {
        notice.hidden = hasLive;
        notice.textContent = "No live operational records yet. Figures remain empty until transactions are posted through Ocson.";
      }
      renderKpis(kpis);
      if (status) status.textContent = `Updated ${U.formatDateTime(data.generatedAt || new Date())} · Live Firestore records`;
      if (hasLive) {
        U.qsa("[data-chart-host]").forEach(el => { el.innerHTML = `<canvas id="${el.dataset.chartHost}"></canvas>`; });
        renderCharts(data);
      } else {
        renderEmpty("Post customers, savings and loans to build dashboard analytics.");
      }
      renderRecent(data.recentTransactions || []);
    } catch (err) {
      U.setLoading("#dashboard-body", false);
      renderKpis({});
      renderEmpty("Unable to load dashboard data: " + U.friendlyError(err));
      renderRecent([]);
      if (status) status.textContent = "Data unavailable";
      U.toast(U.friendlyError(err), "error");
    }
  }

  function init() {
    const today = U.todayISO();
    const from = U.qs("#filter-from");
    const to = U.qs("#filter-to");
    const monthStart = today.slice(0, 8) + "01";
    if (from && !from.value) from.value = monthStart;
    if (to && !to.value) to.value = today;

    U.qs("#dashboard-filters")?.addEventListener("submit", e => { e.preventDefault(); load(); });
    U.qs("#dashboard-reset")?.addEventListener("click", () => {
      U.qsa("#dashboard-filters input, #dashboard-filters select").forEach(el => {
        if (el.type === "date") el.value = "";
        else el.value = "";
      });
      load();
    });
    load();
  }

  global.OcsonDashboard = { init, load };
})(window);
