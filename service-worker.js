/**
 * Ocson — Progressive Web App service worker.
 *
 * Caches ONLY static application shell assets. Never caches Firestore data,
 * authentication responses, Cloud Function results, or confidential documents.
 */
const CACHE_NAME = "ocson-shell-v8";
const STATIC_ASSETS = [
  "./",
  "./index.html",
  "./login.html",
  "./dashboard.html",
  "./customers.html",
  "./customer-profile.html",
  "./savings.html",
  "./loans.html",
  "./repayments.html",
  "./group-lending.html",
  "./accounting.html",
  "./expenses.html",
  "./transactions.html",
  "./reconciliation.html",
  "./reports.html",
  "./roles.html",
  "./settings.html",
  "./users.html",
  "./offline.html",
  "./manifest.json",
  "./css/main.css",
  "./css/layout.css",
  "./css/components.css",
  "./css/responsive.css",
  "./css/themes.css",
  "./js/firebase-config.js",
  "./js/firebase-init.js",
  "./js/utils.js",
  "./js/permissions.js",
  "./js/api.js",
  "./js/branding.js",
  "./js/auth.js",
  "./js/notifications.js",
  "./js/dashboard.js",
  "./js/app.js",
  "./js/login.js",
  "./js/validation.js",
  "./js/uploads.js",
  "./js/documents.js",
  "./js/kyc.js",
  "./js/customers.js",
  "./js/customer-profile.js",
  "./js/savings.js",
  "./js/loans.js",
  "./js/repayments.js",
  "./js/group-lending.js",
  "./js/accounting.js",
  "./js/reports.js",
  "./js/settings.js",
  "./js/users.js",
  "./js/vendor/firebase-app-compat.js",
  "./js/vendor/firebase-auth-compat.js",
  "./js/vendor/firebase-firestore-compat.js",
  "./js/vendor/firebase-storage-compat.js",
  "./js/vendor/firebase-functions-compat.js",
  "./js/vendor/chart.umd.min.js",
  "./js/vendor/jspdf.umd.min.js",
  "./js/vendor/xlsx.full.min.js",
  "./js/vendor/lucide.min.js",
  "./assets/icons/icon-192.png",
  "./assets/icons/icon-512.png"
];

self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(STATIC_ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", event => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // Never cache Firebase/API responses.
  if (/firebase|googleapis|gstatic/i.test(url.pathname)) return;

  const isNavigation = req.mode === "navigate";
  if (isNavigation) {
    event.respondWith(
      fetch(req).then(res => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(req, copy));
        }
        return res;
      }).catch(() => caches.match(req).then(cached => cached || caches.match("./offline.html")))
    );
    return;
  }

  event.respondWith(
    caches.match(req).then(cached => cached || fetch(req).then(res => {
      const scopePath = new URL("./", self.location).pathname;
      const relPath = url.pathname.startsWith(scopePath) ? "./" + url.pathname.slice(scopePath.length) : "";
      if (res.ok && /^\.\/(css|js|assets)\//.test(relPath)) {
        const copy = res.clone();
        caches.open(CACHE_NAME).then(cache => cache.put(req, copy));
      }
      return res;
    }))
  );
});
