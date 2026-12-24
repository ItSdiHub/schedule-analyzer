'use strict';
/**
 * Restore a backup created by scripts/backup-state.js.
 *
 *   node scripts/restore-state.js <backup-file> [--confirm] [--verify-only]
 *
 * The sidecar `<backup-file>.manifest.json` is required and both SHA-256
 * checksums are verified before anything is written. Encrypted backups
 * need BACKUP_ENCRYPTION_KEY in the environment.
 *
 * Target (secrets from environment only):
 *   RESTORE_DATABASE_URL   write app_state (+ report_imports/records when
 *                          present in the backup) in one transaction.
 *                          Point this at a Neon branch first to rehearse.
 *   RESTORE_STATE_FILE     write the state JSON to this file (atomic
 *                          rename); the server picks it up on next start
 *                          when it is data/app-state.json or SDI_STATE_FILE.
 *
 * Restoring overwrites the current state, so it refuses to write unless
 * --confirm is passed or RESTORE_CONFIRM=YES is set. Without confirmation
 * it only verifies and prints a summary (exit code 2).
 * Stop the app (or expect it to overwrite from memory) while restoring to
 * a live database; afterwards restart it so it reloads the restored state.
 */
const fs = require('fs');
const path = require('path');
const { unpackBackup, countsOf, pgSsl } = require('./backup-lib');

const DDL = `
    CREATE TABLE IF NOT EXISTS app_state (
        id INTEGER PRIMARY KEY,
        version BIGINT NOT NULL,
        state JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_by TEXT
    );
    CREATE TABLE IF NOT EXISTS state_history (
        id BIGSERIAL PRIMARY KEY,
        version BIGINT NOT NULL,
        action TEXT,
        state JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS report_imports (
        import_key TEXT PRIMARY KEY,
        report_type TEXT NOT NULL,
        file_name TEXT,
        report_dates JSONB NOT NULL DEFAULT '[]'::jsonb,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        imported_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS report_records (
        id BIGSERIAL PRIMARY KEY,
        import_key TEXT NOT NULL REFERENCES report_imports(import_key) ON DELETE CASCADE,
        instructor_id TEXT NOT NULL,
        instructor_name TEXT,
        report_date TEXT,
        slot INTEGER,
        session_time TEXT,
        student_id TEXT,
        student_name TEXT,
        course TEXT,
        raw JSONB NOT NULL DEFAULT '{}'::jsonb
    );`;

async function restoreToDatabase(connectionString, payload) {
    const { Pool } = require('pg');
    const pool = new Pool({ connectionString, ssl: pgSsl(connectionString), max: 1 });
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query(DDL);
        const current = await client.query('SELECT version FROM app_state WHERE id = 1');
        const currentVersion = current.rows.length ? Number(current.rows[0].version) : 0;
        // Bump past the live version so stale clients/saves cannot win and
        // the restored state is unambiguously the newest.
        const state = JSON.parse(JSON.stringify(payload.state));
        state.version = Math.max(Number(state.version) || 0, currentVersion) + 1;
        state.updatedAt = new Date().toISOString();
        state.lastUpdatedBy = 'restore-backup';
        await client.query(
            `INSERT INTO app_state (id, version, state, updated_at, updated_by)
             VALUES (1, $1, $2::jsonb, now(), 'restore-backup')
             ON CONFLICT (id) DO UPDATE
             SET version = EXCLUDED.version, state = EXCLUDED.state,
                 updated_at = now(), updated_by = EXCLUDED.updated_by`,
            [state.version, JSON.stringify(state)]);
        await client.query(
            'INSERT INTO state_history (version, action, state) VALUES ($1, $2, $3::jsonb)',
            [state.version, 'restore-backup', JSON.stringify(state)]);

        if (Array.isArray(payload.reportImports) && payload.reportImports.length) {
            await client.query('DELETE FROM report_records');
            await client.query('DELETE FROM report_imports');
            for (const imp of payload.reportImports) {
                await client.query(
                    `INSERT INTO report_imports
                     (import_key, report_type, file_name, report_dates, metadata, imported_at)
                     VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6)`,
                    [imp.import_key, imp.report_type, imp.file_name || '',
                     JSON.stringify(imp.report_dates || []),
                     JSON.stringify(imp.metadata || {}),
                     imp.imported_at || new Date().toISOString()]);
            }
            for (const r of payload.reportRecords || []) {
                await client.query(
                    `INSERT INTO report_records
                     (import_key, instructor_id, instructor_name, report_date, slot,
                      session_time, student_id, student_name, course, raw)
                     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)`,
                    [r.import_key, r.instructor_id, r.instructor_name || null,
                     r.report_date || null, r.slot || null, r.session_time || null,
                     r.student_id || null, r.student_name || null, r.course || null,
                     JSON.stringify(r.raw || {})]);
            }
        }
        await client.query('COMMIT');
        return state.version;
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
        await pool.end().catch(() => {});
    }
}

function restoreToFile(file, payload) {
    fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    const tmp = file + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(payload.state, null, 2) + '\n');
    fs.renameSync(tmp, file);
}

async function main() {
    const args = process.argv.slice(2);
    const confirm = args.includes('--confirm') || process.env.RESTORE_CONFIRM === 'YES';
    const verifyOnly = args.includes('--verify-only');
    const file = args.find(a => !a.startsWith('--')) || process.env.BACKUP_FILE;
    if (!file) {
        console.error('Usage: node scripts/restore-state.js <backup-file> [--confirm] [--verify-only]');
        process.exit(1);
    }
    const manifestPath = process.env.BACKUP_MANIFEST || file + '.manifest.json';
    if (!fs.existsSync(manifestPath)) {
        console.error(`Manifest not found: ${manifestPath} (required for checksum verification).`);
        process.exit(1);
    }
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const payload = unpackBackup(
        fs.readFileSync(file), manifest, process.env.BACKUP_ENCRYPTION_KEY || '');
    console.log(`Backup verified: created ${payload.createdAt} from ${payload.source}, ` +
        `counts ${JSON.stringify(countsOf(payload))}`);

    if (verifyOnly) {
        console.log('Verify-only: nothing written.');
        return;
    }
    if (!confirm) {
        console.error('Refusing to overwrite current state without explicit confirmation. ' +
            'Re-run with --confirm (or RESTORE_CONFIRM=YES).');
        process.exit(2);
    }
    if (process.env.RESTORE_DATABASE_URL) {
        const version = await restoreToDatabase(process.env.RESTORE_DATABASE_URL, payload);
        console.log(`Restored to database as state version ${version}. Restart the app to reload it.`);
    } else if (process.env.RESTORE_STATE_FILE) {
        restoreToFile(process.env.RESTORE_STATE_FILE, payload);
        console.log(`Restored state file: ${process.env.RESTORE_STATE_FILE}. Restart the app to reload it.`);
    } else {
        console.error('No restore target: set RESTORE_DATABASE_URL or RESTORE_STATE_FILE.');
        process.exit(1);
    }
}

main().catch(err => {
    console.error('Restore failed:', err.message);
    process.exit(1);
});
