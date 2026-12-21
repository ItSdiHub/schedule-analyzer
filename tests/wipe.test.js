/**
 * اختبارات «مسح جميع البيانات وتصفير القاعدة»:
 * 1) clearDatabase في db.js بعميل PostgreSQL وهمي (ترتيب الحذف والمعاملة).
 * 2) تكامل خادم محلي بدون DATABASE_URL: رفع حالة، مسح، التحقق من الفراغ،
 *    إعادة تشغيل الخادم على نفس ملف الحالة والتأكد أن البيانات الافتراضية لا تعود،
 *    وأن خيارَي slots/default ما زالا يعملان، وأن مزامنة قديمة بعد المسح تُرفض.
 * 3) فحوص ثابتة لواجهة العميل (التأكيد الثاني ومسح localStorage).
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');

async function testClearDatabase() {
    const { clearDatabase } = require('../db');
    const queries = [];
    const fakeClient = {
        query: async (sql, params) => { queries.push({ sql: sql.trim().split(/\s+/).slice(0, 3).join(' '), params }); },
        release: () => {}
    };
    const fakePool = { connect: async () => fakeClient };
    const empty = { instructors: [], dayPlan: null, freeSlots: null, version: 7, wiped: true, lastUpdatedBy: 'wipe' };
    const result = await clearDatabase(empty, 'مسح جميع البيانات وتصفير القاعدة', fakePool);
    assert.strictEqual(result.cleared, true);
    const sqls = queries.map(q => q.sql);
    assert.deepStrictEqual(sqls, [
        'BEGIN',
        'DELETE FROM report_records',
        'DELETE FROM report_imports',
        'DELETE FROM state_history',
        'INSERT INTO app_state',
        'COMMIT'
    ]);
    const insert = queries.find(q => q.sql.startsWith('INSERT'));
    assert.strictEqual(insert.params[0], 7);
    assert.strictEqual(JSON.parse(insert.params[1]).wiped, true);
    assert.deepStrictEqual(JSON.parse(insert.params[1]).instructors, []);
    console.log('clearDatabase wipe test passed');
}

function startServer(port, stateFile) {
    const env = { ...process.env, PORT: String(port), SDI_STATE_FILE: stateFile, DATABASE_URL: '', APP_PASSWORD: '' };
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

async function req(port, method, urlPath, body) {
    const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body)
    });
    return { status: res.status, json: await res.json().catch(() => ({})) };
}

async function testServerWipe() {
    const port = 5417;
    const stateFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sdi-wipe-')), 'app-state.json');
    let server = await startServer(port, stateFile);
    try {
        // رفع حالة عيّنة بكل أنواع البيانات
        let r = await req(port, 'POST', '/api/state', {
            instructors: [{ id: '100001', name: 'Test', occupied: 3, capacity: 10 }],
            activeFileName: 'AV.pdf', activeFileTime: 't1',
            dayPlan: { date: '19/12/2026', instructors: [{ instructorId: '100001', sessions: [{ slot: 1, studentId: '11111111' }] }] },
            dayPlanFileName: 'DP.pdf', dayPlanFileTime: 't2',
            freeSlots: { records: [{ instructorId: '100001', date: '19/12/2026', slot: 1, studentId: '11111111' }] },
            freeSlotsFileName: 'FREE.pdf', freeSlotsFileTime: 't3'
        });
        assert.strictEqual(r.status, 200);
        const versionBeforeWipe = r.json.version;

        // المسح الكامل
        r = await req(port, 'POST', '/api/reset', { type: 'wipe' });
        assert.strictEqual(r.status, 200);
        assert.strictEqual(r.json.success, true);
        assert.deepStrictEqual(r.json.state.instructors, []);
        assert.strictEqual(r.json.state.dayPlan, null);
        assert.strictEqual(r.json.state.freeSlots, null);
        assert.strictEqual(r.json.state.wiped, true);
        assert.ok(!String(r.json.state.activeFileName).includes('AV.pdf'));
        assert.strictEqual(r.json.state.dayPlanFileName, 'لم يتم الرفع بعد');
        assert.strictEqual(r.json.state.freeSlotsFileName, 'لم يتم الرفع بعد');
        assert.strictEqual(r.json.state.activeFileTime, '');

        r = await req(port, 'GET', '/api/state');
        assert.deepStrictEqual(r.json.instructors, []);
        assert.strictEqual(r.json.dayPlan, null);
        assert.strictEqual(r.json.freeSlots, null);

        // ملف JSON المحلي فارغ أيضاً
        const onDisk = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        assert.deepStrictEqual(onDisk.instructors, []);
        assert.strictEqual(onDisk.wiped, true);

        // مزامنة قديمة من عميل لم يستلم المسح لا تُعيد البيانات
        r = await req(port, 'POST', '/api/state', {
            instructors: [{ id: '100001', name: 'Test' }], version: versionBeforeWipe
        });
        assert.strictEqual(r.status, 409);
        r = await req(port, 'GET', '/api/state');
        assert.deepStrictEqual(r.json.instructors, []);
    } finally {
        server.kill();
    }

    // إعادة التشغيل على نفس ملف الحالة: لا تعود البيانات الافتراضية
    server = await startServer(port, stateFile);
    try {
        let r = await req(port, 'GET', '/api/state');
        assert.deepStrictEqual(r.json.instructors, []);
        assert.strictEqual(r.json.wiped, true);
        assert.strictEqual(r.json.dayPlan, null);

        // خيارا slots/default ما زالا يعملان كما قبل
        r = await req(port, 'POST', '/api/reset', { type: 'default' });
        assert.strictEqual(r.status, 200);
        assert.ok(r.json.state.instructors.length > 0);
        assert.strictEqual(r.json.state.wiped, false);
        r = await req(port, 'POST', '/api/reset', { type: 'slots' });
        assert.strictEqual(r.status, 200);
        assert.ok(r.json.state.instructors.every(i => i.occupied === 0));
    } finally {
        server.kill();
    }
    console.log('server wipe integration test passed');
}

function testClientStatic() {
    const app = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    assert.ok(html.includes('مسح جميع البيانات وتصفير القاعدة'));
    assert.ok(app.includes('window.confirm'), 'second confirmation required');
    assert.ok(app.includes('لا يمكن التراجع عنه'));
    for (const key of ['sdi_instructors_custom', 'sdi_day_plan_data', 'sdi_free_slots_data', 'sdi_master_roster']) {
        assert.ok(app.includes(`'${key}'`), key);
    }
    assert.ok(app.includes('clearLocalData'));
    assert.ok(app.includes('newPayload.wiped'), 'receiving clients clear on broadcast');
    // لا حذف للسمة/اللغة
    assert.ok(!app.includes("removeItem('sdi_theme')"));
    assert.ok(!app.includes("removeItem('sdi_lang')"));
    console.log('client wipe static test passed');
}

(async () => {
    await testClearDatabase();
    await testServerWipe();
    testClientStatic();
    console.log('all wipe tests passed');
})().catch(err => { console.error(err); process.exit(1); });
