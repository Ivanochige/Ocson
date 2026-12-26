/**
 * Ocson — public Firebase web configuration.
 *
 * IMPORTANT:
 * - Only public Web API keys / project identifiers belong here.
 * - Firebase web config is NOT a security boundary. All financial data is
 *   protected by Firebase Authentication, Firestore Rules, Storage Rules,
 *   App Check, and server-side Cloud Functions permission checks.
 * - Never place service account keys, private API secrets, or admin tokens here.
 *
 * Setup: copy the web app config from Firebase Console > Project settings >
 * Your apps > Web app and replace the placeholder values below. Do not commit
 * private integration secrets to this file.
 */
window.OCSON_FIREBASE_CONFIG = {
  apiKey: "AIzaSyD-eTWdynVGGK76Mbh0kb2zU8r0R3T_oAc",
  authDomain: "ocson-1a6bb.firebaseapp.com",
  projectId: "ocson-1a6bb",
  storageBucket: "ocson-1a6bb.firebasestorage.app",
  messagingSenderId: "400073004560",
  appId: "1:400073004560:web:6a921914f9e1b0aaee9c95",
  measurementId: "G-3CE1HT4P6P"
};

window.OCSON_FIREBASE_SETTINGS = {
  // Cloud Functions region (must match the region used during deployment).
  region: "us-central1",
  // Optional reCAPTCHA Enterprise site key for Firebase App Check.
  appCheckSiteKey: "",
  // Use local Firebase Emulator Suite when serving from localhost.
  useEmulators: false,
  emulatorHost: "127.0.0.1",
  authEmulatorPort: 9099,
  firestoreEmulatorPort: 8080,
  functionsEmulatorPort: 5001,
  storageEmulatorPort: 9199
};
