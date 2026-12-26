/**
 * Ocson — centralised dynamic branding manager.
 *
 * Loads organisation branding from Firestore (`organisation_profile/public`),
 * which is the single source of truth for login, app shell, statements,
 * receipts, reports and email templates. No branding is hardcoded per page.
 *
 * Until the official OCSON logo is uploaded, a clean text identity "OCSON" is displayed.
 */
(function (global) {
  "use strict";

  const DEFAULTS = {
    displayName: "OCSON",
    tagline: "",
    logoUrl: "",
    darkLogoUrl: "",
    logoPath: "",
    primaryColor: "#0f3d3e",
    secondaryColor: "#1f7a5c",
    accentColor: "#d4a24c",
    currency: "UGX",
    timezone: "Africa/Kampala",
    dateFormat: "DD/MM/YYYY"
  };

  let state = { ...DEFAULTS };
  let unsubscribe = null;
  let dynamicManifestUrl = null;

  const safeColor = (value, fallback) => /^#[0-9a-fA-F]{6}$/.test(String(value || "")) ? value : fallback;

  async function resolveLogo(profile, dark) {
    const url = dark ? (profile.darkLogoUrl || profile.logoUrl) : profile.logoUrl;
    if (url) return url;
    const path = dark ? (profile.darkLogoPath || profile.logoPath) : profile.logoPath;
    if (path && global.OcsonFirebase.isConfigured()) {
      try {
        const { storage } = global.OcsonFirebase.initFirebase();
        return await storage.ref(path).getDownloadURL();
      } catch (err) {
        console.warn("Ocson logo lookup failed:", err.message);
      }
    }
    return "";
  }

  function updateManifest(profile) {
    try {
      const link = document.querySelector('link[rel="manifest"]');
      if (!link) return;
      const manifest = {
        name: "Ocson",
        short_name: "Ocson",
        description: profile.tagline || "Ocson financial management",
        start_url: "./dashboard.html",
        display: "standalone",
        background_color: "#f4f7f6",
        theme_color: safeColor(profile.primaryColor, DEFAULTS.primaryColor),
        icons: [
          { src: "./assets/icons/icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "./assets/icons/icon-512.png", sizes: "512x512", type: "image/png" }
        ]
      };
      if (dynamicManifestUrl) URL.revokeObjectURL(dynamicManifestUrl);
      dynamicManifestUrl = URL.createObjectURL(new Blob([JSON.stringify(manifest)], { type: "application/manifest+json" }));
      link.href = dynamicManifestUrl;
    } catch (err) {
      console.warn("Dynamic PWA manifest update skipped:", err.message);
    }
  }

  function apply(profile) {
    state = { ...DEFAULTS, ...(profile || {}) };
    const root = document.documentElement;
    root.style.setProperty("--brand-primary", safeColor(state.primaryColor, DEFAULTS.primaryColor));
    root.style.setProperty("--brand-secondary", safeColor(state.secondaryColor, DEFAULTS.secondaryColor));
    root.style.setProperty("--brand-accent", safeColor(state.accentColor, DEFAULTS.accentColor));
    root.dataset.brandName = state.displayName;
    document.title = "Ocson"; // Official browser title.

    const themeColor = document.querySelector('meta[name="theme-color"]');
    if (themeColor) themeColor.content = safeColor(state.primaryColor, DEFAULTS.primaryColor);

    // Organisational display name (never replaces the official application identity "Ocson").
    // Exclude the root <html> element, which carries data-brand-name as metadata; writing
    // textContent to it would destroy the entire document.
    global.OcsonUtils.qsa("[data-brand-name]").filter(el => el !== root).forEach(el => {
      el.textContent = state.displayName || DEFAULTS.displayName;
    });
    global.OcsonUtils.qsa("[data-brand-tagline]").forEach(el => {
      el.textContent = state.tagline || "";
      el.hidden = !state.tagline;
    });
    global.OcsonUtils.qsa("[data-brand-currency]").forEach(el => {
      el.textContent = state.currency || DEFAULTS.currency;
    });

    const logoEls = global.OcsonUtils.qsa("[data-brand-logo]");
    const textEls = global.OcsonUtils.qsa("[data-brand-text]");
    const isDark = root.dataset.theme === "dark";
    const logo = isDark ? (state.darkResolvedLogo || state.resolvedLogo) : state.resolvedLogo;

    logoEls.forEach(img => {
      if (logo) {
        img.src = logo;
        img.alt = state.displayName || "Ocson";
        img.hidden = false;
      } else {
        img.removeAttribute("src");
        img.hidden = true;
      }
    });
    textEls.forEach(el => {
      el.textContent = "OCSON";
      el.hidden = Boolean(logo);
    });

    // Favicon: update only when a logo is present, otherwise keep default icon.
    if (logo) {
      let icon = document.querySelector('link[rel="icon"][data-dynamic-icon]');
      if (!icon) {
        icon = document.createElement("link");
        icon.rel = "icon";
        icon.dataset.dynamicIcon = "true";
        document.head.appendChild(icon);
      }
      icon.href = logo;
    }

    updateManifest(state);
    global.OcsonUtils.refreshIcons();
  }

  async function refresh() {
    if (!global.OcsonFirebase.isConfigured()) { apply(DEFAULTS); return state; }
    try {
      const { db } = global.OcsonFirebase.initFirebase();
      const doc = await db.collection("organisation_profile").doc("public").get();
      const data = doc.exists ? doc.data() : {};
      const profile = { ...DEFAULTS, ...data };
      profile.resolvedLogo = await resolveLogo(profile, false);
      profile.darkResolvedLogo = await resolveLogo(profile, true);
      apply(profile);
    } catch (err) {
      console.warn("Ocson branding load failed, using text identity:", err.message);
      apply(DEFAULTS);
    }
    return state;
  }

  function watch() {
    if (!global.OcsonFirebase.isConfigured()) { apply(DEFAULTS); return; }
    try {
      const { db } = global.OcsonFirebase.initFirebase();
      if (unsubscribe) unsubscribe();
      unsubscribe = db.collection("organisation_profile").doc("public")
        .onSnapshot(() => { refresh(); }, err => console.warn("Branding watch unavailable:", err.message));
      refresh();
    } catch (err) {
      apply(DEFAULTS);
    }
  }

  function get() { return { ...state }; }

  global.OcsonBranding = { DEFAULTS, refresh, watch, apply, get };
})(window);
