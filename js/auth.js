/**
 * Ocson — Firebase Authentication and session management.
 * Roles and permissions are always verified server-side; this module only caches
 * the server response for interface gating.
 */
(function (global) {
  "use strict";

  const IDLE_TIMEOUT_MS = 15 * 60 * 1000;
  const ABSOLUTE_SESSION_MS = 12 * 60 * 60 * 1000;
  let session = null;
  let authUnsubscribe = null;
  let activityTimer = null;
  let absoluteTimer = null;
  let lastActivityAt = Date.now();
  let sessionStartedAt = Date.now();

  const U = () => global.OcsonUtils;

  function showSetupBanner(target) {
    const host = (typeof target === "string" ? U().qs(target) : target) || document.body;
    const existing = U().qs("#ocson-setup-banner");
    if (existing) existing.remove();
    const banner = document.createElement("div");
    banner.id = "ocson-setup-banner";
    banner.className = "setup-banner";
    banner.setAttribute("role", "alert");
    banner.innerHTML = `<strong>Firebase setup required</strong>
      <p>Add your public Firebase Web App configuration to <code>js/firebase-config.js</code>,
      deploy the Cloud Functions and security rules, then reload Ocson. See <a href="docs/INSTALLATION.md">docs/INSTALLATION.md</a>.</p>`;
    (host === document.body ? host : host.parentElement || document.body).prepend(banner);
  }

  async function getServerSession(user) {
    const data = await global.OcsonAPI.getMySession();
    if (data && data.active === false) {
      throw new Error("Your account has been deactivated. Contact an administrator.");
    }
    session = data;
    global.OcsonPermissions.setSession(data);
    return data;
  }

  function stopSessionTimers() {
    clearTimeout(activityTimer);
    clearTimeout(absoluteTimer);
    activityTimer = null;
    absoluteTimer = null;
  }

  function scheduleIdleLogout() {
    stopSessionTimers();
    activityTimer = setTimeout(async () => {
      U().toast("Your session expired due to inactivity. Please sign in again.", "warning");
      await signOut(true);
    }, IDLE_TIMEOUT_MS);
    absoluteTimer = setTimeout(async () => {
      U().toast("Maximum session duration reached. Please sign in again.", "warning");
      await signOut(true);
    }, Math.max(1000, ABSOLUTE_SESSION_MS - (Date.now() - sessionStartedAt)));
  }

  function bindActivity() {
    ["click", "keydown", "touchstart", "scroll"].forEach(evt => {
      document.addEventListener(evt, () => {
        if (!session) return;
        lastActivityAt = Date.now();
        scheduleIdleLogout();
      }, { passive: true });
    });
  }

  async function signOut(silent = false) {
    stopSessionTimers();
    session = null;
    global.OcsonPermissions.setSession(null);
    try {
      const { auth } = global.OcsonFirebase.initFirebase();
      await auth.signOut();
    } catch (err) {
      console.warn("Sign out error:", err.message);
    }
    if (!silent) location.href = "login.html";
    else location.href = "login.html?expired=1";
  }

  async function login(email, password) {
    const { auth } = global.OcsonFirebase.initFirebase();
    const credential = await auth.signInWithEmailAndPassword(email.trim(), password);
    try {
      await getServerSession(credential.user);
      global.OcsonAPI.recordLoginActivity({ event: "login_success" }).catch(() => {});
      sessionStartedAt = Date.now();
      bindActivity();
      scheduleIdleLogout();
    } catch (err) {
      await auth.signOut();
      throw err;
    }
    return session;
  }

  async function sendPasswordReset(email) {
    const { auth } = global.OcsonFirebase.initFirebase();
    await auth.sendPasswordResetEmail(email.trim());
  }

  /**
   * Guard for application pages. Calls onReady(session) once authenticated and
   * the server session (role/permissions) has been loaded.
   */
  function guard(onReady, options = {}) {
    const requireAuth = options.requireAuth !== false;
    if (!global.OcsonFirebase.isConfigured()) {
      showSetupBanner(options.bannerTarget);
      return;
    }
    let { auth } = global.OcsonFirebase.initFirebase();
    if (authUnsubscribe) authUnsubscribe();
    authUnsubscribe = auth.onAuthStateChanged(async user => {
      if (!user && requireAuth) {
        const next = encodeURIComponent(location.pathname.split("/").pop() + location.search);
        location.replace(`login.html?next=${next}`);
        return;
      }
      if (!user) { onReady(null); return; }
      try {
        const data = await getServerSession(user);
        if (!sessionStartedAt) sessionStartedAt = Date.now();
        scheduleIdleLogout();
        onReady(data);
      } catch (err) {
        U().toast(U().friendlyError(err), "error");
        try { await auth.signOut(); } catch (_) {}
        location.replace("login.html");
      }
    });
  }

  function currentUser() {
    try { return global.OcsonFirebase.initFirebase().auth.currentUser; } catch (_) { return null; }
  }

  function getSession() { return session; }

  global.OcsonAuth = {
    guard, login, sendPasswordReset, signOut, currentUser, getSession,
    getServerSession, showSetupBanner, IDLE_TIMEOUT_MS, ABSOLUTE_SESSION_MS
  };
})(window);
