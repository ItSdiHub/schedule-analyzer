/**
 * Optional Neon PostgreSQL persistence.
 * Without DATABASE_URL the app keeps using data/app-state.json only.
 * With DATABASE_URL, Neon is the online source of truth and the JSON file
 * remains a local fallback/cache.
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

let pool = null;
let enabled = false;
let lastError = null;
let lastErrorAt = null;
let lastSaveAt = null;
let saveQueue = Promise.resolve();
let saveGeneration = 0; // يزداد عند تصفير القاعدة حتى لا تُعيد الحفظات المعلّقة بيانات ما قبل المسح

async function initDatabase() {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
        console.log('[SDI DB] DATABASE_URL not set; using local JSON state only.');
        return null;
    }
    try {
        const { Pool } = require('pg');
        pool = new Pool({
            connectionString,
            ssl: /sslmode=disable/i.test(connectionString) ? false : { rejectUnauthorized: false },
            max: 5
        });
        await pool.query(`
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
        `);
        enabled = true;
        const result = await pool.query('SELECT state FROM app_state WHERE id = 1');
        console.log('[SDI DB] Neon PostgreSQL connected.');
        return result.rows[0]?.state || null;
    } catch (err) {
        lastError = err.message;
        lastErrorAt = new Date().toISOString();
        enabled = false;
        console.error('[SDI DB] Neon connection failed; falling back to local JSON:', err.message);
        return null;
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

const SAVE_MAX_ATTEMPTS = 3;

async function attemptSaveState(snapshot, action, generation) {
    let lastErr = null;
    for (let attempt = 1; attempt <= SAVE_MAX_ATTEMPTS; attempt++) {
        if (generation !== saveGeneration) return; // حفظ معلّق من قبل تصفير القاعدة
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
            await client.query(
                'INSERT INTO state_history (version, action, state) VALUES ($1,$2,$3::jsonb)',
                [snapshot.version || 1, action || '', JSON.stringify(snapshot)]
            );
            await client.query(
                `DELETE FROM state_history WHERE id IN
                 (SELECT id FROM state_history ORDER BY id DESC OFFSET 200)`
            );
            await saveReportRecords(client, snapshot);
            await client.query('COMMIT');
            lastError = null;
            lastErrorAt = null;
            lastSaveAt = new Date().toISOString();
            return;
        } catch (err) {
            lastErr = err;
            if (client) await client.query('ROLLBACK').catch(() => {});
            lastError = err.message;
            lastErrorAt = new Date().toISOString();
            console.error(`[SDI DB] Save attempt ${attempt}/${SAVE_MAX_ATTEMPTS} failed:`, err.message);
            if (attempt < SAVE_MAX_ATTEMPTS) {
                await new Promise(r => setTimeout(r, 250 * attempt));
            }
        } finally {
            if (client) client.release();
        }
    }
    console.error('[SDI DB] Save failed after retries; local JSON fallback remains available:', lastErr && lastErr.message);
}

function queueSaveState(state, action = '') {
    if (!enabled || !pool) return Promise.resolve();
    const snapshot = JSON.parse(JSON.stringify(state));
    const generation = saveGeneration;
    saveQueue = saveQueue.then(() => attemptSaveState(snapshot, action, generation));
    return saveQueue;
}

/**
 * مسح جميع البيانات وتصفير القاعدة: حذف سجلات التقارير والاستيرادات وسجل
 * الحالات، وإعادة app_state إلى الحالة الفارغة. يُسلسل مع طابور الحفظ
 * ويُلغي أي حفظات معلّقة سابقة للمسح عبر عدّاد الجيل.
 */
function clearDatabase(emptyState, action = '', poolOverride = null) {
    const activePool = poolOverride || pool;
    if (!activePool || (!enabled && !poolOverride)) {
        return Promise.resolve({ cleared: false, reason: 'database-not-enabled' });
    }
    saveGeneration += 1;
    const snapshot = JSON.parse(JSON.stringify(emptyState));
    saveQueue = saveQueue.then(async () => {
        const client = await activePool.connect();
        try {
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
            return { cleared: true };
        } catch (err) {
            await client.query('ROLLBACK').catch(() => {});
            lastError = err.message;
            lastErrorAt = new Date().toISOString();
            console.error('[SDI DB] Database wipe failed:', err.message);
            return { cleared: false, reason: err.message };
        } finally {
            client.release();
        }
    });
    return saveQueue;
}

function databaseStatus() {
    return {
        configured: !!process.env.DATABASE_URL,
        connected: enabled,
        provider: process.env.DATABASE_URL ? 'Neon PostgreSQL' : 'Local JSON',
        lastError,
        lastErrorAt,
        lastSaveAt,
        saveHealthy: !lastError
    };
}

module.exports = {
    initDatabase, queueSaveState, clearDatabase, databaseStatus,
    // للاختبارات فقط: حقن pool وهمي وفحص منطق السجلات دون قاعدة حقيقية
    _internals: {
        saveReportRecords, importKey,
        setPoolForTests(mockPool) { pool = mockPool; enabled = !!mockPool; }
    }
};
