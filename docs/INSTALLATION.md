# Ocson — Installation and Firebase Setup

## 1. Prerequisites

- A Google account with permission to create a Firebase project.
- **Blaze (pay-as-you-go) billing plan** is normally required to deploy Cloud Functions (2nd gen) and to connect outbound email/Google Workspace services. Set billing budget alerts before deploying.
- Node.js 20+ and npm (for Cloud Functions and the bootstrap script).
- Firebase CLI: `npm install -g firebase-tools`, then `firebase login`.
- Git + GitHub account for GitHub Pages hosting.

## 2. Create the Firebase project

1. In Firebase Console, create a project (e.g. `ocson-production`).
2. Enable **Authentication → Sign-in method → Email/Password**. Add your GitHub Pages domain and custom domain under **Authentication → Settings → Authorised domains**.
3. Create **Firestore Database** in production mode, location closest to Uganda (e.g. `europe-west1` or `us-central1` matching `OCSON_REGION` in `functions/src/config.js` and `js/firebase-config.js`).
4. Enable **Cloud Storage** with the same location.
5. Register a **Web app** in Project settings and copy its public web config.

## 3. Configure the frontend (public identifiers only)

Edit `js/firebase-config.js` and set `apiKey`, `authDomain`, `projectId`, `storageBucket`, `messagingSenderId`, `appId`.

Set `OCSON_FIREBASE_SETTINGS.region` to the same region as your Cloud Functions deployment, and `useEmulators: true` only for local emulator development.

Edit `.firebaserc` and replace `YOUR-FIREBASE-PROJECT-ID` with your project ID:

```json
{ "projects": { "default": "ocson-production" } }
```

> `js/firebase-config.js` contains **public** web identifiers only. It is not a security boundary. Never put service account keys, email provider API keys, or admin secrets in this file.

## 4. Deploy rules, indexes and backend

```powershell
firebase deploy --only firestore:rules,firestore:indexes,storage
cd functions
npm install
cd ..
firebase deploy --only functions
```

If you choose a region other than `us-central1`, set `OCSON_REGION` in Cloud Functions runtime environment configuration before deploying.

### App Check (recommended)

Register your GitHub Pages domain with reCAPTCHA Enterprise (or reCAPTCHA v3), store the **site key** in `js/firebase-config.js` (`appCheckSiteKey`), and configure enforcement gradually in Firebase Console. App Check secrets/keys are never placed in the repository.

## 5. Secure first Super Administrator setup

There is **no public administrator registration route**. Choose one of the two owner-only methods:

### Method A — Local Admin SDK bootstrap (recommended)

1. In Firebase Console → Project settings → Service accounts, generate a private key and save it **outside the repository** (e.g. `C:\secure\ocson-service-account.json`). Never commit it.
2. Install function dependencies: `cd functions; npm install`.
3. Run from the project root in PowerShell:

```powershell
$env:GOOGLE_APPLICATION_CREDENTIALS = "C:\secure\ocson-service-account.json"
$env:OCSON_ADMIN_EMAIL = "owner@your-domain.org"
$env:OCSON_ADMIN_PASSWORD = "a-long-unique-password"
node scripts/bootstrap-admin.js
```

The script creates the Auth user, assigns `super_admin` custom claims, initialises `users`, `roles`, `permissions`, `organisation_profile/public`, `system_settings`, writes a critical audit log, and **permanently closes** the bootstrap state.

### Method B — Secret-gated callable (if the first Auth account was created in Console)

1. Create the first user manually in Firebase Authentication.
2. Store a random 24+ character secret in Cloud Functions environment secrets:
   `firebase functions:secrets:set OCSON_BOOTSTRAP_SECRET`
3. Sign in as that user, then call `bootstrapFirstAdmin` with `{ "bootstrapSecret": "<your secret>" }` once. Use the browser console or an authenticated test harness. The callable refuses further calls once `system_settings/bootstrap.completed === true`.

Delete the secret after bootstrap if desired.

## 6. Local development with the Emulator Suite

```powershell
firebase emulators:start
```

Set `useEmulators: true` in `js/firebase-config.js` while testing on `localhost`, then set it back to `false` before deploying. Note that Firebase Auth emulator accounts are separate from production accounts.

## 7. Verify Phase 1

- Sign in with the bootstrap account on `login.html`.
- Confirm the dashboard loads with **zero fabricated figures** and shows "No live financial records" until real transactions are posted.
- Confirm role-based navigation hides forbidden modules.
- Verify Firestore rules reject direct client writes (see `docs/SECURITY.md`).
