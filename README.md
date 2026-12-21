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
4. Set `APP_USERNAME` and `APP_PASSWORD` before publishing the app through Cloudflare Tunnel.
5. Run:

```bash
npm install
npm start
```

On startup the server creates these tables if needed:

- `app_state` — current shared application state (`JSONB`) and version.
- `state_history` — recent state snapshots for rollback/audit (latest 200).
- `report_imports` — imported Day Plan / Free Slots report metadata.
- `report_records` — normalized instructor/date/slot/student records.

If Neon is unavailable, the server falls back to the local JSON state and reports the database status at `GET /api/info`.

## Local run

```bash
npm install
npm start
```

Open `http://localhost:5173`.
