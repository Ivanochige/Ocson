/**
 * Ocson — Firebase SDK initialisation.
 * Loaded after js/vendor/firebase-*-compat.js and js/firebase-config.js.
 */
(function (global) {
  "use strict";

  let initialized = false;
  let services = null;

  function isConfigured() {
    const c = global.OCSON_FIREBASE_CONFIG || {};
    return Boolean(c.apiKey && c.authDomain && c.projectId && c.storageBucket && c.appId);
  }

  function initFirebase() {
    if (services) return services;
    if (!isConfigured()) {
      throw new Error("Firebase has not been configured. Complete js/firebase-config.js first.");
    }
    if (!global.firebase) {
      throw new Error("Firebase SDK failed to load. Verify files in js/vendor/.");
    }
    if (!initialized) {
      global.firebase.initializeApp(global.OCSON_FIREBASE_CONFIG);
      const s = global.OCSON_FIREBASE_SETTINGS || {};
      if (s.useEmulators && /^(localhost|127\.0\.0\.1)$/.test(location.hostname)) {
        const host = s.emulatorHost || "127.0.0.1";
        global.firebase.auth().useEmulator(`http://${host}:${s.authEmulatorPort || 9099}`);
        global.firebase.firestore().useEmulator(host, s.firestoreEmulatorPort || 8080);
        global.firebase.functions().useEmulator(host, s.functionsEmulatorPort || 5001);
        global.firebase.storage().useEmulator(host, s.storageEmulatorPort || 9199);
      }
      initialized = true;
    }

    const region = (global.OCSON_FIREBASE_SETTINGS || {}).region || "us-central1";
    services = {
      app: global.firebase.app(),
      auth: global.firebase.auth(),
      db: global.firebase.firestore(),
      storage: global.firebase.storage(),
      functions: global.firebase.app().functions(region)
    };

    if (global.OCSON_FIREBASE_SETTINGS.appCheckSiteKey && global.firebase.app-check) {
      try {
        const provider = new global.firebase.app-check.ReCaptchaEnterpriseProvider(
          global.OCSON_FIREBASE_SETTINGS.appCheckSiteKey
        );
        global.firebase.appCheck().initializeAppCheck({ provider, isTokenAutoRefreshEnabled: true });
      } catch (err) {
        console.warn("Ocson App Check initialisation skipped:", err.message);
      }
    }

    return services;
  }

  global.OcsonFirebase = { isConfigured, initFirebase, getServices: () => services };
})(window);
