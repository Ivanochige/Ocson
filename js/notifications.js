/**
 * Ocson — internal notification centre.
 * Notifications are read/marked-read exclusively through Cloud Functions.
 */
(function (global) {
  "use strict";

  let items = [];

  function renderBadge(list) {
    const unread = list.filter(n => !n.readAt).length;
    global.OcsonUtils.qsa("[data-unread-count]").forEach(el => {
      el.textContent = String(unread);
      el.hidden = unread === 0;
    });
  }

  function renderList(container) {
    if (!container) return;
    const U = global.OcsonUtils;
    if (!items.length) {
      container.innerHTML = U.emptyState("No notifications", "Internal alerts will appear here when there is activity requiring your attention.", "bell-off");
    } else {
      container.innerHTML = items.map(n => `
        <div class="notification-item ${n.readAt ? "" : "notification-item--unread"}" data-id="${U.escapeHtml(n.id)}">
          <div class="notification-item__icon"><i data-lucide="${U.escapeHtml(n.icon || "bell")}" aria-hidden="true"></i></div>
          <div class="notification-item__body">
            <strong>${U.escapeHtml(n.title || "Notification")}</strong>
            <p>${U.escapeHtml(n.message || "")}</p>
            <span class="muted">${U.escapeHtml(U.formatDateTime(n.createdAt))}</span>
          </div>
          ${n.readAt ? "" : `<button type="button" class="btn btn--sm btn--ghost" data-mark-read="${U.escapeHtml(n.id)}">Mark read</button>`}
        </div>`).join("");
      U.qsa("[data-mark-read]", container).forEach(btn => {
        btn.addEventListener("click", async () => {
          try {
            await global.OcsonAPI.markNotificationRead(btn.dataset.markRead);
            await load();
            if (container.dataset.pageList === "true") renderList(container);
          } catch (err) { U.toast(U.friendlyError(err), "error"); }
        });
      });
    }
    U.refreshIcons(container);
  }

  async function load() {
    try {
      const result = await global.OcsonAPI.getNotifications({ limit: 50 });
      items = Array.isArray(result.items) ? result.items : [];
      renderBadge(items);
      return items;
    } catch (err) {
      // Never break the whole app if notifications are unavailable.
      console.warn("Notifications unavailable:", err.message);
      return [];
    }
  }

  function bindPanel() {
    const panel = global.OcsonUtils.qs("#notification-panel");
    if (panel) renderList(panel);
  }

  async function init() {
    await load();
    bindPanel();
  }

  global.OcsonNotifications = { init, load, renderList, get: () => items };
})(window);
