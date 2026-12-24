# SDI Schedule Analyzer

Arabic/English training schedule analyzer for Sharjah Driving Institute.

## Reports

1. **Instructor Availability** — weekly pattern (`SAT-MON-WED`, `SUN-TUE-THU`, or `SAT-THU`), including each student's `Start DT`.
2. **Instructor Day Plan** — one report per day. Multiple files may be uploaded together, and uploading a later day on its own merges into the saved Day Plan instead of erasing earlier dates. Records are keyed by instructor + exact date + slot; a newer report replaces that instructor's plan for the same date.
3. **Instructor availability - Free Slots** — exact-date grid. A grey/occupied cell contains the student ID; a white cell is free.

Courses ending in `D` are double sessions and occupy the recorded slot plus the following slot.

## Three-way comparison

The comparison key is **instructor + exact date + slot**:

- Same student ID in Availability, Day Plan, and Free Slots: confirmed occupied.
- Availability/Day Plan empty and Free Slots contains a student ID: occupied manually, or the student is stopped while the session remains within the remaining balance. It is counted as not free.
- Occupied in Availability/Day Plan but white/free in Free Slots: error requiring review; it is not automatically counted as finally free.
- Different student IDs are an error only when they apply to the **same exact date and slot**. If the Availability student's `Start DT` is after the session date, that student is a future booking for the slot and the current Free Slots student is not treated as an ID mismatch.
- Dates without a Day Plan report are compared as Availability vs Free Slots and are explicitly marked as having no Day Plan coverage.

## Neon PostgreSQL

The app works without a database using `data/app-state.json`. To enable Neon:

1. Create a Neon project (Frankfurt / `aws-eu-central-1` was selected for this deployment).
2. Copy `.env.example` to `.env` on the device running `server.js`.
3. Put the Neon connection string in `DATABASE_URL` inside `.env` only. Do not commit it or send it in chat.
4. Set `APP_USERNAME` and `APP_PASSWORD`: they seed the first admin account on first start.
5. Run:

```bash
npm install
npm start
```

On startup the server creates these tables if needed:

- `app_state` — current shared application state (`JSONB`) and version.
- `state_history` — state snapshots on upload/wipe/reset or material change (latest 50).
- `report_imports` — imported Day Plan / Free Slots report metadata.
- `report_records` — normalized instructor/date/slot/student records.
- `app_users` / `app_sessions` — sign-in accounts (scrypt-hashed passwords)
  and sessions (hashed tokens). The full-wipe button never deletes users.

If Neon is unavailable at startup the server retries with backoff, then runs
degraded (visible in the log and `GET /healthz` returns 503) and keeps
retrying in the background; saves are only acknowledged after the Neon write
commits. In production (`NODE_ENV=production` or `DATABASE_URL` set) the
server refuses to start without `APP_PASSWORD` (fail-closed).

`report_records`/`report_imports` keep the latest import per report type
(Day Plan / Free Slots), one row per record with the raw payload, rewritten
only when the report content changes. If `app_state` is ever corrupted, the
reports can be rebuilt from them, e.g.
`SELECT raw FROM report_records WHERE import_key IN (SELECT import_key FROM report_imports WHERE report_type='DAY_PLAN')`
(and likewise `FREE_SLOTS`), then re-assembling the report structure from
the rows. Do not delete these tables manually; only the full-wipe button
clears them. The scheduled backup also exports both tables.

## Local run

```bash
npm install
npm start
```

Open `http://localhost:5173`.

## Development

Node 22 (see `.nvmrc` and `engines` in `package.json`; the Dockerfile uses
`node:22-alpine`).

```bash
npm ci
npm test        # unit tests (node tests/*.test.js)
npm run lint    # ESLint flat config (eslint.config.js)
npm run test:e2e  # Playwright journeys in tests/e2e/ (needs: npx playwright install chromium)
```

CI (`.github/workflows/ci.yml`) runs `npm ci`, `npm test`, and lint on every
push/PR, plus a separate non-blocking Playwright job. The E2E config boots
the app on a test port with a throwaway state file, test-only credentials,
and a deliberately dead `DATABASE_URL`, so tests can never touch Neon.

### Lint debt

ESLint is intentionally light (undefined names, redeclarations, duplicate
keys, unreachable code). At introduction (2026-12-24) it reported
4 errors (duplicate translation keys in `js/translations.js`) and
45 warnings, mostly unused variables in the legacy browser code. Lint is
therefore **non-blocking in CI** until that count reaches zero; new code
must not add warnings. Tighten rules only after the debt is cleared.

### Vendored libraries

Browser libraries live in `vendor/` (PDF.js, SheetJS, Chart.js) and are
not npm dependencies. See `vendor/README.md` for versions, official
sources, checksums, and how the PDF.js ESM shim is loaded.

## Backups (outside Neon)

`scripts/backup-state.js` exports the full state (plus `report_imports` /
`report_records` when reading from the database) to a dated, gzipped JSON
file with a SHA-256 manifest sidecar. `scripts/restore-state.js` verifies
both checksums and restores to a database or a state file, refusing to
write without `--confirm`. Secrets come from environment variables only;
the scripts do not read `.env`.

```bash
# From Neon (export the real value in your shell / platform secrets):
DATABASE_URL='postgresql://...' BACKUP_ENCRYPTION_KEY='<passphrase>' npm run backup

# Verify a backup without writing anything:
node scripts/restore-state.js backups/state-<timestamp>.json.gz --verify-only

# Restore (rehearse on a Neon branch first; stop/restart the app around it):
RESTORE_DATABASE_URL='postgresql://...' BACKUP_ENCRYPTION_KEY='<passphrase>' \
  node scripts/restore-state.js backups/state-<timestamp>.json.gz --confirm
```

A scheduled GitHub Actions workflow (`.github/workflows/backup.yml`) runs
the backup daily and uploads it as a **private repository artifact with
14-day retention**. It activates once the repository owner adds the
`DATABASE_URL` secret (and ideally `BACKUP_ENCRYPTION_KEY`, since backups
contain student data) under *Settings → Secrets and variables → Actions*;
until then it skips quietly with a notice. Artifacts are a short-term
safety net, **not long-term archival storage** — they expire and live in
the same GitHub account as the code. Moving backups to external object
storage (e.g. an S3-compatible bucket) is a later, separate decision.

Restore procedure in an incident: pick the newest good artifact, download
it, `--verify-only`, restore to a Neon branch and sanity-check counts,
then restore to production with `--confirm` and restart the app so it
reloads the restored state. The restore bumps the state version past the
live one so stale clients cannot overwrite it.

## Monitoring

`GET /healthz` returns JSON such as
`{"ok":true,"database":{"configured":true,"connected":true,"saveHealthy":true}}`
(HTTP 503 when a configured database is unreachable). Point a free
external monitor (e.g. UptimeRobot or Better Stack free tier) at the
deployed `/healthz` URL and configure it to check the **response body** —
keyword `"ok":true` (and ideally `"connected":true`) — not just the HTTP
status, so a database outage or failed saves alert even if the process is
up. Creating that monitor requires the owner's account and is a pending
manual step; alert to an email/phone the owner actually reads, at a
5-minute interval.

## Removing `data/app-state.json` from Git history (pending decision)

`data/` is now git-ignored and the file is no longer tracked going
forward, but **historical commits still contain real student/instructor
data**. Erasing it requires rewriting Git history, which is destructive
and is **not** done here — it needs an explicit decision by the owner:

1. Take a backup first (above) and make sure every clone is disposable.
2. Rewrite history, e.g. `git filter-repo --path data/app-state.json --invert-paths`
   (or BFG Repo-Cleaner), on a fresh clone.
3. Force-push all branches/tags (`git push --force --all`, `--force --tags`).
4. Every existing clone must be deleted and re-cloned; old clones can
   reintroduce the file. GitHub may keep unreachable objects cached for a
   while; ask GitHub Support to purge them if the data is sensitive.
5. Treat anything else that ever lived in history (secrets) as exposed
   and rotate it — rewriting history does not un-leak copies.

Risks: broken commit hashes/PR references, lost work in stale clones,
and deployment auto-triggers firing on the force-push. Schedule it
deliberately, not as a drive-by.

## Users and permissions

Sign-in is a username/password form (`/login`) with an HttpOnly session
cookie (12 hours), replacing the old Basic Auth prompt. Roles:

- **Admin** — everything, including user management and the full wipe.
- **Editor** — upload, edit, and print; no user management, no full wipe.
- **Viewer** — view, search, and print only; saves are rejected server-side.

On first start with no users, an admin is seeded from
`APP_USERNAME`/`APP_PASSWORD` in the hosting environment, so existing
deployments keep the same credentials. After that, change the password and
manage accounts inside the app (👥 Users / 🔑 Password in the header);
seeding never overwrites later changes. Changing a password, role, or
disabling an account revokes that user's sessions immediately.

**Forgot the admin password?** Set `APP_ADMIN_RECOVERY_PASSWORD` in the
hosting environment and restart: the admin (`APP_USERNAME`) password is
reset to it and the account re-enabled. Sign in, then **remove the variable**
so later restarts do not reset it again.

Without `DATABASE_URL` (local run), accounts live in `app-users.json` next
to the state file instead of Neon. Without `APP_PASSWORD` locally the app
runs open with a development admin and a startup warning; production
refuses to start (fail-closed).
