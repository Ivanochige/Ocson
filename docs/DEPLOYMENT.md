# Ocson — Deployment Guide

Frontend and Firebase backend are deployed **separately**. No deployment has been performed yet.

## 1. GitHub Pages (frontend)

1. Create a GitHub repository for the Ocson frontend and push the project files **excluding** `functions/node_modules/`, `.env`, and any service account key (`.gitignore` is preconfigured).
2. Fill in the public Firebase Web App config in `js/firebase-config.js` (the workflow refuses placeholder config).
3. GitHub → Settings → Pages → Build and deployment:
   - Source: **GitHub Actions** (uses `.github/workflows/deploy-pages.yml`).
   - The workflow stages only the public static shell (`*.html`, `*.json`, `*.js`, `assets/`, `css/`, `js/`), excluding backend files, docs and tests. It also runs `scripts/verify_links.py` and `scripts/verify_rules.py` before upload.
   - Alternatively, use a branch (`main` / `gh-pages`) root with the same relative-path convention.
   - Ensure all asset paths remain relative (`./css/...`, `./js/...`) so the app works under `https://<user>.github.io/<repo>/`.
4. Add your GitHub Pages domain to **Firebase Authentication → Settings → Authorised domains**.
5. If using a custom domain, add it to Authorised domains as well.
6. Verify `login.html`, `dashboard.html`, page refreshes and direct navigation work on the deployed URL.

## 2. Firebase backend

```powershell
firebase use <your-project-id>
firebase deploy --only firestore:rules,firestore:indexes,storage,functions
```

Firestore indexes may take several minutes to build. Confirm all indexes report "Enabled" before relying on dashboard queries.

## 3. Billing and usage controls

- Cloud Functions (2nd gen) and outbound Google/email API integrations generally require the **Blaze plan**. Firebase Spark does not support Cloud Functions deployments.
- Set a monthly budget alert in Google Cloud Billing before enabling production traffic.
- Monitor Cloud Functions invocations, Firestore reads/writes, Storage bandwidth and outbound email quota.
- Use App Check and Functions `maxInstances` (configured to 20) to limit abuse.

## 4. Separate update procedures

| Change | Deployment command |
| --- | --- |
| HTML/CSS/JS frontend | `git push` to the GitHub Pages source branch |
| Cloud Functions | `firebase deploy --only functions` |
| Firestore rules/indexes | `firebase deploy --only firestore:rules,firestore:indexes` |
| Storage rules | `firebase deploy --only storage` |

Never assume a frontend push updates backend code or security rules.

## 5. Deployment verification checklist

- [ ] Firebase web config points to the correct project.
- [ ] Authorised domains include the GitHub Pages host.
- [ ] Rules and indexes deployed successfully.
- [ ] First Super Administrator bootstrapped and `super_admin` claim active.
- [ ] Login and logout work on the deployed domain.
- [ ] Dashboard shows only real Firestore records (empty initially).
- [ ] Direct client writes to financial collections are denied.
- [ ] PWA installs with name **Ocson** and offline page appears without network.
- [ ] Owner-only offline backup verified (`node scripts/backup-firestore.js`; see `docs/OPERATIONS_RUNBOOK.md`).
