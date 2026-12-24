/**
 * اختبارات حزمة «الخادم وقاعدة البيانات» (إصلاح 18 بندًا، 2026-12-24):
 * 1) Origin خارجي POST/WS مرفوض، غياب Origin مع مصادقة مقبول، 415 لنوع خاطئ.
 * 4) fail-closed إنتاجي بلا APP_PASSWORD + قائمة سماح ملفات عامة فقط.
 * 7) reset بنوع مجهول 422 / JSON مشوّه 400 دون أي تغيير حالة.
 * 8) ترويسات أمنية + CSP + HSTS خلف بروكسي HTTPS.
 * 10/15) healthz 503 عند قاعدة مهيأة منقطعة دون تسريب، وPOST يرد 503
 *        ظاهرًا مع بقاء الحالة في الذاكرة.
 * 17) Problem Details. 11) gzip + Cache-Control + ETag/304.
 * لا مسح لبيانات حقيقية: كل خادم على ملف حالة مؤقت وقاعدة وهمية/منقطعة.
 */
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { spawn } = require('child_process');
const WebSocket = require('ws');

const ROOT = path.join(__dirname, '..');
const PASSWORD = 'security-test-password';
let AUTH_COOKIE = '';
async function login(port, password = PASSWORD) {
    const res = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}` },
        body: JSON.stringify({ username: 'admin', password })
    });
    const text = await res.text();
    return { status: res.status, cookie: (res.headers.get('set-cookie') || '').split(';')[0], text };
}

function tmpStateFile() {
    return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sdi-sec-')), 'app-state.json');
}

function spawnServer(port, envOverrides = {}) {
    const env = {
        ...process.env,
        PORT: String(port),
        SDI_STATE_FILE: tmpStateFile(),
        DATABASE_URL: '',
        NODE_ENV: 'test',
        APP_PASSWORD: PASSWORD,
        APP_USERNAME: 'admin',
        ...envOverrides
    };
    const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    child.output = '';
    child.stdout.on('data', d => { child.output += String(d); });
    child.stderr.on('data', d => { child.output += String(d); });
    return child;
}

function waitReady(child) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('server start timeout\n' + child.output)), 20000);
        const check = () => {
            if (child.output.includes('يعمل بنجاح')) { clearTimeout(timer); resolve(child); }
        };
        child.stdout.on('data', check);
        child.on('exit', code => { clearTimeout(timer); reject(new Error('server exited ' + code + '\n' + child.output)); });
        check();
    });
}

function waitExit(child, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('exit timeout\n' + child.output)), timeoutMs);
        child.on('exit', code => { clearTimeout(timer); resolve(code); });
    });
}

async function req(port, method, urlPath, body, headers = {}) {
    const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
        method,
        headers: { 'Content-Type': 'application/json', Cookie: AUTH_COOKIE, 'X-SDI-Request': '1', ...headers },
        body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body))
    });
    const text = await res.text();
    let json = {};
    try { json = JSON.parse(text); } catch (e) { /* نصي */ }
    return { status: res.status, headers: res.headers, json, text };
}

// طلب خام دون تطبيع المسار (لاختبار traversal وgzip فعليًا)
function rawReq(port, method, rawPath, headers = {}) {
    return new Promise((resolve, reject) => {
        const r = http.request({ host: '127.0.0.1', port, method, path: rawPath, headers }, res => {
            const chunks = [];
            res.on('data', c => chunks.push(c));
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
        });
        r.on('error', reject);
        r.end();
    });
}

function assertProblem(r, status, code) {
    assert.strictEqual(r.status, status, `expected ${status}, got ${r.status}: ${r.text || ''}`);
    assert.ok(String(r.headers.get('content-type')).includes('application/problem+json'),
        'error must be application/problem+json');
    assert.strictEqual(r.json.status, status);
    assert.strictEqual(r.json.error, code, 'legacy error field must be kept');
    assert.ok(r.json.type && r.json.title && r.json.detail, 'Problem Details fields required');
}

const inst = id => ({ id, name: 'Instructor ' + id, occupied: 0, capacity: 10 });

async function testMainServer() {
    const port = 5431;
    const server = await waitReady(spawnServer(port));
    try {
        const session = await login(port);
        assert.strictEqual(session.status, 200, 'seeded admin login must succeed');
        AUTH_COOKIE = session.cookie;
        assert.ok(AUTH_COOKIE.startsWith('sdi_session='), 'session cookie issued');
        // --- 8) ترويسات أمنية على الصفحة والـAPI والأخطاء ---
        let r = await req(port, 'GET', '/');
        assert.strictEqual(r.status, 200);
        const csp = r.headers.get('content-security-policy') || '';
        assert.ok(csp.includes("script-src 'self'"), 'CSP script-src self: ' + csp);
        assert.ok(!csp.includes("script-src 'self' 'unsafe-inline'"), 'no unsafe-inline scripts');
        assert.ok(csp.includes("frame-ancestors 'none'"), 'CSP frame-ancestors');
        assert.ok(csp.includes('https://fonts.googleapis.com'), 'CSP allows Google Fonts CSS');
        assert.ok(csp.includes('https://fonts.gstatic.com'), 'CSP allows Google Fonts files');
        assert.ok(csp.includes("worker-src 'self'"), 'CSP worker-src for PDF worker');
        assert.strictEqual(r.headers.get('x-content-type-options'), 'nosniff');
        assert.strictEqual(r.headers.get('x-frame-options'), 'DENY');
        assert.ok(r.headers.get('referrer-policy'), 'Referrer-Policy present');
        assert.ok((r.headers.get('permissions-policy') || '').includes('camera=()'), 'Permissions-Policy present');
        assert.strictEqual(r.headers.get('strict-transport-security'), null, 'no HSTS over plain HTTP');
        assert.ok((r.headers.get('cache-control') || '').includes('no-cache'), 'HTML no-cache');

        // HSTS خلف بروكسي HTTPS
        r = await req(port, 'GET', '/api/info', undefined, { 'X-Forwarded-Proto': 'https' });
        assert.ok((r.headers.get('strict-transport-security') || '').includes('max-age='),
            'HSTS when behind HTTPS proxy');
        assert.ok(r.headers.get('content-security-policy'), 'headers on API too');

        // --- الحالة الأولية ---
        r = await req(port, 'GET', '/api/state');
        assert.strictEqual(r.status, 200);
        const v0 = r.json.version;

        // --- 1) Origin خارجي POST مرفوض دون تغيير حالة ---
        r = await req(port, 'POST', '/api/state',
            { instructors: [inst('999999')], version: v0 },
            { Origin: 'https://evil.example.com' });
        assertProblem(r, 403, 'origin-rejected');
        r = await req(port, 'GET', '/api/state');
        assert.strictEqual(r.json.version, v0, 'foreign-origin POST must not change state');

        // Sec-Fetch-Site cross-site مرفوض أيضًا
        r = await req(port, 'POST', '/api/state',
            { instructors: [inst('999999')], version: v0 },
            { 'Sec-Fetch-Site': 'cross-site' });
        assert.strictEqual(r.status, 403, 'cross-site fetch metadata must be rejected');

        // نفس الأصل مقبول
        r = await req(port, 'POST', '/api/state',
            { instructors: [inst('100001')], version: v0 },
            { Origin: `http://127.0.0.1:${port}` });
        assert.strictEqual(r.status, 200, 'same-origin POST must succeed');
        assert.strictEqual(r.json.saved, true);
        const v1 = r.json.version;

        // غياب Origin مع X-SDI-Request مقبول (عميل غير متصفح)
        r = await req(port, 'POST', '/api/state', { instructors: [inst('100001'), inst('200002')], version: v1 });
        assert.strictEqual(r.status, 200, 'absent Origin with valid auth must succeed');
        const v2 = r.json.version;

        // --- 1) Content-Type خاطئ 415 ---
        r = await req(port, 'POST', '/api/state',
            JSON.stringify({ instructors: [inst('1')], version: v2 }),
            { 'Content-Type': 'text/plain' });
        assertProblem(r, 415, 'unsupported-media-type');
        r = await req(port, 'GET', '/api/state');
        assert.strictEqual(r.json.version, v2, '415 must not change state');

        // --- 17) Problem Details على 409 مع بقاء state للعميل ---
        r = await req(port, 'POST', '/api/state', { instructors: [inst('300003')], version: v0 });
        assertProblem(r, 409, 'stale-state-version');
        assert.ok(r.json.state && Array.isArray(r.json.state.instructors), '409 keeps current state');

        // --- 7) reset مجهول/مشوّه دون أي تصفير ---
        r = await req(port, 'POST', '/api/reset', { type: 'everything' });
        assertProblem(r, 422, 'unknown-reset-type');
        r = await req(port, 'POST', '/api/reset', {});
        assertProblem(r, 422, 'unknown-reset-type');
        r = await req(port, 'POST', '/api/reset', '{not json');
        assertProblem(r, 400, 'malformed-json');
        r = await req(port, 'GET', '/api/state');
        assert.strictEqual(r.json.version, v2, 'rejected resets must not change state');
        assert.deepStrictEqual(r.json.instructors.map(i => i.id), ['100001', '200002']);

        // --- 4) قائمة سماح الملفات العامة ---
        for (const p of ['/data/app-state.json', '/server.js', '/db.js', '/.env',
                         '/package.json', '/tests/audit-server.test.js', '/README.md',
                         '/node_modules/ws/package.json']) {
            r = await req(port, 'GET', p);
            assert.strictEqual(r.status, 404, `${p} must be 404, got ${r.status}`);
        }
        // traversal خام لا يصل لملفات خارج القائمة
        let raw = await rawReq(port, 'GET', '/js/%2e%2e/server.js', { Cookie: AUTH_COOKIE });
        assert.strictEqual(raw.status, 404, 'encoded traversal must be 404');
        raw = await rawReq(port, 'GET', '/js/../server.js', { Cookie: AUTH_COOKIE });
        assert.strictEqual(raw.status, 404, 'dot-dot traversal must be 404');
        // ملفات عامة مشروعة تعمل
        for (const p of ['/index.html', '/css/style.css', '/js/app.js', '/assets/sdi-logo.png']) {
            r = await req(port, 'GET', p);
            assert.strictEqual(r.status, 200, `${p} must be served, got ${r.status}`);
        }
        // عامل PDF تحت vendor/ بأي من الاسمين (js/mjs أثناء توحيد vendor)
        const workerPath = fs.existsSync(path.join(ROOT, 'vendor', 'pdf.worker.min.mjs'))
            ? '/vendor/pdf.worker.min.mjs' : '/vendor/pdf.worker.min.js';
        r = await req(port, 'GET', workerPath);
        assert.strictEqual(r.status, 200, `${workerPath} must be served, got ${r.status}`);

        // أصول الواجهة تُقدَّم دون مصادقة حتى لا تظهر الصفحة نصًا عاريًا
        // في متصفحات لا تعيد إرسال Basic Auth للموارد الفرعية، بينما
        // الصفحة والبيانات تبقى محمية.
        for (const p of ['/css/style.css', '/js/app.js', '/assets/sdi-logo.png', workerPath]) {
            const anon = await fetch(`http://127.0.0.1:${port}${p}`);
            assert.strictEqual(anon.status, 200, `${p} must be public, got ${anon.status}`);
            await anon.arrayBuffer();
        }
        for (const p of ['/', '/index.html']) {
            const anon = await fetch(`http://127.0.0.1:${port}${p}`, { redirect: 'manual' });
            assert.strictEqual(anon.status, 302, `${p} must redirect to login, got ${anon.status}`);
            assert.strictEqual(anon.headers.get('location'), '/login');
            await anon.text();
        }
        const loginPage = await fetch(`http://127.0.0.1:${port}/login`);
        assert.strictEqual(loginPage.status, 200, 'login page is public');
        assert.ok((await loginPage.text()).includes('login-form'), 'login form present');
        for (const p of ['/api/state', '/data/app-state.json']) {
            const anon = await fetch(`http://127.0.0.1:${port}${p}`);
            assert.strictEqual(anon.status, 401, `${p} must stay protected, got ${anon.status}`);
            await anon.text();
        }
        const envAnon = await fetch(`http://127.0.0.1:${port}/.env`);
        assert.ok([401, 404].includes(envAnon.status), '.env must not be served');
        await envAnon.text();

        // --- 11) gzip + Cache-Control + ETag/304 ---
        raw = await rawReq(port, 'GET', '/js/app.js', { Cookie: AUTH_COOKIE, 'Accept-Encoding': 'gzip' });
        assert.strictEqual(raw.status, 200);
        assert.strictEqual(raw.headers['content-encoding'], 'gzip', 'static JS must be gzipped');
        assert.strictEqual(raw.body[0], 0x1f, 'gzip magic byte');
        assert.ok(zlib.gunzipSync(raw.body).length > raw.body.length, 'gzip actually compresses');
        // CSS/JS must revalidate every load: a cached pre-fix stylesheet
        // once hid the header buttons in light mode (2026-12-24).
        assert.ok((raw.headers['cache-control'] || '').includes('no-cache'), 'JS no-cache revalidate');
        const cssRes = await fetch(`http://127.0.0.1:${port}/css/style.css`);
        assert.ok((cssRes.headers.get('cache-control') || '').includes('no-cache'), 'CSS no-cache revalidate');
        await cssRes.text();
        assert.ok(raw.headers.etag, 'ETag present');
        raw = await rawReq(port, 'GET', '/js/app.js',
            { Cookie: AUTH_COOKIE, 'If-None-Match': raw.headers.etag });
        assert.strictEqual(raw.status, 304, 'ETag revalidation must return 304');

        // --- 15) healthz سليم محليًا دون تفاصيل داخلية ---
        const health = await fetch(`http://127.0.0.1:${port}/healthz`);
        const healthJson = await health.json();
        assert.strictEqual(health.status, 200);
        assert.strictEqual(healthJson.ok, true);
        assert.deepStrictEqual(Object.keys(healthJson.database).sort(),
            ['configured', 'connected', 'saveHealthy'], 'healthz exposes only monitoring fields');
        assert.ok(health.headers.get('content-security-policy'), 'headers on healthz');

        // --- 1) WebSocket: أصل خارجي مرفوض، نفس الأصل وغيابه مع مصادقة مقبولان ---
        await new Promise((resolve, reject) => {
            const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
                headers: { Cookie: AUTH_COOKIE, Origin: 'https://evil.example.com' }
            });
            const timer = setTimeout(() => reject(new Error('foreign WS neither opened nor rejected')), 5000);
            ws.on('open', () => { clearTimeout(timer); ws.close(); reject(new Error('foreign-origin WS must be rejected')); });
            ws.on('error', () => { clearTimeout(timer); resolve(); });
            ws.on('unexpected-response', (request, res) => {
                clearTimeout(timer);
                try { assert.strictEqual(res.statusCode, 403); resolve(); } catch (e) { reject(e); }
            });
        });
        await new Promise((resolve, reject) => {
            const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
                headers: { Cookie: AUTH_COOKIE, Origin: `http://127.0.0.1:${port}` }
            });
            const timer = setTimeout(() => reject(new Error('same-origin WS timeout')), 5000);
            ws.on('message', data => {
                const msg = JSON.parse(String(data));
                if (msg.type === 'INIT_STATE') { clearTimeout(timer); ws.close(); resolve(); }
            });
            ws.on('error', err => { clearTimeout(timer); reject(err); });
        });

        // --- 15) سجل منظم: فشل دخول دون كلمة مرور ---
        const bad = await login(port, 'wrong-password');
        assert.strictEqual(bad.status, 401);
        await new Promise(r2 => setTimeout(r2, 200));
        assert.ok(server.output.includes('"event":"auth_failure"'), 'structured auth_failure log');
        assert.ok(server.output.includes('"event":"origin_rejected"'), 'structured origin_rejected log');
        assert.ok(!server.output.includes('wrong-password'), 'passwords must never be logged');
        assert.ok(!server.output.includes(PASSWORD), 'app password must never be logged');

        // --- 10) إيقاف رشيق SIGTERM يخرج برمز 0 ---
        server.kill('SIGTERM');
        const code = await waitExit(server);
        assert.strictEqual(code, 0, 'graceful SIGTERM exit code');
        assert.ok(server.output.includes('"event":"server_stop"'), 'structured stop log');
        console.log('security-server main tests passed');
    } finally {
        if (server.exitCode === null) server.kill('SIGKILL');
    }
}

async function testFailClosed() {
    // NODE_ENV=production بلا APP_PASSWORD: رفض إقلاع
    let child = spawnServer(5432, { NODE_ENV: 'production', APP_PASSWORD: '' });
    let code = await waitExit(child);
    assert.notStrictEqual(code, 0, 'production without APP_PASSWORD must refuse to start');
    assert.ok(child.output.includes('APP_PASSWORD'), 'refusal message must name APP_PASSWORD');

    // DATABASE_URL موجود بلا APP_PASSWORD: رفض إقلاع أيضًا (قبل أي اتصال)
    child = spawnServer(5433, {
        NODE_ENV: 'test', APP_PASSWORD: '',
        DATABASE_URL: 'postgres://dummy:dummy@127.0.0.1:1/dummy'
    });
    code = await waitExit(child);
    assert.notStrictEqual(code, 0, 'DATABASE_URL without APP_PASSWORD must refuse to start');

    // محليًا بلا إنتاج وبلا كلمة مرور: يعمل مع تحذير صريح
    child = spawnServer(5434, { NODE_ENV: 'test', APP_PASSWORD: '' });
    try {
        await waitReady(child);
        assert.ok(child.output.includes('auth_disabled_local_warning'), 'local no-auth warning logged');
        const health = await fetch('http://127.0.0.1:5434/healthz');
        assert.strictEqual(health.status, 200);
        await health.text();
    } finally {
        child.kill('SIGTERM');
        await waitExit(child).catch(() => child.kill('SIGKILL'));
    }
    console.log('security-server fail-closed tests passed');
}

async function testDatabaseDown() {
    const port = 5435;
    const server = await waitReady(spawnServer(port, {
        // قاعدة وهمية منقطعة محليًا (بيانات اعتماد تجريبية لا حقيقية)
        DATABASE_URL: 'postgres://dummy:dummy@127.0.0.1:1/dummy',
        SDI_DB_CONNECT_ATTEMPTS: '2',
        SDI_DB_RETRY_DELAY_MS: '50',
        SDI_DB_RECONNECT_MS: '60000',
        SDI_SAVE_TIMEOUT_MS: '3000',
        // مخزن مستخدمين محلي للاختبار فقط حتى يمكن الدخول أثناء انقطاع Neon
        SDI_AUTH_FILE: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sdi-auth-')), 'app-users.json')
    }));
    try {
        const session = await login(port);
        assert.strictEqual(session.status, 200, 'login works with local auth store');
        AUTH_COOKIE = session.cookie;
        // healthz: 503 دون تسريب تفاصيل الخطأ
        const health = await fetch(`http://127.0.0.1:${port}/healthz`);
        const text = await health.text();
        const json = JSON.parse(text);
        assert.strictEqual(health.status, 503, 'configured-but-down database must be 503');
        assert.strictEqual(json.ok, false);
        assert.strictEqual(json.database.configured, true);
        assert.strictEqual(json.database.connected, false);
        assert.ok('saveHealthy' in json.database);
        assert.ok(!('lastError' in json.database), 'no lastError leak in healthz');
        assert.ok(!/ECONNREFUSED|dummy/.test(text), 'no internal error detail in healthz');

        // حفظ أثناء الانقطاع: خطأ ظاهر 503 والحالة باقية في الذاكرة
        let r = await req(port, 'GET', '/api/state');
        const v0 = r.json.version;
        r = await req(port, 'POST', '/api/state', { instructors: [inst('400004')], version: v0 });
        assertProblem(r, 503, 'state-not-persisted');
        assert.strictEqual(r.json.saved, false);
        assert.strictEqual(r.json.version, v0 + 1, '503 carries the applied version');
        r = await req(port, 'GET', '/api/state');
        assert.deepStrictEqual(r.json.instructors.map(i => i.id), ['400004'],
            'in-memory state must survive a failed Neon save');
        console.log('security-server database-down tests passed');
    } finally {
        server.kill('SIGTERM');
        await waitExit(server).catch(() => server.kill('SIGKILL'));
    }
}

(async () => {
    await testMainServer();
    await testFailClosed();
    await testDatabaseDown();
    console.log('security-server.test.js: all passed');
})().catch(err => {
    console.error(err);
    process.exit(1);
});
