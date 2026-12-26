/**
 * Ocson — shared utilities.
 * Currency: UGX (whole shillings, integer minor-unit representation).
 * Time zone: Africa/Kampala. Date format: DD/MM/YYYY.
 */
(function (global) {
  "use strict";

  const TZ = "Africa/Kampala";
  const AMOUNT_SCALE = 1; // UGX has no sub-unit in circulation; amounts are integer shillings.

  function toAmountUnits(value) {
    const num = Number(String(value == null ? "" : value).replace(/,/g, "").trim());
    if (!Number.isFinite(num)) throw new Error("Enter a valid numeric amount.");
    // Controlled rounding to whole UGX to avoid fractional-shilling drift.
    return Math.round(num * AMOUNT_SCALE) / AMOUNT_SCALE;
  }

  function formatMoney(amount, options = {}) {
    const value = Number(amount || 0);
    const formatted = new Intl.NumberFormat("en-UG", {
      minimumFractionDigits: options.decimals || 0,
      maximumFractionDigits: options.decimals || 0
    }).format(Math.round(value * 100) / 100);
    return options.symbol === false ? formatted : `UGX ${formatted}`;
  }

  function formatCompactMoney(amount) {
    const value = Number(amount || 0);
    const abs = Math.abs(value);
    if (abs >= 1_000_000_000) return `UGX ${(value / 1_000_000_000).toFixed(1)}B`;
    if (abs >= 1_000_000) return `UGX ${(value / 1_000_000).toFixed(1)}M`;
    if (abs >= 1_000) return `UGX ${(value / 1_000).toFixed(1)}K`;
    return formatMoney(value);
  }

  function toDate(value) {
    if (!value) return null;
    if (value.toDate && typeof value.toDate === "function") return value.toDate();
    if (value instanceof Date) return value;
    if (typeof value === "string" || typeof value === "number") return new Date(value);
    return null;
  }

  function formatDate(value) {
    const d = toDate(value);
    if (!d || isNaN(d.getTime())) return "—";
    return new Intl.DateTimeFormat("en-GB", {
      day: "2-digit", month: "2-digit", year: "numeric", timeZone: TZ
    }).format(d);
  }

  function formatDateTime(value) {
    const d = toDate(value);
    if (!d || isNaN(d.getTime())) return "—";
    return new Intl.DateTimeFormat("en-GB", {
      day: "2-digit", month: "2-digit", year: "numeric",
      hour: "2-digit", minute: "2-digit", timeZone: TZ
    }).format(d);
  }

  function todayISO() {
    return new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date());
  }

  function startOfDayKampala(date = new Date()) {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit"
    }).formatToParts(date);
    const p = Object.fromEntries(parts.map(x => [x.type, x.value]));
    return new Date(`${p.year}-${p.month}-${p.day}T00:00:00+03:00`);
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function qs(selector, root = document) { return root.querySelector(selector); }
  function qsa(selector, root = document) { return Array.from(root.querySelectorAll(selector)); }

  function toast(message, type = "info", duration = 4500) {
    let host = qs("#toast-host");
    if (!host) {
      host = document.createElement("div");
      host.id = "toast-host";
      host.className = "toast-host";
      host.setAttribute("aria-live", "polite");
      document.body.appendChild(host);
    }
    const el = document.createElement("div");
    el.className = `toast toast--${type}`;
    el.setAttribute("role", type === "error" ? "alert" : "status");
    el.textContent = message;
    host.appendChild(el);
    setTimeout(() => { el.classList.add("toast--leaving"); setTimeout(() => el.remove(), 250); }, duration);
    return el;
  }

  function setLoading(selector, loading, label = "Loading…") {
    const el = typeof selector === "string" ? qs(selector) : selector;
    if (!el) return;
    if (loading) {
      el.dataset.previousHtml = el.dataset.previousHtml ?? el.innerHTML;
      el.innerHTML = `<div class="loading-state"><span class="spinner" aria-hidden="true"></span><span>${escapeHtml(label)}</span></div>`;
    } else if (el.dataset.previousHtml != null) {
      el.innerHTML = el.dataset.previousHtml;
      delete el.dataset.previousHtml;
    }
  }

  function emptyState(title, description, icon = "inbox") {
    return `<div class="empty-state">
      <i data-lucide="${escapeHtml(icon)}" aria-hidden="true"></i>
      <h3>${escapeHtml(title)}</h3>
      <p>${escapeHtml(description)}</p>
    </div>`;
  }

  function confirmDialog({ title = "Confirm action", message, confirmLabel = "Confirm", danger = false } = {}) {
    return new Promise(resolve => {
      let host = qs("#modal-host");
      if (!host) {
        host = document.createElement("div");
        host.id = "modal-host";
        document.body.appendChild(host);
      }
      host.innerHTML = `<div class="modal-backdrop" data-role="backdrop">
        <div class="modal" role="dialog" aria-modal="true" aria-labelledby="confirm-title">
          <div class="modal__header"><h2 id="confirm-title">${escapeHtml(title)}</h2></div>
          <div class="modal__body"><p>${escapeHtml(message)}</p></div>
          <div class="modal__footer">
            <button type="button" class="btn btn--ghost" data-role="cancel">Cancel</button>
            <button type="button" class="btn ${danger ? "btn--danger" : "btn--primary"}" data-role="ok">${escapeHtml(confirmLabel)}</button>
          </div>
        </div>
      </div>`;
      const close = value => { host.innerHTML = ""; resolve(value); };
      host.querySelector('[data-role="cancel"]').addEventListener("click", () => close(false));
      host.querySelector('[data-role="ok"]').addEventListener("click", () => close(true));
      host.querySelector('[data-role="backdrop"]').addEventListener("click", e => {
        if (e.target.dataset.role === "backdrop") close(false);
      });
      host.querySelector('[data-role="ok"]').focus();
    });
  }

  function promptDialog({ title = "Enter a reason", label = "Reason", placeholder = "", confirmLabel = "Confirm", danger = false } = {}) {
    return new Promise(resolve => {
      let host = qs("#modal-host");
      if (!host) {
        host = document.createElement("div");
        host.id = "modal-host";
        document.body.appendChild(host);
      }
      host.innerHTML = `<div class="modal-backdrop" data-role="backdrop">
        <div class="modal" role="dialog" aria-modal="true" aria-labelledby="prompt-title">
          <div class="modal__header"><h2 id="prompt-title">${escapeHtml(title)}</h2></div>
          <form data-role="form">
            <div class="modal__body">
              <div class="form-group">
                <label for="prompt-input">${escapeHtml(label)}</label>
                <textarea id="prompt-input" rows="3" required placeholder="${escapeHtml(placeholder)}"></textarea>
              </div>
            </div>
            <div class="modal__footer">
              <button type="button" class="btn btn--ghost" data-role="cancel">Cancel</button>
              <button type="submit" class="btn ${danger ? "btn--danger" : "btn--primary"}">${escapeHtml(confirmLabel)}</button>
            </div>
          </form>
        </div>
      </div>`;
      const input = host.querySelector("#prompt-input");
      const close = value => { host.innerHTML = ""; resolve(value); };
      host.querySelector('[data-role="cancel"]').addEventListener("click", () => close(null));
      host.querySelector('[data-role="form"]').addEventListener("submit", e => {
        e.preventDefault();
        const value = input.value.trim();
        close(value || null);
      });
      host.querySelector('[data-role="backdrop"]').addEventListener("click", e => {
        if (e.target.dataset.role === "backdrop") close(null);
      });
      input.focus();
    });
  }

  function refreshIcons(root = document) {
    if (global.lucide && typeof global.lucide.createIcons === "function") {
      global.lucide.createIcons({ attrs: { "aria-hidden": "true" }, nameAttr: "data-lucide", root });
    }
  }

  function exportCSV(filename, headers, rows) {
    const cell = v => `"${String(v == null ? "" : v).replace(/"/g, '""')}"`;
    const lines = [headers.map(cell).join(","), ...rows.map(r => r.map(cell).join(","))];
    const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function getParam(name) { return new URLSearchParams(location.search).get(name); }

  function debounce(fn, delay = 250) {
    let timer;
    return (...args) => { clearTimeout(timer); timer = setTimeout(() => fn(...args), delay); };
  }

  function friendlyError(err) {
    const code = (err && err.code) || "";
    const msg = (err && err.message) || "An unexpected error occurred.";
    if (code === "auth/invalid-credential" || code === "auth/wrong-password" || code === "auth/user-not-found") {
      return "Invalid email or password.";
    }
    if (code === "auth/too-many-requests") return "Too many attempts. Please wait and try again.";
    if (code === "auth/user-disabled") return "This account has been deactivated. Contact an administrator.";
    if (code === "functions/permission-denied" || code === "permission-denied") {
      return "You do not have permission to perform this action.";
    }
    if (code === "functions/unauthenticated" || code === "unauthenticated") {
      return "Your session has expired. Please sign in again.";
    }
    if (code === "functions/unavailable") return "The server is temporarily unavailable. Please try again.";
    return msg.replace(/^FirebaseError:\s*/, "").replace(/^Functions:\s*/, "");
  }

  global.OcsonUtils = {
    TZ, AMOUNT_SCALE, toAmountUnits, formatMoney, formatCompactMoney,
    formatDate, formatDateTime, todayISO, startOfDayKampala, escapeHtml,
    qs, qsa, toast, setLoading, emptyState, confirmDialog, promptDialog, refreshIcons,
    exportCSV, getParam, debounce, friendlyError
  };
})(window);
