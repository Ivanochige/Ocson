/**
 * Ocson — System Settings & User/Role Administration UI.
 * Dynamic branding (including official logo upload), general settings, branches,
 * numbering overview, audit trail, staff role assignment and custom roles.
 * All privileged mutations are enforced server-side; this module only gates UI.
 */
(function (global) {
  "use strict";

  const U = global.OcsonUtils;
  const P = global.OcsonPermissions;
  const API = global.OcsonAPI;
  const RESERVED = ["manage_users", "change_settings"];
  let settings = { profile: {}, general: {}, roles: [], permissions: [], branches: [], numberingSeries: [] };
  let activeTab = "";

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
    U.refreshIcons(host);
    return host;
  }

  function badge(text, kind = "subtle") {
    return `<span class="badge badge--${kind}">${U.escapeHtml(text || "")}</span>`;
  }
  function statusBadge(status) {
    return badge(status, status === "active" || status === "sent" ? "success" :
      status === "warning" || status === "inactive" ? "warning" : "subtle");
  }
  function switchTab(tab) {
    activeTab = tab;
    U.qsa("[data-st-tab]").forEach(b => {
      const on = b.dataset.stTab === tab;
      b.classList.toggle("tab--active", on);
      b.setAttribute("aria-selected", String(on));
    });
    U.qsa(".st-panel").forEach(p => { p.hidden = p.id !== `st-panel-${tab}`; });
    U.refreshIcons();
  }

  async function loadSettings() {
    settings = await API.getSystemSettings();
    const p = settings.profile || {}, g = settings.general || {};
    U.qs("#br-display") && (U.qs("#br-display").value = p.displayName || "OCSON");
    U.qs("#br-tagline") && (U.qs("#br-tagline").value = p.tagline || "");
    U.qs("#br-primary") && (U.qs("#br-primary").value = p.primaryColor || "#0f3d3e");
    U.qs("#br-secondary") && (U.qs("#br-secondary").value = p.secondaryColor || "#1f7a5c");
    U.qs("#br-accent") && (U.qs("#br-accent").value = p.accentColor || "#d4a24c");
    const preview = U.qs("#br-logo-preview");
    if (preview) {
      const logo = p.logoPath || p.logoUrl ? (p.resolvedLogo || "")
        : (global.OcsonBranding.get().resolvedLogo || "");
      preview.innerHTML = logo
        ? `<img src="${U.escapeHtml(logo)}" alt="Current organisation logo" class="upload-preview__img">`
        : `<p class="muted">No official logo uploaded — OCSON text identity in use.</p>`;
    }
    const fixed = U.qs("#st-fixed");
    if (fixed) {
      fixed.innerHTML = [
        ["Application name", g.applicationName || "Ocson"],
        ["Currency", g.currency || "UGX (whole shillings)"],
        ["Time zone", g.timezone || "Africa/Kampala"],
        ["Date format", g.dateFormat || "DD/MM/YYYY"]
      ].map(([k, v]) => `<div class="detail-row"><dt>${U.escapeHtml(k)}</dt><dd>${U.escapeHtml(v)}</dd></div>`).join("");
      U.qs("#gn-branch").value = g.defaultBranchId || "";
      U.qs("#gn-theme").value = g.defaultTheme || "light";
      U.qs("#gn-timeout").value = g.sessionTimeoutMinutes || 60;
      U.qs("#gn-support-email").value = g.supportEmail || "";
    }
    renderBranches();
    renderNumbering();
    renderRoles();
    P.applyGating(document.body);
  }

  /* ------------------------------- Branding --------------------------------- */
  async function uploadLogos() {
    const light = U.qs("#br-logo-file")?.files[0];
    const dark = U.qs("#br-dark-file")?.files[0];
    if (!light && !dark) { U.toast("Select a light or dark logo file first.", "warning"); return; }
    if (!global.OcsonUploads) { U.toast("Uploads module is unavailable.", "error"); return; }
    try {
      const uploaded = [];
      for (const [file, purpose] of [[light, "logo"], [dark, "darkLogo"]]) {
        if (!file) continue;
        const res = await global.OcsonUploads.upload({
          folder: "organisation-branding", relatedId: "public", purpose, file
        });
        uploaded.push(`${purpose}: ${res.storagePath}`);
      }
      await global.OcsonBranding.refresh();
      await loadSettings();
      U.qs("#br-logo-file").value = "";
      U.qs("#br-dark-file").value = "";
      U.toast(`Uploaded ${uploaded.length} logo file(s) dynamically.`, "success");
    } catch (err) { U.toast(U.friendlyError(err), "error"); }
  }

  /* ------------------------------- Branches --------------------------------- */
  function renderBranches() {
    const host = U.qs("#st-branches");
    if (!host) return;
    const items = settings.branches || [];
    host.innerHTML = items.length ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>Code</th><th>Name</th><th>District</th><th>Phone</th><th>Status</th><th>Action</th></tr></thead>
      <tbody>${items.map(b => `<tr><td><code>${U.escapeHtml(b.branchId)}</code></td><td><strong>${U.escapeHtml(b.name || "")}</strong></td>
        <td>${U.escapeHtml(b.district || "—")}</td><td>${U.escapeHtml(b.phone || "—")}</td><td>${statusBadge(b.status)}</td>
        <td><button type="button" class="btn btn--sm btn--ghost" data-st-branch-edit="${U.escapeHtml(b.branchId)}" data-permission="manage_branches">Edit</button></td></tr>`).join("")}</tbody></table></div>`
      : U.emptyState("No branches configured", "Add a branch to categorise customers, loans and savings.", "building-2");
    P.applyGating(host);
    U.qsa("[data-st-branch-edit]", host).forEach(btn => btn.addEventListener("click", () =>
      openBranchDialog(items.find(b => b.branchId === btn.dataset.stBranchEdit))));
    U.refreshIcons(host);
  }

  function openBranchDialog(existing = null) {
    openModal({
      title: existing ? `Edit branch ${existing.branchId}` : "New branch",
      body: `<div class="form-grid">
          ${existing ? "" : `<div class="form-group"><label for="sb-code">Branch code *</label><input id="sb-code" required maxlength="40" placeholder="KLA"></div>`}
          <div class="form-group"><label for="sb-name">Branch name *</label><input id="sb-name" required maxlength="120" value="${U.escapeHtml(existing?.name || "")}"></div>
          <div class="form-group"><label for="sb-district">District</label><input id="sb-district" maxlength="100" value="${U.escapeHtml(existing?.district || "")}"></div>
          <div class="form-group"><label for="sb-phone">Phone</label><input id="sb-phone" maxlength="30" value="${U.escapeHtml(existing?.phone || "")}"></div>
          ${existing ? `<div class="form-group"><label for="sb-status">Status</label><select id="sb-status">
            ${["active", "inactive"].map(s => `<option value="${s}" ${existing.status === s ? "selected" : ""}>${s}</option>`).join("")}</select></div>` : ""}
        </div>`,
      footer: `<button type="submit" class="btn btn--primary">${existing ? "Save branch" : "Create branch"}</button>`,
      onSubmit: async e => {
        e.preventDefault();
        try {
          const payload = {
            name: U.qs("#sb-name").value.trim(), district: U.qs("#sb-district").value.trim(),
            phone: U.qs("#sb-phone").value.trim()
          };
          if (existing) {
            await API.updateBranch({ code: existing.branchId, ...payload, status: U.qs("#sb-status").value });
          } else {
            await API.createBranch({ code: U.qs("#sb-code").value.trim(), ...payload });
          }
          closeModal(); U.toast("Branch saved and audited.", "success");
          await loadSettings();
        } catch (err) { U.toast(U.friendlyError(err), "error"); }
      }
    });
  }

  function renderNumbering() {
    const host = U.qs("#st-numbering");
    if (!host) return;
    const items = settings.numberingSeries || [];
    host.innerHTML = items.length ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>Series</th><th>Prefix</th><th>Year</th><th class="num">Last issued</th><th>Updated</th></tr></thead>
      <tbody>${items.map(s => `<tr><td><code>${U.escapeHtml(s.seriesId)}</code></td><td>${U.escapeHtml(s.prefix || "—")}</td>
        <td>${U.escapeHtml(s.year || "—")}</td><td class="num">${U.escapeHtml(s.lastNumber ?? "—")}</td>
        <td>${U.escapeHtml(U.formatDateTime(s.updatedAt))}</td></tr>`).join("")}</tbody></table></div>`
      : U.emptyState("No references issued yet", "Sequential numbering begins with the first posted record.", "hash");
    U.refreshIcons(host);
  }

  /* -------------------------------- Audit ---------------------------------- */
  async function loadAudit() {
    const host = U.qs("#st-audit");
    U.setLoading(host, true, "Loading audit trail…");
    try {
      const res = await API.getAuditLogs({
        from: U.qs("#au-from").value, to: U.qs("#au-to").value,
        module: U.qs("#au-module").value.trim(), severity: U.qs("#au-severity").value,
        limit: 100
      });
      U.setLoading(host, false);
      host.innerHTML = res.items.length ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>When</th><th>Actor</th><th>Action</th><th>Module</th><th>Record</th><th>Severity</th></tr></thead>
        <tbody>${res.items.map(i => `<tr><td>${U.escapeHtml(U.formatDateTime(i.createdAt))}</td>
          <td>${U.escapeHtml(i.username || i.uid || "system")}</td><td><code>${U.escapeHtml(i.action)}</code></td>
          <td>${U.escapeHtml(i.module)}</td><td>${U.escapeHtml(i.recordId || "—")}</td><td>${statusBadge(i.severity)}</td></tr>`).join("")}</tbody></table></div>`
        : U.emptyState("No audit entries", "Actions by authorised staff are appended here.", "shield-check");
    } catch (err) {
      U.setLoading(host, false);
      host.innerHTML = U.emptyState("Unable to load audit log", U.friendlyError(err), "alert-circle");
      U.toast(U.friendlyError(err), "error");
    }
    U.refreshIcons(host);
  }

  /* ------------------------------ Users & roles ----------------------------- */
  async function loadUsers() {
    const host = U.qs("#rl-users");
    U.setLoading(host, true, "Loading staff users…");
    try {
      const res = await API.listUsers({ limit: 200 });
      const roles = settings.roles || [];
      U.setLoading(host, false);
      host.innerHTML = res.items.length ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>Email</th><th>UID</th><th>Role</th><th>Status</th><th>Last login</th><th>Actions</th></tr></thead>
        <tbody>${res.items.map(u => `<tr><td><strong>${U.escapeHtml(u.email || "—")}</strong></td><td><code>${U.escapeHtml(u.uid)}</code></td>
          <td>${U.escapeHtml(P.labelForRole(u.role))}</td><td>${statusBadge(u.active ? "active" : "inactive")}</td>
          <td>${U.escapeHtml(U.formatDateTime(u.lastLoginAt))}</td>
          <td><div class="filter-actions">
            <button type="button" class="btn btn--sm btn--ghost" data-rl-role="${U.escapeHtml(u.uid)}" data-permission="manage_users">Change role</button>
            <button type="button" class="btn btn--sm btn--ghost" data-rl-active="${U.escapeHtml(u.uid)}" data-next="${u.active ? "0" : "1"}" data-permission="manage_users">${u.active ? "Deactivate" : "Activate"}</button>
          </div></td></tr>`).join("")}</tbody></table></div>`
        : U.emptyState("No staff users found", "Bootstrap the first Super Administrator to begin.", "users");
      P.applyGating(host);
      U.qsa("[data-rl-role]", host).forEach(btn => btn.addEventListener("click", () =>
        openUserRoleDialog(res.items.find(u => u.uid === btn.dataset.rlRole))));
      U.qsa("[data-rl-active]", host).forEach(btn => btn.addEventListener("click", () =>
        toggleUserActive(res.items.find(u => u.uid === btn.dataset.rlActive), btn.dataset.next === "1")));
      U.refreshIcons(host);
    } catch (err) {
      U.setLoading(host, false);
      host.innerHTML = U.emptyState("Unable to load users", U.friendlyError(err), "alert-circle");
      U.toast(U.friendlyError(err), "error");
    }
  }

  function openUserRoleDialog(user) {
    const roles = settings.roles || [];
    openModal({
      title: `Change role — ${user.email || user.uid}`,
      body: `<div class="form-group"><label for="ur-role">Assigned role *</label><select id="ur-role" required>
          ${roles.map(r => `<option value="${U.escapeHtml(r.id)}" ${r.id === user.role ? "selected" : ""}>${U.escapeHtml(r.label || P.labelForRole(r.id))}${r.system ? " (default)" : " (custom)"}</option>`).join("")}
        </select></div>
        <p class="muted">Updates Firestore and Firebase Auth custom claims. Server-side RBAC applies immediately on the next callable request.</p>`,
      footer: `<button type="submit" class="btn btn--primary">Save role</button>`,
      onSubmit: async e => {
        e.preventDefault();
        try {
          await API.updateUserRole({ uid: user.uid, role: U.qs("#ur-role").value });
          closeModal(); U.toast("User role updated and audited.", "success");
          await loadUsers();
        } catch (err) { U.toast(U.friendlyError(err), "error"); }
      }
    });
  }

  async function toggleUserActive(user, active) {
    const ok = await U.confirmDialog({
      title: active ? "Activate staff account" : "Deactivate staff account",
      message: active ? `Reactivate ${user.email || user.uid}?` : `Deactivate ${user.email || user.uid}? Their claims will be updated immediately.`,
      confirmLabel: active ? "Activate" : "Deactivate", danger: !active
    });
    if (!ok) return;
    try {
      await API.setUserActive({ uid: user.uid, active });
      U.toast("Account status updated and audited.", "success");
      await loadUsers();
    } catch (err) { U.toast(U.friendlyError(err), "error"); }
  }

  function renderRoles() {
    const host = U.qs("#rl-roles");
    if (!host) return;
    const roles = settings.roles || [];
    host.innerHTML = roles.length ? roles.map(r => `<article class="card card--pad" style="margin-bottom:.75rem">
      <div class="section-heading"><h3>${U.escapeHtml(r.label || P.labelForRole(r.id))} <code>${U.escapeHtml(r.id)}</code></h3>
        <div class="filter-actions">${r.system ? badge("Default role", "subtle") : `<button type="button" class="btn btn--sm btn--ghost" data-rl-edit="${U.escapeHtml(r.id)}" data-permission="manage_users">Edit</button>
          <button type="button" class="btn btn--sm btn--ghost" data-rl-delete="${U.escapeHtml(r.id)}" data-permission="manage_users">Delete</button>`}</div>
      </div>
      <div class="filter-actions" style="flex-wrap:wrap">${(r.permissions || []).map(p => badge(p.replace(/_/g, " "), "success")).join("")}</div>
    </article>`).join("") : U.emptyState("No roles configured", "Bootstrap the first administrator to seed the six default roles.", "shield-check");
    P.applyGating(host);
    U.qsa("[data-rl-edit]", host).forEach(b => b.addEventListener("click", () =>
      openRoleDialog(roles.find(r => r.id === b.dataset.rlEdit))));
    U.qsa("[data-rl-delete]", host).forEach(b => b.addEventListener("click", () => deleteRole(b.dataset.rlDelete)));
    U.refreshIcons(host);
  }

  function openRoleDialog(existing = null) {
    const perms = (settings.permissions || []).filter(p => !RESERVED.includes(p));
    const selected = new Set(existing?.permissions || []);
    openModal({
      title: existing ? `Edit custom role ${existing.id}` : "New custom role",
      body: `<div class="form-grid">
          ${existing ? "" : `<div class="form-group"><label for="cr-id">Role ID *</label><input id="cr-id" required maxlength="40" placeholder="branch_manager" pattern="[a-z][a-z0-9_]{2,39}"></div>`}
          <div class="form-group"><label for="cr-label">Role label *</label><input id="cr-label" required maxlength="80" value="${U.escapeHtml(existing?.label || "")}"></div>
        </div>
        <p class="muted">Select permissions. User administration and system settings are reserved for default administrative roles.</p>
        <div class="form-grid" style="grid-template-columns:repeat(2,1fr)">
          ${perms.map(p => `<label class="checkbox-field"><input type="checkbox" class="cr-perm" value="${U.escapeHtml(p)}" ${selected.has(p) ? "checked" : ""}> ${U.escapeHtml(P.PERMISSION_LABELS[p] || p)}</label>`).join("")}
        </div>`,
      footer: `<button type="submit" class="btn btn--primary">${existing ? "Save role" : "Create role"}</button>`,
      onSubmit: async e => {
        e.preventDefault();
        const permissions = U.qsa(".cr-perm:checked", e.target).map(c => c.value);
        try {
          if (existing) await API.updateCustomRole({ roleId: existing.id, label: U.qs("#cr-label").value.trim(), permissions });
          else await API.createCustomRole({ roleId: U.qs("#cr-id").value.trim(), label: U.qs("#cr-label").value.trim(), permissions });
          closeModal(); U.toast("Custom role saved and audited.", "success");
          await loadSettings();
        } catch (err) { U.toast(U.friendlyError(err), "error"); }
      }
    });
  }

  async function deleteRole(roleId) {
    if (!await U.confirmDialog({
      title: `Delete custom role ${roleId}`,
      message: "Deletion is blocked if any staff user still holds this role. Default roles cannot be deleted.",
      confirmLabel: "Delete role", danger: true
    })) return;
    try {
      await API.deleteCustomRole({ roleId });
      U.toast("Custom role deleted and audited.", "success");
      await loadSettings();
    } catch (err) { U.toast(U.friendlyError(err), "error"); }
  }

  function init() {
    const view = document.body.dataset.settingsView || "settings";
    const tabParam = new URLSearchParams(location.search).get("tab");
    const initial = view === "roles"
      ? (tabParam === "roles" ? "roles" : "users")
      : (["branding", "general", "branches", "numbering", "audit"].includes(tabParam) ? tabParam : "branding");
    switchTab(initial);

    U.qsa("[data-st-tab]").forEach(b => b.addEventListener("click", () => {
      switchTab(b.dataset.stTab);
      if (b.dataset.stTab === "audit") loadAudit();
      if (b.dataset.stTab === "users") loadUsers();
    }));
    U.qs("#st-refresh")?.addEventListener("click", async () => {
      await loadSettings().catch(err => U.toast(U.friendlyError(err), "error"));
      if (activeTab === "audit") loadAudit();
    });
    U.qs("#rl-refresh")?.addEventListener("click", async () => {
      await loadSettings().catch(err => U.toast(U.friendlyError(err), "error"));
      await loadUsers().catch(err => U.toast(U.friendlyError(err), "error"));
    });

    U.qs("#brand-form")?.addEventListener("submit", async e => {
      e.preventDefault();
      try {
        await API.updateOrganisationBranding({
          displayName: U.qs("#br-display").value.trim(),
          tagline: U.qs("#br-tagline").value.trim(),
          primaryColor: U.qs("#br-primary").value,
          secondaryColor: U.qs("#br-secondary").value,
          accentColor: U.qs("#br-accent").value
        });
        await global.OcsonBranding.refresh();
        U.toast("Branding updated dynamically and audited.", "success");
      } catch (err) { U.toast(U.friendlyError(err), "error"); }
    });
    U.qs("#br-upload")?.addEventListener("click", uploadLogos);
    U.qs("#br-clear")?.addEventListener("click", async () => {
      if (!await U.confirmDialog({
        title: "Revert to OCSON text identity",
        message: "Clears the uploaded logo paths so the official OCSON text identity is displayed.",
        confirmLabel: "Revert logo"
      })) return;
      try {
        await API.clearOrganisationLogo();
        await global.OcsonBranding.refresh();
        await loadSettings();
        U.toast("Logo reverted to OCSON text identity.", "success");
      } catch (err) { U.toast(U.friendlyError(err), "error"); }
    });
    U.qs("#general-form")?.addEventListener("submit", async e => {
      e.preventDefault();
      try {
        await API.updateSystemSettings({
          defaultBranchId: U.qs("#gn-branch").value.trim(),
          defaultTheme: U.qs("#gn-theme").value,
          sessionTimeoutMinutes: Number(U.qs("#gn-timeout").value),
          supportEmail: U.qs("#gn-support-email").value.trim()
        });
        U.toast("General settings saved and audited.", "success");
        await loadSettings();
      } catch (err) { U.toast(U.friendlyError(err), "error"); }
    });
    U.qs("#br-new-branch")?.addEventListener("click", () => openBranchDialog());
    U.qs("#audit-filters")?.addEventListener("submit", e => { e.preventDefault(); loadAudit(); });
    U.qs("#rl-new-role")?.addEventListener("click", () => openRoleDialog());

    loadSettings()
      .catch(err => U.toast(U.friendlyError(err), "error"))
      .finally(() => {
        P.applyGating(document.body);
        if (initial === "audit") loadAudit();
        if (initial === "users") loadUsers();
      });
    U.refreshIcons();
  }

  global.OcsonSettings = { init, loadSettings, loadUsers, loadAudit };
})(window);
