/**
 * Optional Neon PostgreSQL persistence.
 * Without DATABASE_URL the app keeps using data/app-state.json only.
 * With DATABASE_URL, Neon is the online source of truth and the JSON file
 * remains a local fallback/cache.
 *
 * Reliability contract (2026-12-24 hardening):
 * - queueSaveState() resolves only after the Neon transaction commits, with
 *   { saved: true } or { saved: false, reason } — never a silent failure.
 * - Startup connection retries with exponential backoff; if Neon is still
 *   unreachable the app runs degraded (visible in /healthz and the log) and
 *   a background loop keeps retrying until the database returns, then calls
 *   the reconnect handler so in-memory state is re-saved / reconciled.
 * - state_history keeps snapshots only for substantial changes (upload /
 *   wipe / reset / file or structure change), capped at HISTORY_LIMIT rows.
 * - report_records / report_imports are kept (one current import per report
 *   type, rewritten only when content changes): they are the per-record
 *   recovery/audit source if app_state is ever corrupted. Recovery sketch:
 *   SELECT raw FROM report_records WHERE import_key IN
 *     (SELECT import_key FROM report_imports WHERE report_type = 'DAY_PLAN');
 *   then rebuild dayPlan/freeSlots from those raw rows.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function loadDotEnv() {
    const envPath = path.join(__dirname, '.env');
    if (!fs.existsSync(envPath)) return;
    fs.readFileSync(envPath, 'utf8').split(/\r?\n/).forEach(line => {
        const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
        if (!m || process.env[m[1]]) return;
        process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
    });
}
loadDotEnv();

function logEvent(event, fields = {}) {
    console.log(JSON.stringify({ ts: new Date().toISOString(), event, ...fields }));
}

const HISTORY_LIMIT = 50;
const SAVE_MAX_ATTEMPTS = 3;

let pool = null;
let enabled = false; // configured AND currently connected
let lastError = null;
let lastErrorAt = null;
let lastSaveAt = null;
let saveQueue = Promise.resolve();
let saveGeneration = 0; // يزداد عند تصفير القاعدة حتى لا تُعيد الحفظات المعلّقة بيانات ما قبل المسح
let connectingPromise = null;
let reconnectTimer = null;
let reconnectHandler = null;
let lastReportFingerprint = null;
let lastHistoryFingerprint = null;

function isConfigured() {
    return !!process.env.DATABASE_URL;
}

function setReconnectHandler(handler) {
    reconnectHandler = handler;
}

function connectAttempts() {
    const n = parseInt(process.env.SDI_DB_CONNECT_ATTEMPTS || '4', 10);
    return Number.isFinite(n) && n > 0 ? n : 4;
}

function retryBaseDelayMs() {
    const n = parseInt(process.env.SDI_DB_RETRY_DELAY_MS || '400', 10);
    return Number.isFinite(n) && n >= 0 ? n : 400;
}

function reconnectIntervalMs() {
    const n = parseInt(process.env.SDI_DB_RECONNECT_MS || '30000', 10);
    return Number.isFinite(n) && n >= 1000 ? n : 30000;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function connectOnce(connectionString) {
    const { Pool } = require('pg');
    const candidate = new Pool({
        connectionString,
        ssl: /sslmode=disable/i.test(connectionString) ? false : { rejectUnauthorized: false },
        max: 5,
        connectionTimeoutMillis: 5000,
        query_timeout: 15000,
        idleTimeoutMillis: 30000
    });
    candidate.on('error', err => {
        // Idle-client errors (e.g. Neon scale-to-zero) do not by themselves
        // mean the pool is dead; record and let saves/probes decide.
        lastError = err.message;
        lastErrorAt = new Date().toISOString();
        logEvent('db_pool_error', { message: err.message });
    });
    try {
        await candidate.query(`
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
            );
            CREATE INDEX IF NOT EXISTS report_records_lookup
                ON report_records (instructor_id, report_date, slot);
            CREATE TABLE IF NOT EXISTS app_users (
                username TEXT PRIMARY KEY,
                password_hash TEXT NOT NULL,
                role TEXT NOT NULL CHECK (role IN ('admin', 'editor', 'viewer')),
                disabled BOOLEAN NOT NULL DEFAULT false,
                created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
            );
            CREATE TABLE IF NOT EXISTS app_sessions (
                token_hash TEXT PRIMARY KEY,
                username TEXT NOT NULL REFERENCES app_users(username) ON DELETE CASCADE,
                expires_at TIMESTAMPTZ NOT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT now()
            );
            CREATE INDEX IF NOT EXISTS app_sessions_username
                ON app_sessions (username);
        `);
        const result = await candidate.query('SELECT state FROM app_state WHERE id = 1');
        return { pool: candidate, state: result.rows[0]?.state || null };
    } catch (err) {
        await candidate.end().catch(() => {});
        throw err;
    }
}

function scheduleReconnect() {
    if (!isConfigured() || reconnectTimer) return;
    reconnectTimer = setTimeout(async () => {
        reconnectTimer = null;
        const state = await initDatabase({ background: true });
        if (enabled) {
            logEvent('db_reconnected');
            if (reconnectHandler) {
                try { await reconnectHandler(state); }
                catch (err) { logEvent('db_reconnect_handler_error', { message: err.message }); }
            }
        } else {
            scheduleReconnect();
        }
    }, reconnectIntervalMs());
    if (reconnectTimer.unref) reconnectTimer.unref();
}

async function initDatabase(options = {}) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
        if (!options.background) logEvent('db_not_configured', { mode: 'local-json' });
        return null;
    }
    if (enabled && pool) {
        try {
            const result = await pool.query('SELECT state FROM app_state WHERE id = 1');
            return result.rows[0]?.state || null;
        } catch (err) {
            enabled = false;
            lastError = err.message;
            lastErrorAt = new Date().toISOString();
            const dead = pool;
            pool = null;
            await dead.end().catch(() => {});
            // fall through to reconnect attempts below
        }
    }
    if (connectingPromise) return connectingPromise;

    connectingPromise = (async () => {
        const attempts = connectAttempts();
        const base = retryBaseDelayMs();
        let lastErr = null;
        for (let attempt = 1; attempt <= attempts; attempt++) {
            try {
                const { pool: newPool, state } = await connectOnce(connectionString);
                pool = newPool;
                enabled = true;
                lastError = null;
                lastErrorAt = null;
                logEvent('db_connected', { attempt });
                return state;
            } catch (err) {
                lastErr = err;
                lastError = err.message;
                lastErrorAt = new Date().toISOString();
                logEvent('db_connect_failed', { attempt, attempts, message: err.message });
                if (attempt < attempts) {
                    const delay = base * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 100);
                    await sleep(delay);
                }
            }
        }
        enabled = false;
        logEvent('db_degraded', {
            message: 'Neon unreachable after retries; running on local JSON + memory, background reconnect active',
            lastError: lastErr && lastErr.message
        });
        scheduleReconnect();
        return null;
    })();

    try {
        return await connectingPromise;
    } finally {
        connectingPromise = null;
    }
}

function importKey(type, fileName, dates, payload) {
    const hash = crypto.createHash('sha256')
        .update(JSON.stringify(payload || {}))
        .digest('hex').slice(0, 16);
    return `${type}|${fileName || ''}|${(dates || []).join(',')}|${hash}`;
}

async function saveReportRecords(client, state) {
    const imports = [];
    if (state.dayPlan?.instructors?.length) {
        const records = [];
        state.dayPlan.instructors.forEach(plan => {
            (plan.sessions || []).forEach(s => records.push({
                instructorId: plan.instructorId, instructorName: plan.instructorName,
                date: plan.date || state.dayPlan.date, slot: s.slot, time: s.time,
                studentId: s.studentId, studentName: s.studentName, course: s.course, raw: s
            }));
        });
        imports.push({
            type: 'DAY_PLAN', fileName: state.dayPlanFileName || state.dayPlan.fileName,
            dates: state.dayPlan.dates || [state.dayPlan.date].filter(Boolean), records
        });
    }
    if (state.freeSlots?.records?.length) {
        imports.push({
            type: 'FREE_SLOTS', fileName: state.freeSlotsFileName || state.freeSlots.fileName,
            dates: state.freeSlots.dates || [],
            records: state.freeSlots.records.map(r => ({ ...r, raw: r }))
        });
    }

    // أنواع لم تعد موجودة في الحالة: احذف استيراداتها حتى لا تبقى سجلات قديمة
    const presentTypes = imports.map(i => i.type);
    for (const type of ['DAY_PLAN', 'FREE_SLOTS']) {
        if (!presentTypes.includes(type)) {
            await client.query('DELETE FROM report_imports WHERE report_type = $1', [type]);
        }
    }

    for (const item of imports) {
        const key = importKey(item.type, item.fileName, item.dates, item.records);
        const existing = await client.query(
            'SELECT import_key FROM report_imports WHERE import_key = $1', [key]
        );
        if (existing.rows && existing.rows.length > 0) {
            // نفس المحتوى تمامًا: لا إعادة كتابة للسجلات، فقط تحديث الوقت
            // وحذف أي استيرادات أقدم متراكمة لنفس النوع.
            await client.query(
                'UPDATE report_imports SET imported_at = now() WHERE import_key = $1', [key]
            );
            await client.query(
                'DELETE FROM report_imports WHERE report_type = $1 AND import_key <> $2',
                [item.type, key]
            );
            continue;
        }
        // محتوى جديد: استيراد واحد حالي لكل نوع — حذف القديم (cascade لسجلاته)
        await client.query('DELETE FROM report_imports WHERE report_type = $1', [item.type]);
        await client.query(
            `INSERT INTO report_imports (import_key, report_type, file_name, report_dates, metadata)
             VALUES ($1,$2,$3,$4::jsonb,$5::jsonb)`,
            [key, item.type, item.fileName || '', JSON.stringify(item.dates), JSON.stringify({ records: item.records.length })]
        );
        for (const r of item.records) {
            await client.query(
                `INSERT INTO report_records
                 (import_key, instructor_id, instructor_name, report_date, slot, session_time, student_id, student_name, course, raw)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
                [key, String(r.instructorId || ''), r.instructorName || '', r.date || '',
                 r.slot || null, r.time || '', r.studentId || '', r.studentName || '',
                 r.course || '', JSON.stringify(r.raw || r)]
            );
        }
    }
}

// بصمة التغيّر الجوهري: ملفات/بنية التقارير لا كل تعديل صغير
function historyFingerprint(state) {
    return crypto.createHash('sha256').update(JSON.stringify({
        wiped: !!state.wiped,
        instructors: Array.isArray(state.instructors) ? state.instructors.length : 0,
        activeFileName: state.activeFileName || '',
        activeFileTime: state.activeFileTime || '',
        dayPlanFileName: state.dayPlanFileName || '',
        dayPlanFileTime: state.dayPlanFileTime || '',
        dayPlanDates: state.dayPlan?.dates || (state.dayPlan?.date ? [state.dayPlan.date] : []),
        freeSlotsFileName: state.freeSlotsFileName || '',
        freeSlotsFileTime: state.freeSlotsFileTime || '',
        freeSlotsDates: state.freeSlots?.dates || []
    })).digest('hex');
}

const SUBSTANTIAL_ACTION = /رفع|مسح|تصفير|استعادة|upload|wipe|reset|seed|import/i;

function reportFingerprint(state) {
    return crypto.createHash('sha256').update(JSON.stringify({
        dayPlan: state.dayPlan || null,
        dayPlanFileName: state.dayPlanFileName || '',
        freeSlots: state.freeSlots || null,
        freeSlotsFileName: state.freeSlotsFileName || ''
    })).digest('hex');
}

async function attemptSaveState(snapshot, action, generation) {
    if (generation !== saveGeneration) return { saved: true, superseded: true };
    if (!enabled || !pool) {
        scheduleReconnect();
        return { saved: false, reason: 'database-unavailable' };
    }
    const histFp = historyFingerprint(snapshot);
    const takeSnapshot = SUBSTANTIAL_ACTION.test(action || '') || histFp !== lastHistoryFingerprint;
    const reportFp = reportFingerprint(snapshot);
    const reportsChanged = reportFp !== lastReportFingerprint;

    let lastErr = null;
    for (let attempt = 1; attempt <= SAVE_MAX_ATTEMPTS; attempt++) {
        if (generation !== saveGeneration) return { saved: true, superseded: true };
        let client = null;
        try {
            client = await pool.connect();
            await client.query('BEGIN');
            await client.query(
                `INSERT INTO app_state (id, version, state, updated_at, updated_by)
                 VALUES (1,$1,$2::jsonb,now(),$3)
                 ON CONFLICT (id) DO UPDATE
                 SET version = EXCLUDED.version, state = EXCLUDED.state,
                     updated_at = now(), updated_by = EXCLUDED.updated_by
                 WHERE EXCLUDED.version >= app_state.version`,
                [snapshot.version || 1, JSON.stringify(snapshot), snapshot.lastUpdatedBy || '']
            );
            if (takeSnapshot) {
                await client.query(
                    'INSERT INTO state_history (version, action, state) VALUES ($1,$2,$3::jsonb)',
                    [snapshot.version || 1, action || '', JSON.stringify(snapshot)]
                );
                await client.query(
                    `DELETE FROM state_history WHERE id IN
                     (SELECT id FROM state_history ORDER BY id DESC OFFSET $1)`,
                    [HISTORY_LIMIT]
                );
            }
            if (reportsChanged) await saveReportRecords(client, snapshot);
            await client.query('COMMIT');
            lastError = null;
            lastErrorAt = null;
            lastSaveAt = new Date().toISOString();
            if (takeSnapshot) lastHistoryFingerprint = histFp;
            if (reportsChanged) lastReportFingerprint = reportFp;
            return { saved: true };
        } catch (err) {
            lastErr = err;
            if (client) await client.query('ROLLBACK').catch(() => {});
            lastError = err.message;
            lastErrorAt = new Date().toISOString();
            logEvent('db_save_attempt_failed', { attempt, attempts: SAVE_MAX_ATTEMPTS, message: err.message });
            if (attempt < SAVE_MAX_ATTEMPTS) await sleep(250 * attempt);
        } finally {
            if (client) client.release();
        }
    }
    logEvent('db_save_failed', { message: lastErr && lastErr.message });
    // القاعدة ربما انقطعت: تحقق/أعد الاتصال في الخلفية حتى تعود وحدها
    scheduleReconnectProbe();
    return { saved: false, reason: 'database-save-failed' };
}

let probeTimer = null;
function scheduleReconnectProbe() {
    if (!isConfigured() || probeTimer) return;
    probeTimer = setTimeout(async () => {
        probeTimer = null;
        if (!pool) { scheduleReconnect(); return; }
        try {
            await pool.query('SELECT 1');
            enabled = true;
            lastError = null;
            lastErrorAt = null;
            logEvent('db_reconnected', { via: 'probe' });
            if (reconnectHandler) {
                const result = await pool.query('SELECT state FROM app_state WHERE id = 1').catch(() => null);
                try { await reconnectHandler(result?.rows[0]?.state || null); }
                catch (err) { logEvent('db_reconnect_handler_error', { message: err.message }); }
            }
        } catch (err) {
            enabled = false;
            lastError = err.message;
            lastErrorAt = new Date().toISOString();
            const dead = pool;
            pool = null;
            if (dead) await dead.end().catch(() => {});
            logEvent('db_degraded', { message: 'probe failed; background reconnect active', lastError: err.message });
            scheduleReconnect();
        }
    }, reconnectIntervalMs());
    if (probeTimer.unref) probeTimer.unref();
}

/**
 * Queue a save; resolves after Neon commits (or finally fails).
 * Not configured -> { saved: true, persisted: 'local' } (JSON file is the store).
 * Configured but disconnected -> { saved: false, reason: 'database-unavailable' }.
 */
function queueSaveState(state, action = '') {
    if (!isConfigured() && !enabled) return Promise.resolve({ saved: true, persisted: 'local' });
    const snapshot = JSON.parse(JSON.stringify(state));
    const generation = saveGeneration;
    const result = saveQueue.then(() => attemptSaveState(snapshot, action, generation));
    // الطابور نفسه لا ينكسر أبدًا برفض؛ النتيجة تصل لصاحبها فقط
    saveQueue = result.catch(() => ({ saved: false, reason: 'database-save-failed' }));
    return result;
}

/**
 * مسح جميع البيانات وتصفير القاعدة: حذف سجلات التقارير والاستيرادات وسجل
 * الحالات، وإعادة app_state إلى الحالة الفارغة. يُسلسل مع طابور الحفظ
 * ويُلغي أي حفظات معلّقة سابقة للمسح عبر عدّاد الجيل.
 */
function clearDatabase(emptyState, action = '', poolOverride = null) {
    const activePool = poolOverride || pool;
    if (!isConfigured() && !poolOverride) {
        return Promise.resolve({ cleared: false, reason: 'database-not-configured' });
    }
    if (!activePool || (!enabled && !poolOverride)) {
        scheduleReconnect();
        return Promise.resolve({ cleared: false, reason: 'database-unavailable' });
    }
    saveGeneration += 1;
    lastReportFingerprint = null;
    lastHistoryFingerprint = null;
    const snapshot = JSON.parse(JSON.stringify(emptyState));
    const result = saveQueue.then(async () => {
        let client = null;
        try {
            client = await activePool.connect();
            await client.query('BEGIN');
            await client.query('DELETE FROM report_records');
            await client.query('DELETE FROM report_imports');
            await client.query('DELETE FROM state_history');
            await client.query(
                `INSERT INTO app_state (id, version, state, updated_at, updated_by)
                 VALUES (1,$1,$2::jsonb,now(),$3)
                 ON CONFLICT (id) DO UPDATE
                 SET version = EXCLUDED.version, state = EXCLUDED.state,
                     updated_at = now(), updated_by = EXCLUDED.updated_by`,
                [snapshot.version || 1, JSON.stringify(snapshot), action || snapshot.lastUpdatedBy || '']
            );
            await client.query('COMMIT');
            lastError = null;
            lastErrorAt = null;
            lastSaveAt = new Date().toISOString();
            logEvent('db_wiped');
            return { cleared: true };
        } catch (err) {
            if (client) await client.query('ROLLBACK').catch(() => {});
            lastError = err.message;
            lastErrorAt = new Date().toISOString();
            logEvent('db_wipe_failed', { message: err.message });
            scheduleReconnectProbe();
            return { cleared: false, reason: 'database-clear-failed' };
        } finally {
            if (client) client.release();
        }
    });
    saveQueue = result.catch(() => ({ cleared: false, reason: 'database-clear-failed' }));
    return result;
}

function flushSaveQueue(timeoutMs = 8000) {
    return Promise.race([
        saveQueue.then(() => true),
        sleep(timeoutMs).then(() => false)
    ]);
}

async function closeDatabase() {
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    if (probeTimer) { clearTimeout(probeTimer); probeTimer = null; }
    if (pool) {
        const p = pool;
        pool = null;
        enabled = false;
        await p.end().catch(() => {});
    }
}

function databaseStatus() {
    return {
        configured: isConfigured(),
        connected: enabled,
        provider: isConfigured() ? 'Neon PostgreSQL' : 'Local JSON',
        lastError,
        lastErrorAt,
        lastSaveAt,
        saveHealthy: !lastError
    };
}

// استعلام عام لوحدة المصادقة (auth.js) عبر نفس الـpool؛ يرمي عند انقطاع
// القاعدة حتى يرد الخادم 503 بدل قبول دخول بلا تحقق.
async function query(text, params) {
    if (!pool || !enabled) throw new Error('database-not-connected');
    return pool.query(text, params);
}

module.exports = {
    initDatabase, queueSaveState, clearDatabase, databaseStatus, query,
    setReconnectHandler, flushSaveQueue, closeDatabase,
    // للاختبارات فقط: حقن pool وهمي وفحص منطق السجلات دون قاعدة حقيقية
    _internals: {
        saveReportRecords, importKey, historyFingerprint, HISTORY_LIMIT,
        setPoolForTests(mockPool) {
            pool = mockPool;
            enabled = !!mockPool;
            lastReportFingerprint = null;
            lastHistoryFingerprint = null;
        }
    }
};
