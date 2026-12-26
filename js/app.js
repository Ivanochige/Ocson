/**
 * Ocson — application shell (navigation, theme, connection status, PWA).
 * Loaded on authenticated pages after core modules.
 */
(function (global) {
  "use strict";

  const U = global.OcsonUtils;
  const P = global.OcsonPermissions;
  let deferredInstallPrompt = null;

  function currentPage() {
    return (location.pathname.split("/").pop() || "dashboard.html").toLowerCase();
  }

  function renderShell(session) {
    const host = U.qs("#app-shell");
    if (!host) return;
    const page = currentPage();
    const user = session && session.user ? session.user : {};
    const displayName = [user.firstName, user.lastName].filter(Boolean).join(" ") || user.email || "User";
    const initials = displayName.split(/\s+/).map(s => s[0]).join("").slice(0, 2).toUpperCase();
    const navItems = P.NAV_ITEMS.filter(item => P.has(item.permission));
    const active = navItems.find(i => i.href === page);

    host.innerHTML = `
      <a class="skip-link" href="#main-content">Skip to main content</a>
      <div class="drawer-backdrop" data-action="close-drawer" hidden></div>
      <aside class="sidebar" id="sidebar" aria-label="Main navigation">
        <div class="sidebar__brand">
          <button type="button" class="icon-btn sidebar__collapse" data-action="toggle-sidebar" aria-label="Collapse navigation" aria-expanded="true">
            <i data-lucide="panel-left-close" aria-hidden="true"></i>
          </button>
          <div class="brand-lockup">
            <img class="brand-lockup__logo" data-brand-logo alt="Ocson" hidden>
            <span class="brand-lockup__text" data-brand-text>OCSON</span>
            <span class="brand-lockup__name" data-brand-name>OCSON</span>
          </div>
        </div>
        <nav class="sidebar__nav">
          ${navItems.map(item => `
            <a class="nav-link ${item.href === page ? "nav-link--active" : ""}" href="${item.href}" ${item.href === page ? 'aria-current="page"' : ""}>
              <i data-lucide="${item.icon}" aria-hidden="true"></i>
              <span>${U.escapeHtml(item.label)}</span>
            </a>`).join("")}
        </nav>
        <div class="sidebar__footer">
          <span class="badge badge--subtle">${U.escapeHtml(P.labelForRole(session.role))}</span>
          <small class="muted">UGX · Africa/Kampala</small>
        </div>
      </aside>
      <div class="app-main">
        <header class="topbar">
          <div class="topbar__left">
            <button type="button" class="icon-btn" data-action="open-drawer" aria-label="Open navigation">
              <i data-lucide="menu" aria-hidden="true"></i>
            </button>
            <nav class="breadcrumb" aria-label="Breadcrumb">
              <span data-brand-name>OCSON</span>
              ${active ? `<i data-lucide="chevron-right" aria-hidden="true"></i><strong>${U.escapeHtml(active.label)}</strong>` : ""}
            </nav>
          </div>
          <div class="topbar__right">
            <span class="connection-status" id="connection-status" role="status">
              <span class="connection-status__dot"></span><span class="connection-status__label">Online</span>
            </span>
            <button type="button" class="icon-btn" data-action="toggle-theme" aria-label="Toggle light or dark theme" title="Toggle theme">
              <i data-lucide="moon" aria-hidden="true"></i>
            </button>
            <button type="button" class="icon-btn notification-btn" data-action="toggle-notifications" aria-label="Notifications" aria-expanded="false">
              <i data-lucide="bell" aria-hidden="true"></i>
              <span class="notification-badge" data-unread-count hidden>0</span>
            </button>
            <div class="user-menu">
              <button type="button" class="user-menu__trigger" data-action="toggle-user-menu" aria-expanded="false" aria-haspopup="menu">
                ${user.profilePhotoUrl
                  ? `<img src="${U.escapeHtml(user.profilePhotoUrl)}" alt="" class="avatar avatar-img">`
                  : `<span class="avatar" aria-hidden="true">${U.escapeHtml(initials)}</span>`}
                <span class="user-menu__name">${U.escapeHtml(displayName)}</span>
                <i data-lucide="chevron-down" aria-hidden="true"></i>
              </button>
              <div class="user-menu__dropdown" role="menu" hidden>
                <div class="user-menu__header">
                  <strong>${U.escapeHtml(displayName)}</strong>
                  <small class="muted">${U.escapeHtml(user.email || "")}</small>
                  <small>${U.escapeHtml(P.labelForRole(session.role))}</small>
                </div>
                <button type="button" role="menuitem" data-action="install-app" data-install hidden><i data-lucide="download" aria-hidden="true"></i> Install Ocson</button>
                <button type="button" role="menuitem" data-action="logout"><i data-lucide="log-out" aria-hidden="true"></i> Sign out</button>
              </div>
            </div>
          </div>
        </header>
        <div class="notification-panel" id="notification-panel" hidden>
          <div class="notification-panel__header">
            <strong>Notifications</strong>
            <button type="button" class="icon-btn" data-action="toggle-notifications" aria-label="Close notifications"><i data-lucide="x" aria-hidden="true"></i></button>
          </div>
          <div class="notification-panel__body"></div>
        </div>
      </div>
      <nav class="mobile-bottom-nav" aria-label="Quick navigation">
        <a href="dashboard.html" class="${page === "dashboard.html" ? "active" : ""}"><i data-lucide="layout-dashboard" aria-hidden="true"></i><span>Home</span></a>
        <a href="customers.html" class="${page === "customers.html" ? "active" : ""}"><i data-lucide="users" aria-hidden="true"></i><span>Customers</span></a>
        <a href="savings.html" class="${page === "savings.html" ? "active" : ""}"><i data-lucide="piggy-bank" aria-hidden="true"></i><span>Savings</span></a>
        <a href="loans.html" class="${page === "loans.html" ? "active" : ""}"><i data-lucide="banknote" aria-hidden="true"></i><span>Loans</span></a>
      </nav>`;

    let collapsed = false;
    try { collapsed = localStorage.getItem("ocson.sidebarCollapsed") === "1"; } catch (_) {}
    if (collapsed) {
      U.qs("#sidebar")?.classList.add("sidebar--collapsed");
      document.documentElement.classList.add("sidebar-is-collapsed");
      const btn = U.qs('[data-action="toggle-sidebar"]');
      if (btn) btn.setAttribute("aria-expanded", "false");
    }
    bindShellEvents();
    U.refreshIcons();
    P.applyGating();
  }

  function toggleDrawer(open) {
    const sidebar = U.qs("#sidebar");
    const backdrop = U.qs(".drawer-backdrop");
    if (!sidebar) return;
    sidebar.classList.toggle("sidebar--open", open);
    if (backdrop) backdrop.hidden = !open;
  }

  function togglePanel(force) {
    const panel = U.qs("#notification-panel");
    if (!panel) return;
    const willOpen = force != null ? force : panel.hidden;
    panel.hidden = !willOpen;
    if (willOpen) global.OcsonNotifications.renderList(panel.querySelector(".notification-panel__body"));
    U.qsa('[data-action="toggle-notifications"]').forEach(b => b.setAttribute("aria-expanded", String(willOpen)));
  }

  function toggleUserMenu(force) {
    const dropdown = U.qs(".user-menu__dropdown");
    if (!dropdown) return;
    const willOpen = force != null ? force : dropdown.hidden;
    dropdown.hidden = !willOpen;
    U.qsa('[data-action="toggle-user-menu"]').forEach(b => b.setAttribute("aria-expanded", String(willOpen)));
  }

  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem("ocson.theme", theme); } catch (_) {}
    U.qsa('[data-action="toggle-theme"] i').forEach(icon => {
      icon.setAttribute("data-lucide", theme === "dark" ? "sun" : "moon");
    });
    global.OcsonBranding.apply();
    U.refreshIcons();
  }

  function bindShellEvents() {
    document.addEventListener("click", e => {
      const actionEl = e.target.closest("[data-action]");
      if (!actionEl) {
        if (!e.target.closest(".user-menu")) toggleUserMenu(false);
        if (!e.target.closest(".notification-panel") && !e.target.closest('[data-action="toggle-notifications"]')) togglePanel(false);
        return;
      }
      const action = actionEl.dataset.action;
      if (action === "toggle-sidebar") {
        const sidebar = U.qs("#sidebar");
        const collapsed = sidebar.classList.toggle("sidebar--collapsed");
        document.documentElement.classList.toggle("sidebar-is-collapsed", collapsed);
        try { localStorage.setItem("ocson.sidebarCollapsed", collapsed ? "1" : "0"); } catch (_) {}
        actionEl.setAttribute("aria-expanded", String(!collapsed));
      } else if (action === "open-drawer") toggleDrawer(true);
      else if (action === "close-drawer") toggleDrawer(false);
      else if (action === "toggle-theme") {
        applyTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");
      } else if (action === "toggle-notifications") togglePanel();
      else if (action === "toggle-user-menu") toggleUserMenu();
      else if (action === "logout") global.OcsonAuth.signOut();
      else if (action === "install-app" && deferredInstallPrompt) {
        deferredInstallPrompt.prompt();
        deferredInstallPrompt = null;
      }
    });

    document.addEventListener("keydown", e => {
      if (e.key === "Escape") { toggleDrawer(false); togglePanel(false); toggleUserMenu(false); }
    });
  }

  function initConnectionStatus() {
    const el = U.qs("#connection-status");
    if (!el) return;
    const update = () => {
      const online = navigator.onLine !== false;
      el.classList.toggle("connection-status--offline", !online);
      el.querySelector(".connection-status__label").textContent = online ? "Online" : "Offline";
    };
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    update();
  }

  function initPWA() {
    window.addEventListener("beforeinstallprompt", e => {
      e.preventDefault();
      deferredInstallPrompt = e;
      const btn = U.qs("[data-install]");
      if (btn) btn.hidden = false;
    });
    window.addEventListener("appinstalled", () => {
      deferredInstallPrompt = null;
      const btn = U.qs("[data-install]");
      if (btn) btn.hidden = true;
      U.toast("Ocson installed successfully.", "success");
    });
    if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
      navigator.serviceWorker.register("./service-worker.js").catch(err => {
        console.warn("Ocson service worker registration skipped:", err.message);
      });
    }
  }

  function initTheme() {
    let saved = null;
    try { saved = localStorage.getItem("ocson.theme"); } catch (_) {}
    const prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    applyTheme(saved || (prefersDark ? "dark" : "light"));
  }

  function boot(pageInit) {
    initTheme();
    initConnectionStatus();
    initPWA();
    global.OcsonBranding.watch();
    global.OcsonAuth.guard(async session => {
      if (!session) return;
      renderShell(session);
      global.OcsonNotifications.init();
      if (typeof pageInit === "function") {
        try { await pageInit(session); }
        catch (err) { U.toast(U.friendlyError(err), "error"); }
      }
    });
  }

  global.OcsonApp = { boot, applyTheme, renderShell };
})(window);
