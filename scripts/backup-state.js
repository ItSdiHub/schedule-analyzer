'use strict';
/**
 * Export the application state to a dated, checksummed backup file.
 *
 * Source (first one configured wins), secrets from environment only:
 *   DATABASE_URL                      read app_state (+ report_imports /
 *                                     report_records) directly from Neon
 *   BACKUP_API_URL + APP_USERNAME     sign in via /api/auth/login, then
 *     + APP_PASSWORD                  GET /api/state (state only, no records)
 *   BACKUP_STATE_FILE                 local JSON state file (e.g. a copy of
 *                                     data/app-state.json)
 *
 * Output:
 *   BACKUP_DIR (default ./backups)/state-<UTC timestamp>.json.gz[.enc]
 *   plus a `<file>.manifest.json` sidecar with SHA-256 checksums + counts.
 *   BACKUP_ENCRYPTION_KEY (optional passphrase) enables AES-256-GCM.
 *
 * Exit codes: 0 ok, 1 error, 3 no source configured (so scheduled jobs can
 * skip quietly instead of failing loudly before secrets are wired up).
 */
const fs = require('fs');
const path = require('path');
const { FORMAT, FORMAT_VERSION, packBackup, pgSsl } = require('./backup-lib');

async function readFromDatabase(connectionString) {
    const { Pool } = require('pg');
    const pool = new Pool({ connectionString, ssl: pgSsl(connectionString), max: 1 });
    try {
        const stateRes = await pool.query('SELECT state FROM app_state WHERE id = 1');
        if (!stateRes.rows.length) {
            throw new Error('app_state has no row id=1; nothing to back up.');
        }
        let reportImports = [];
        let reportRecords = [];
        try {
            reportImports = (await pool.query(
                'SELECT import_key, report_type, file_name, report_dates, metadata, imported_at ' +
                'FROM report_imports ORDER BY import_key')).rows;
            reportRecords = (await pool.query(
                'SELECT import_key, instructor_id, instructor_name, report_date, slot, ' +
                'session_time, student_id, student_name, course, raw ' +
                'FROM report_records ORDER BY id')).rows;
        } catch (err) {
            if (err.code !== '42P01') throw err; // tables absent: state-only backup
        }
        return { state: stateRes.rows[0].state, reportImports, reportRecords };
    } finally {
        await pool.end().catch(() => {});
    }
}

async function readFromApi(baseUrl, username, password) {
    const base = baseUrl.replace(/\/+$/, '');
    const login = await fetch(base + '/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-SDI-Request': '1' },
        body: JSON.stringify({ username: username || '', password: password || '' })
    });
    if (!login.ok) {
        throw new Error(`POST /api/auth/login failed with HTTP ${login.status}.`);
    }
    await login.text();
    const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
    const res = await fetch(base + '/api/state', { headers: { Cookie: cookie } });
    if (!res.ok) {
        throw new Error(`GET /api/state failed with HTTP ${res.status}.`);
    }
    const body = await res.json();
    const state = body && body.state && typeof body.state === 'object' ? body.state : body;
    if (!state || typeof state !== 'object') {
        throw new Error('API response did not contain a state object.');
    }
    return { state, reportImports: [], reportRecords: [] };
}

function readFromFile(file) {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    const state = parsed && parsed.state && typeof parsed.state === 'object'
        ? parsed.state : parsed;
    if (!state || typeof state !== 'object') {
        throw new Error('State file did not contain a state object.');
    }
    return { state, reportImports: [], reportRecords: [] };
}

async function main() {
    let source = null;
    let data = null;
    if (process.env.DATABASE_URL) {
        source = 'database';
        data = await readFromDatabase(process.env.DATABASE_URL);
    } else if (process.env.BACKUP_API_URL) {
        source = 'api';
        data = await readFromApi(
            process.env.BACKUP_API_URL,
            process.env.APP_USERNAME,
            process.env.APP_PASSWORD);
    } else if (process.env.BACKUP_STATE_FILE) {
        source = 'file';
        data = readFromFile(process.env.BACKUP_STATE_FILE);
    } else {
        console.error('No backup source configured: set DATABASE_URL, or ' +
            'BACKUP_API_URL (+ APP_USERNAME/APP_PASSWORD), or BACKUP_STATE_FILE.');
        process.exit(3);
    }

    const createdAt = new Date().toISOString();
    const payload = {
        format: FORMAT,
        version: FORMAT_VERSION,
        createdAt,
        source,
        state: data.state,
        reportImports: data.reportImports,
        reportRecords: data.reportRecords
    };
    const encryptionKey = process.env.BACKUP_ENCRYPTION_KEY || '';
    const { fileBuffer, manifest } = packBackup(payload, encryptionKey);

    const outDir = process.env.BACKUP_DIR || path.join(process.cwd(), 'backups');
    fs.mkdirSync(outDir, { recursive: true });
    const stamp = createdAt.replace(/[-:]/g, '').replace(/\..+$/, 'Z');
    const fileName = `state-${stamp}.json.gz${manifest.encrypted ? '.enc' : ''}`;
    const filePath = path.join(outDir, fileName);
    fs.writeFileSync(filePath, fileBuffer);
    fs.writeFileSync(filePath + '.manifest.json',
        JSON.stringify({ file: fileName, ...manifest }, null, 2) + '\n');

    console.log(`Backup written: ${filePath} (${manifest.fileBytes} bytes, ` +
        `source=${source}, encrypted=${manifest.encrypted})`);
    console.log(`Counts: ${JSON.stringify(manifest.counts)}`);
    console.log(`SHA-256: ${manifest.sha256File}`);
}

main().catch(err => {
    console.error('Backup failed:', err.message);
    process.exit(1);
});
