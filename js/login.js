/**
 * Ocson — login page behaviour.
 */
(function (global) {
  "use strict";

  const U = global.OcsonUtils;

  function theme() {
    let saved = null;
    try { saved = localStorage.getItem("ocson.theme"); } catch (_) {}
    const prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    document.documentElement.dataset.theme = saved || (prefersDark ? "dark" : "light");
    global.OcsonBranding.apply();
  }

  function connectionStatus() {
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

  function setup() {
    theme();
    connectionStatus();
    global.OcsonBranding.watch();
    U.refreshIcons();

    U.qs("#login-theme-toggle").addEventListener("click", () => {
      const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
      document.documentElement.dataset.theme = next;
      try { localStorage.setItem("ocson.theme", next); } catch (_) {}
      U.qs("#login-theme-toggle i").setAttribute("data-lucide", next === "dark" ? "sun" : "moon");
      global.OcsonBranding.apply();
      U.refreshIcons();
    });

    if (!global.OcsonFirebase.isConfigured()) {
      global.OcsonAuth.showSetupBanner("#login-setup-host");
    }

    if (U.getParam("expired")) {
      U.toast("Your session ended. Please sign in again.", "warning");
    }

    const form = U.qs("#login-form");
    const error = U.qs("#login-error");
    const submit = U.qs("#login-submit");

    form.addEventListener("submit", async e => {
      e.preventDefault();
      error.hidden = true;
      U.clearErrors(form);
      if (!global.OcsonValidation.validateForm(form)) return;
      submit.disabled = true;
      submit.textContent = "Signing in…";
      try {
        await global.OcsonAuth.login(U.qs("#login-email").value, U.qs("#login-password").value);
        const next = U.getParam("next");
        location.href = next && /^[\w.-]+\.html(\?.*)?$/.test(next) ? next : "dashboard.html";
      } catch (err) {
        error.textContent = U.friendlyError(err);
        error.hidden = false;
        submit.disabled = false;
        submit.textContent = "Sign in";
      }
    });

    const resetForm = U.qs("#reset-form");
    U.qs("#show-reset").addEventListener("click", () => {
      form.hidden = true; U.qs(".login-card__links").hidden = true;
      resetForm.hidden = false; U.qs("#reset-email").value = U.qs("#login-email").value;
    });
    U.qs("#show-login").addEventListener("click", () => {
      resetForm.hidden = true; form.hidden = false; U.qs(".login-card__links").hidden = false;
    });
    resetForm.addEventListener("submit", async e => {
      e.preventDefault();
      const errEl = U.qs("#reset-error");
      const okEl = U.qs("#reset-success");
      errEl.hidden = true; okEl.hidden = true;
      U.clearErrors(resetForm);
      if (!global.OcsonValidation.validateForm(resetForm)) return;
      try {
        await global.OcsonAuth.sendPasswordReset(U.qs("#reset-email").value);
        okEl.textContent = "If an account exists for that email, a password reset link has been sent.";
        okEl.hidden = false;
      } catch (err) {
        errEl.textContent = U.friendlyError(err);
        errEl.hidden = false;
      }
    });

    if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
      navigator.serviceWorker.register("./service-worker.js").catch(() => {});
    }
  }

  document.addEventListener("DOMContentLoaded", setup);
})(window);
