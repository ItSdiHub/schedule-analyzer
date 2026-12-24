/**
 * اختبارات إصلاحات فحص 2026-12-22 (الخادم وقاعدة البيانات):
 * 1) رفض الحفظ بنسخة أقدم (كتابة متزامنة) وقبول النسخة المساوية.
 * 2) حد حجم الجسم 413 والتحقق من بنية الحالة 400.
 * 3) مزامنة بلا رقم نسخة بعد المسح تُرفض، وبنسخة حالية تُقبل.
 * 4) منع تراكم report_records: استيراد واحد حالي لكل نوع، وتخطي إعادة
 *    كتابة السجلات عند تطابق المحتوى.
 * 5) إعادة محاولة حفظ Neon عند فشل عابر وإظهار آخر خطأ.
 * 10) حد محاولات الدخول الفاشلة 429 وCORS لنفس الأصل فقط.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const PASSWORD = 'audit-test-password';
let AUTH_COOKIE = '';
async function login(port) {
    const res = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}` },
        body: JSON.stringify({ username: 'admin', password: PASSWORD })
    });
    assert.strictEqual(res.status, 200, 'seeded admin login must succeed');
    await res.text();
    AUTH_COOKIE = (res.headers.get('set-cookie') || '').split(';')[0];
    assert.ok(AUTH_COOKIE.startsWith('sdi_session='), 'session cookie issued');
}

function startServer(port, stateFile) {
    const env = { ...process.env, PORT: String(port), SDI_STATE_FILE: stateFile, DATABASE_URL: '', APP_PASSWORD: PASSWORD, APP_USERNAME: 'admin' };
    const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('server start timeout')), 15000);
        child.stdout.on('data', d => {
            if (String(d).includes('يعمل بنجاح')) { clearTimeout(timer); resolve(child); }
        });
        child.stderr.on('data', d => process.stderr.write(d));
        child.on('exit', code => { clearTimeout(timer); reject(new Error('server exited ' + code)); });
    });
}

async function req(port, method, urlPath, body, headers = {}) {
    const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
        method,
        headers: { 'Content-Type': 'application/json', Cookie: AUTH_COOKIE, 'X-SDI-Request': '1', ...headers },
        body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body))
    });
    return { status: res.status, headers: res.headers, json: await res.json().catch(() => ({})) };
}

const inst = id => ({ id, name: 'Instructor ' + id, occupied: 0, capacity: 10 });

async function testServer() {
    const port = 5423;
    const stateFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sdi-audit-')), 'app-state.json');
    const server = await startServer(port, stateFile);
    try {
        await login(port);
        // الحالة الأولية ونسختها
        let r = await req(port, 'GET', '/api/state');
        assert.strictEqual(r.status, 200);
        const v0 = r.json.version;

        // 1) حفظ بنسخة مساوية ينجح ويرجع نسخة جديدة
        r = await req(port, 'POST', '/api/state', { instructors: [inst('100001')], version: v0 });
        assert.strictEqual(r.status, 200, 'equal-version save must succeed');
        const v1 = r.json.version;
        assert.strictEqual(v1, v0 + 1);

        // حفظ ثانٍ بنفس النسخة القديمة (مستخدم آخر متزامن) يُرفض ولا يمسح الأول
        r = await req(port, 'POST', '/api/state', { instructors: [inst('200002')], version: v0 });
        assert.strictEqual(r.status, 409, 'stale-version save must be rejected');
        assert.strictEqual(r.json.error, 'stale-state-version');
        r = await req(port, 'GET', '/api/state');
        assert.deepStrictEqual(r.json.instructors.map(i => i.id), ['100001'], 'newer save must survive');

        // حفظ بالنسخة الحالية ينجح (الرفع الطبيعي لمستخدم واحد لا ينكسر)
        r = await req(port, 'POST', '/api/state', { instructors: [inst('100001'), inst('200002')], version: v1 });
        assert.strictEqual(r.status, 200);
        const v2 = r.json.version;

        // 2) بنية فاسدة تُرفض 400
        r = await req(port, 'POST', '/api/state', { instructors: [{ name: 'No Id' }], version: v2 });
        assert.strictEqual(r.status, 400, 'instructor without id must be rejected');
        r = await req(port, 'POST', '/api/state', { instructors: 'nope', version: v2 });
        assert.strictEqual(r.status, 400);
        r = await req(port, 'POST', '/api/state', { instructors: [inst('1')], dayPlan: [1, 2], version: v2 });
        assert.strictEqual(r.status, 400, 'dayPlan as array must be rejected');

        // جسم أكبر من 5MB يُرفض 413
        const big = JSON.stringify({ instructors: [inst('100001')], version: v2, pad: 'x'.repeat(5 * 1024 * 1024 + 1024) });
        r = await req(port, 'POST', '/api/state', big);
        assert.strictEqual(r.status, 413, 'oversized body must be rejected with 413');
        r = await req(port, 'GET', '/api/state');
        assert.strictEqual(r.json.version, v2, 'oversized/invalid saves must not change state');

        // 10) CORS: أصل غريب لا يحصل على سماح، ونفس الأصل يحصل على أصله لا *
        r = await req(port, 'GET', '/api/info', undefined, { Origin: 'https://evil.example.com' });
        assert.notStrictEqual(r.headers.get('access-control-allow-origin'), '*');
        assert.strictEqual(r.headers.get('access-control-allow-origin'), null);
        r = await req(port, 'GET', '/api/info', undefined, { Origin: `http://127.0.0.1:${port}` });
        assert.strictEqual(r.headers.get('access-control-allow-origin'), `http://127.0.0.1:${port}`);

        // 3) مسح محلي في الاختبار فقط، ثم مزامنة بلا نسخة تُرفض
        r = await req(port, 'POST', '/api/reset', { type: 'wipe' });
        assert.strictEqual(r.status, 200);
        const wipedVersion = r.json.state.version;
        r = await req(port, 'POST', '/api/state', { instructors: [inst('100001')] }); // بلا version
        assert.strictEqual(r.status, 409, 'versionless sync after wipe must be rejected');
        assert.strictEqual(r.json.error, 'stale-state-after-wipe');
        r = await req(port, 'POST', '/api/state', { instructors: [inst('100001')], version: null });
        assert.strictEqual(r.status, 409, 'null version after wipe must be rejected');
        r = await req(port, 'GET', '/api/state');
        assert.deepStrictEqual(r.json.instructors, [], 'wiped data must not revive');

        // رفع جديد بعد المسح بالنسخة الحالية يُقبل
        r = await req(port, 'POST', '/api/state', { instructors: [inst('300003')], version: wipedVersion });
        assert.strictEqual(r.status, 200, 'fresh upload after wipe with current version must succeed');

        // 10) محاولات دخول فاشلة متكررة تصل إلى 429
        let lastStatus = 0;
        for (let i = 0; i < 12; i++) {
            const res = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}` },
                body: JSON.stringify({ username: 'admin', password: 'wrong' })
            });
            lastStatus = res.status;
            await res.text().catch(() => {});
        }
        assert.strictEqual(lastStatus, 429, 'repeated failed logins must be rate limited');
        console.log('audit-server HTTP tests passed');
    } finally {
        server.kill();
    }
}

async function testReportRecordsNoAccumulation() {
    const db = require('../db');
    const { saveReportRecords, importKey } = db._internals;
    const state = {
        dayPlanFileName: 'DP.pdf', freeSlotsFileName: 'FREE.pdf',
        dayPlan: {
            date: '22/12/2026', dates: ['22/12/2026'],
            instructors: [{ instructorId: '100001', instructorName: 'A', date: '22/12/2026', sessions: [{ slot: 1, studentId: '11111111' }] }]
        },
        freeSlots: { dates: ['22/12/2026'], records: [{ instructorId: '100001', date: '22/12/2026', slot: 1, studentId: '11111111' }] }
    };

    // عميل وهمي: الاستيراد موجود أصلًا بنفس المفتاح
    const queries = [];
    const existingClient = {
        query: async (sql, params) => {
            queries.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
            if (sql.includes('SELECT import_key')) return { rows: [{ import_key: params[0] }] };
            return { rows: [] };
        },
        release: () => {}
    };
    await saveReportRecords(existingClient, state);
    assert.ok(!queries.some(q => q.sql.startsWith('INSERT INTO report_records')),
        'identical content must not rewrite records');
    assert.ok(queries.some(q => q.sql.includes('DELETE FROM report_imports WHERE report_type') && q.sql.includes('<>')),
        'older imports of same type must be cleaned');

    // عميل وهمي: محتوى جديد غير موجود
    queries.length = 0;
    const newClient = {
        query: async (sql, params) => {
            queries.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
            return { rows: [] };
        },
        release: () => {}
    };
    await saveReportRecords(newClient, state);
    const deletes = queries.filter(q => q.sql === 'DELETE FROM report_imports WHERE report_type = $1');
    assert.strictEqual(deletes.length, 2, 'new content must delete previous import of each type');
    assert.strictEqual(queries.filter(q => q.sql.startsWith('INSERT INTO report_records')).length, 2);
    assert.ok(importKey('DAY_PLAN', 'DP.pdf', ['22/12/2026'], []) !== importKey('FREE_SLOTS', 'FREE.pdf', ['22/12/2026'], []));
    console.log('audit-server report-records tests passed');
}

async function testSaveRetry() {
    const db = require('../db');
    let attempts = 0;
    const flakyClient = {
        query: async (sql) => {
            if (sql === 'BEGIN') {
                attempts++;
                if (attempts < 3) throw new Error('transient neon failure');
            }
            if (sql.includes('SELECT import_key')) return { rows: [{ import_key: 'x' }] };
            return { rows: [] };
        },
        release: () => {}
    };
    db._internals.setPoolForTests({ connect: async () => flakyClient });
    try {
        await db.queueSaveState({ instructors: [], version: 5, lastUpdatedBy: 'test' }, 'retry-test');
        assert.strictEqual(attempts, 3, 'save must retry transient failures');
        const status = db.databaseStatus();
        assert.strictEqual(status.lastError, null, 'successful retry clears lastError');
        assert.ok(status.lastSaveAt, 'lastSaveAt must be recorded');
        assert.strictEqual(status.saveHealthy, true);
    } finally {
        db._internals.setPoolForTests(null);
    }
    console.log('audit-server save-retry tests passed');
}

(async () => {
    await testReportRecordsNoAccumulation();
    await testSaveRetry();
    await testServer();
    console.log('audit-server.test.js: all passed');
})().catch(err => {
    console.error(err);
    process.exit(1);
});
