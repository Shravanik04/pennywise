# Pennywise — Money, made mindful

Pennywise is a personal and small-business finance app. The frontend is React, TypeScript, and Vite. Signed-in data is served by a standalone FastAPI backend using SQLAlchemy, Alembic, and PostgreSQL. IndexedDB remains available for browser-only personal use and as an account-scoped offline cache.

## Features

- Personal income and expense records, categories, search, filters, budgets, summaries, insights, and CSV export.
- Browser OCR for receipt images and PDFs. Extracted fields must be reviewed and confirmed before saving.
- Private server-side receipt storage for signed-in accounts; browser-only receipts remain in IndexedDB.
- Business memberships and owner/manager/employee roles, expense requests, owner decisions, request-specific OTP and QR review, and live status updates.
- Personal and business bank-statement CSV import with column mapping, validation, duplicate preview, and explicit confirmation.
- Business reconciliation findings and scoped reports/CSV export.
- Help and Privacy pages describing local storage and configured integrations.

## Architecture

- **Frontend:** React, TypeScript, Vite. `VITE_API_BASE_URL` is the only frontend service configuration; no server secrets belong in Vite environment variables.
- **Backend:** Python FastAPI and SQLAlchemy. Authentication, role checks, validation, and all signed-in data operations happen on the server.
- **Database:** PostgreSQL in production, versioned with Alembic. SQLite is supported for local development only.
- **Live updates:** Authenticated Server-Sent Events (SSE), backed by PostgreSQL `LISTEN/NOTIFY`. The server scopes each event to its recipient and rechecks business membership.
- **Files:** Receipts are private files under `PRIVATE_STORAGE_DIR`, which must be on persistent private storage in a hosted deployment.
- **Offline mode:** Without `VITE_API_BASE_URL`, personal expenses, budgets, and receipts remain browser-local. Signed-in offline expense/budget changes use an account-isolated cache and optimistic versions; conflicts are preserved for review rather than silently overwriting server data.

Supabase Auth, Data API, Edge Functions, Realtime, and Storage are not used by the new application runtime. Existing Supabase migrations and functions remain in the repository as legacy migration source/history. A Supabase-hosted PostgreSQL database may be used as the backend's PostgreSQL host temporarily, but the app must connect to it only through FastAPI.

## Run locally

Requirements: Node.js 20.19+ or 22.12+, Python 3.11+, and PostgreSQL for SSE or a full server-backed setup.

### Frontend

Set `VITE_API_BASE_URL=http://localhost:8001` in `.env.development.local` for this local setup. Keep any existing `.env.local` unchanged. The API accepts `localhost` and `127.0.0.1` on Vite's local ports 5173 and 5174.

```powershell
npm install
npm run dev -- --host 127.0.0.1 --port 5173
```

In a separate terminal, start the backend from the repository root:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
Set-Location backend
Copy-Item .env.example .env
..\.venv\Scripts\python.exe -m alembic upgrade head
..\.venv\Scripts\python.exe -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8001
```

Set `DATABASE_URL` in `backend\.env` before applying migrations. SQLite supports local account data, business workflows, CSV imports, and private receipt uploads. PostgreSQL is required for authenticated live updates (SSE). Stop either foreground service with `Ctrl+C`.

### Enable local PostgreSQL live updates

The backend defaults to SQLite. To use PostgreSQL locally, create a dedicated role and an empty database from SQL Shell (psql) or pgAdmin:

```sql
CREATE ROLE pennywise_app WITH LOGIN PASSWORD 'replace-with-a-local-password';
CREATE DATABASE pennywise OWNER pennywise_app;
```

In `backend\.env`, set `DATABASE_URL` to the new database. Replace the placeholder with your password URL-encoded; keep the real value in this ignored local file only:

```dotenv
DATABASE_URL=postgresql+psycopg://pennywise_app:<url-encoded-password>@127.0.0.1:5432/pennywise
```

From `backend/`, create the schema and restart FastAPI:

```powershell
..\.venv\Scripts\python.exe -m alembic upgrade head
..\.venv\Scripts\python.exe -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8001
```

The PostgreSQL database is separate and starts empty. Changing `DATABASE_URL` does not copy accounts, expenses, budgets, business records, or receipt files from `backend\pennywise.db`; those remain in SQLite. Do not switch databases if you need that data until a reviewed SQLite-to-PostgreSQL migration is available. The existing `scripts/migrate_supabase.py` handles legacy Supabase bundles, not SQLite files. After configuring PostgreSQL, verify `/ready` and the app's live-updates status.

Build the frontend with `npm run build`.

## Backend configuration

Copy `backend/.env.example` to `backend/.env` and configure:

- `ENVIRONMENT`: `development` locally; `production` enforces PostgreSQL, unique secrets of at least 32 characters, and exact CORS origins.
- `DATABASE_URL`: PostgreSQL URL. SQLAlchemy and Alembic normalize `postgresql://` and `postgres://` to the installed psycopg 3 driver; an explicit `postgresql+psycopg://` URL is also accepted.
- `JWT_SECRET` and `OTP_HASH_SECRET`: independent, randomly generated server-only secrets. Never commit or expose them.
- `CORS_ORIGINS` and `FRONTEND_ORIGIN`: exact frontend origins, including scheme and port; do not use `*`.
- `PRIVATE_STORAGE_DIR`: private persistent path for receipt files. Do not mount it as a public static directory.
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD`, `SMTP_FROM`, and `SMTP_USE_TLS`: required for password resets, business invitations, and approval OTP delivery.

### Local email capture with Mailpit

On Windows, install Mailpit with `winget install --id axllent.mailpit --exact --scope user`. Start it bound to loopback only:

```powershell
mailpit --listen 127.0.0.1:8025 --smtp 127.0.0.1:1025 --database "$env:LOCALAPPDATA\Pennywise\Mailpit\mailpit.db" --max-age 1h --disable-version-check --block-remote-css-and-fonts
```

Open [http://127.0.0.1:8025](http://127.0.0.1:8025) to view captured messages. Set the development backend's `SMTP_HOST=127.0.0.1`, `SMTP_PORT=1025`, `SMTP_FROM=pennywise@localhost`, and `SMTP_USE_TLS=false`; leave SMTP credentials empty. Restart FastAPI after changing `backend/.env`. Mailpit captures mail locally, does not relay it externally, and limits stored messages to one hour.

Run Alembic migrations from `backend/` with `python -m alembic upgrade head`. The initial migration creates the API schema. For production, host the Vite frontend as static assets, FastAPI as an HTTPS service, PostgreSQL as a managed database, and receipt files on a private persistent volume. Configure exact production CORS origins, database/file backups, TLS, and secret rotation before exposing the service.

## Staging rollout

The selected staging target is Railway Hobby in Singapore (`asia-southeast1-eqsg3a`), with Vercel retained for the frontend. This repository is prepared for that setup, but no Railway/Vercel project, database, volume, or deployment has been created. Use a new, isolated Railway project and empty database; do not copy production data or secrets into staging. Keep backend secrets in Railway's variable manager, not in Vite variables, source control, or frontend build artifacts.

### Infrastructure and configuration

- **Railway project and region:** create a new project for staging, separate from any production project. Use the Hobby plan and place the API, PostgreSQL service, and receipt volume in `asia-southeast1-eqsg3a` (Singapore). The Hobby subscription is $5/month and includes $5 of monthly resource usage; additional resource usage is billed separately. Current rates include $10/GB-month RAM, $20/vCPU-month, $0.15/GB-month volume storage, and $0.05/GB egress. The exact monthly total depends on the running API and PostgreSQL resource use. See [Railway pricing](https://docs.railway.com/pricing/plans) and [region options](https://docs.railway.com/deployments/regions).
- **PostgreSQL:** add a new, empty Railway PostgreSQL service named `postgres` in the same region and keep it private (do not enable a public TCP proxy). Reference its internal `DATABASE_URL` in the API service. Railway's standard PostgreSQL template is a single node. On Hobby, scheduled database backups are not enabled by default; explicitly configure a backup schedule and test a restore before accepting real data. The backend now normalizes Railway's `postgresql://` URL to the installed psycopg 3 driver for SQLAlchemy and Alembic. See [Railway PostgreSQL](https://docs.railway.com/databases/postgresql) and [volume backups](https://docs.railway.com/volumes/backups).
- **FastAPI service:** connect the Pennywise repository and select the reviewed staging branch. Set the Railway service root directory to `/backend`; Railpack detects `requirements.txt`, and [`backend/.python-version`](./backend/.python-version) pins Python 3.12. Use one replica and this start command:

  ```sh
  python -m uvicorn app.main:app --host 0.0.0.0 --port $PORT --workers 1
  ```

  Set the Railway health-check path to `/ready`. Railway supplies HTTPS for its generated public domain. The separate `/health` endpoint remains a liveness-only check. No `railway.json`/`railway.toml` is added because Railway has deprecated those files for new services; the one-service staging configuration is set in the dashboard.
- **Alembic release step:** set the API service's Railway **Pre-deploy Command** to `python -m alembic upgrade head`. Railway runs it before each deployment with the service's environment and private-network access, not at each application startup. It does not mount the receipt volume during pre-deploy, which is fine because schema migrations do not use receipt files. A failed migration must stop that deployment. Do not add migrations to the Uvicorn start command.
- **Private receipt volume:** attach one writable Railway volume to the API service at `/data/receipts`, and set `PRIVATE_STORAGE_DIR=/data/receipts`. The Hobby plan's per-volume size limit is 5 GB. Railway volumes cannot be used with service replicas and cause brief downtime during redeploys, so this staging API must stay at one replica. A future multi-instance API needs shared object storage or another shared file service; a local Railway volume is not shared. See [Railway volume limits and behavior](https://docs.railway.com/volumes/reference).
- **SMTP:** the app uses SMTP STARTTLS, normally port 587; implicit-TLS-only port 465 is not supported by the current implementation. Select a staging email provider/sender, then set `SMTP_HOST`, `SMTP_PORT=587`, `SMTP_USE_TLS=true`, and `SMTP_FROM`; set `SMTP_USERNAME` and `SMTP_PASSWORD` if the provider requires authentication. Railway's reviewed networking documentation does not state whether outbound SMTP on port 587 is allowed, so verify STARTTLS connectivity and delivery to designated test inboxes before treating password reset, invitations, or OTP delivery as available. If connectivity fails, stop and choose a supported mail path; no email API adapter is currently implemented.
- **Vercel frontend:** keep the existing Vite frontend on Vercel. Set `VITE_API_BASE_URL=https://<railway-api-domain>` only for the Vercel Preview deployment/environment used for staging, then rebuild. This value is public configuration. Choose a stable Preview origin before setting CORS; Vite's API URL is embedded at build time.
- **Origins and HTTPS:** in Railway, set `CORS_ORIGINS` and `FRONTEND_ORIGIN` to the exact HTTPS Vercel Preview origin (no wildcard). Password-reset and invitation links use `FRONTEND_ORIGIN`. Set `ENVIRONMENT=production` to activate production configuration validation. Do not place PostgreSQL, SMTP, JWT, or OTP secrets in Vercel or any `VITE_*` variable.
- **Realtime/SSE:** `/events/stream` uses PostgreSQL `LISTEN/NOTIFY` and sends keep-alives at most every 20 seconds. Railway's [HTTP edge limits](https://docs.railway.com/networking/public-networking/specs-and-limits) allow a request to run for up to 15 minutes while data continues transferring, then close it; otherwise it closes an HTTP request after five minutes without data. The frontend reconnects and resumes from `Last-Event-ID`, so a 15-minute stream rotation is expected. Confirm streaming through the deployed edge as part of staging verification. This transport limit is not a reason to run multiple API instances.
- **Provider limitations:** no banking aggregation or payment provider is configured; direct connections and payment initiation remain unavailable. Railway and Vercel resources have not been provisioned, and no deployment has been performed.

Set the following in the Railway API service's Variables panel. Railway variables are runtime/build environment variables; use its secret/sealed-variable controls for secrets. Do not paste any real secret into this repository.

```text
ENVIRONMENT=production
DATABASE_URL=${{postgres.DATABASE_URL}}
JWT_SECRET=<unique-random-server-secret-at-least-32-characters>
OTP_HASH_SECRET=<different-unique-random-server-secret-at-least-32-characters>
PRIVATE_STORAGE_DIR=/data/receipts
CORS_ORIGINS=https://<stable-vercel-preview-origin>
FRONTEND_ORIGIN=https://<stable-vercel-preview-origin>
SMTP_HOST=<staging-smtp-host>
SMTP_PORT=587
SMTP_FROM=<authorized-staging-sender>
SMTP_USE_TLS=true
```

`DATABASE_URL` is a Railway variable reference, not a literal connection string; set it by selecting the reference to the `postgres` service's `DATABASE_URL`. Required for the email workflows are `SMTP_HOST`, `SMTP_FROM`, `SMTP_PORT=587`, and `SMTP_USE_TLS=true`; SMTP credentials are optional only if the selected mail provider does not require authentication. `JWT_SECRET` and `OTP_HASH_SECRET` must be distinct randomly generated values of at least 32 characters. `JWT_EXPIRE_MINUTES`, `OTP_EXPIRE_MINUTES`, and `QR_EXPIRE_MINUTES` are optional and default to 30, 10, and 5 respectively. Railway automatically provides `PORT`; do not hard-code it.

The Vercel Preview build receives only:

```text
VITE_API_BASE_URL=https://<railway-api-domain>
```

### Empty staging database and release commands

Do not export or import Supabase data. Create a new, empty staging database and keep it separate from production. After Railway has the API service, database, volume, and variables configured, set the API service's **Pre-deploy Command** to:

```sh
python -m alembic upgrade head
```

This is a release-time migration command, not an app-startup hook; Railway runs it on deployments before the new API starts. For a manual migration-state check after deployment, link the Railway CLI to the staging project and run:

```sh
railway ssh --service pennywise-api -- python -m alembic heads
railway ssh --service pennywise-api -- python -m alembic current
```

Confirm there is one expected migration head and that the current database revision matches it. Never run these commands against production. Configure the Vercel Preview environment with the staging API URL and build from the repository root:

```powershell
$env:VITE_API_BASE_URL = "https://<railway-api-domain>"
npm ci
npm run build
```

After deployment, request `https://<railway-api-domain>/health` and expect `{"status":"ok"}`. This is an API liveness check only. `/ready` returns `200` only when `SELECT 1` succeeds and the receipt directory exists and can be written/read; otherwise it returns `503` with per-dependency status. It does not verify volume persistence across restarts, SMTP delivery, or SSE connectivity. Confirm those separately using the checklist below. Railway's health check should use `/ready`; do not enable Uvicorn `--reload` in staging.

### Manual staging verification

Use synthetic test data and mailboxes only. Keep at least two isolated browser profiles/sessions and separate test users. Verify:

1. **Registration and login:** register a fresh user, sign out, log in with the created credentials, and confirm invalid credentials are rejected. Confirm data from one account is not visible in another.
2. **Password reset email:** request a reset for a test account, receive the email at the staging mailbox, follow the link before its 30-minute expiry, set a new password, and confirm the old password no longer works. Confirm an invalid, expired, or already-used reset link is rejected.
3. **Personal expenses and budgets:** create, edit, search/filter, and delete an expense; create/update a budget; confirm totals and lists persist after reload and are isolated by account.
4. **OCR review:** upload a synthetic image and PDF receipt, check extracted merchant/date/amount, correct a field, and confirm only the reviewed values are saved. Cancel one review and confirm it creates no final expense.
5. **Private receipt upload/deletion:** attach a confirmed receipt while signed in, verify it can be opened through the authorized API, and confirm the file is stored under the private persistent mount (not publicly addressable). Delete the expense/receipt and confirm its server-side file and record are removed. Restart the API and confirm an undeleted receipt remains available.
6. **Business invitations and role boundaries:** create a business as an owner, invite a separate test account as manager and another as employee, receive and accept each invitation, and verify an unauthorized user/non-member cannot load the workspace. Confirm invitation email links use the staging frontend origin.
7. **OTP expiry and single use:** submit a request as a member and trigger owner approval authorization. Verify the application OTP arrives by staging email, is rejected after its configured expiry, and cannot be reused after a successful verification/decision. Verify incorrect attempts are limited and no bank-issued OTP, PIN, or password is requested.
8. **Role permissions:** verify owners can review/approve/reject requests; managers/employees can submit and view only the requests permitted by their role; only owners can decide. Confirm a payment cannot be initiated and no success is fabricated when no payment provider is configured.
9. **Realtime across signed-in sessions:** in two browser profiles, sign in as the same test user and create/update a personal expense in one; confirm the other session updates without refresh. Then submit a business request as the member and confirm the owner session updates, and decide it as owner and confirm the member session updates. Confirm a non-member receives no business events. Check the UI connection status, reconnect after a brief network interruption, and verify no duplicate records/events appear.
10. **Deployment checks:** verify browser/API traffic uses HTTPS, CORS accepts only the intended staging frontend origin, no secrets are present in frontend assets or browser requests, SSE remains open through the proxy, and the staging database/files can be restored from backup.

## Authentication and account transition

New accounts use Argon2 password hashing and short-lived JWT access tokens. The browser keeps the access token in `sessionStorage`; signing out clears it locally, while the token remains valid until expiry (30 minutes by default). Password resets require configured SMTP.

The migration export intentionally carries user UUIDs, email addresses, and display names only; it never exports password hashes or attempts to recover passwords. Imported accounts require an email password-reset flow before sign-in. Existing local IndexedDB records are not automatically assigned to a server account.

## Data migration from Supabase

The legacy source schema is documented by `supabase/migrations/`. The repeatable helper `scripts/migrate_supabase.py` exports user profiles, personal expenses and budgets, business records, receipts metadata, bank transactions, payments, reconciliation results, notifications, and audit events. It excludes ephemeral OTP/QR authorizations and all password material. Private receipt files are downloaded only when the operator supplies source Storage configuration.

The export step reads the configured Supabase source and writes a local bundle containing data, receipt files, and counts/errors. Treat that bundle as sensitive personal data: keep it private, encrypted at rest, and delete it securely when no longer needed. No production data was exported or migrated during development.

From the repository root, set the source and target connection settings in the environment (do not put them in Vite variables):

```powershell
$env:PENNYWISE_SUPABASE_DATABASE_URL = "<legacy PostgreSQL connection string>"
$env:PENNYWISE_SUPABASE_URL = "https://<project>.supabase.co"
$env:PENNYWISE_SUPABASE_SERVICE_ROLE_KEY = "<server-only key for private receipt export>"
$env:DATABASE_URL = "<Pennywise target PostgreSQL connection string>"
.\.venv\Scripts\python.exe scripts\migrate_supabase.py export --bundle .\migration_exports\review
Set-Location backend
..\.venv\Scripts\python.exe -m alembic upgrade head
Set-Location ..
.\.venv\Scripts\python.exe scripts\migrate_supabase.py import --bundle .\migration_exports\review
```

The `import` command is a dry run unless `--apply` is explicitly supplied. Review `report.json` and `import-report.json`, exported counts, skipped rows, receipt download errors, account conflicts, and the target before any write. Only run `import --apply` after explicit approval and a verified backup. Import uses conflict-safe inserts and private receipt paths; it does not delete or disable Supabase data. The helper has not been run against live Supabase or production PostgreSQL.

## Provider limitations

- No direct bank aggregation provider is configured. Users can import CSV statements; connections remain unavailable until a provider is selected and its consent flow is implemented.
- Payment initiation and verified provider callbacks are unavailable. The app does not simulate successful payments.
- Password reset, invitations, and approval OTP email require server-side SMTP. Without it, the backend returns an explicit unavailable error; no production OTP is displayed or bypassed.
- OTP approval codes are application-level codes only. Never enter or store bank-issued OTPs, UPI PINs, banking passwords, or payment credentials.
- OTPs are hashed and single-use with expiry and attempt limits. QR codes contain only short-lived references and require an authenticated business owner to review.

## Data and privacy

Open the in-app **Help & Support** and **Privacy** pages for user-facing details. Browser-only expenses, budgets, preferences, and receipt files remain in IndexedDB on that device. Signed-in data is account-owned on the server; a browser cache is scoped by account. Clearing browser data does not delete server records. Confirmed cloud receipts are private and accessed through authorized API endpoints.

## Deployment status

This migration is local source work only. It has not been deployed, and the existing hosted app (if any) is not updated by these changes. Do not switch production traffic or delete legacy data until the migration bundle and target have been reviewed and the cutover is explicitly approved.
