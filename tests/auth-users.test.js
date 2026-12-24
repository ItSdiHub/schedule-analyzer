/**
 * اختبارات نظام المستخدمين المصغّر (2026-12-24): زرع أول مدير من
 * APP_USERNAME/APP_PASSWORD، دخول/خروج بجلسة كوكي، صلاحيات
 * admin/editor/viewer على API وWebSocket، إدارة مستخدمين، تغيير كلمة
 * المرور وإلغاء الجلسات، حماية آخر مدير، وعدم ظهور كلمات المرور.
 * كل شيء محلي بملفات مؤقتة وبيانات اصطناعية.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const WebSocket = require('ws');

const ROOT = path.join(__dirname, '..');
const PORT = 5441;
const ORIGIN = `http://127.0.0.1:${PORT}`;

function startServer(stateFile, extraEnv = {}) {
    const env = {
        ...process.env, PORT: String(PORT), SDI_STATE_FILE: stateFile,
        DATABASE_URL: '', APP_USERNAME: 'admin',
        APP_PASSWORD: 'seed-admin-password', ...extraEnv
    };
    const child = spawn(process.execPath, ['server.js'],
        { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    child.output = '';
    child.stdout.on('data', d => { child.output += String(d); });
    child.stderr.on('data', d => { child.output += String(d); });
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('start timeout\n' + child.output)), 20000);
        const check = () => {
            if (child.output.includes('يعمل بنجاح')) { clearTimeout(timer); resolve(child); }
        };
        child.stdout.on('data', check);
        child.on('exit', code => { clearTimeout(timer); reject(new Error('exited ' + code + '\n' + child.output)); });
        check();
    });
}

async function call(method, urlPath, { cookie, body, headers = {} } = {}) {
    const res = await fetch(`${ORIGIN}${urlPath}`, {
        method, redirect: 'manual',
        headers: {
            'Content-Type': 'application/json', Origin: ORIGIN,
            ...(cookie ? { Cookie: cookie } : {}), ...headers
        },
        body: body === undefined ? undefined : JSON.stringify(body)
    });
    const text = await res.text();
    let json = {};
    try { json = JSON.parse(text); } catch (e) { /* نصي */ }
    return {
        status: res.status, json, text,
        cookie: (res.headers.get('set-cookie') || '').split(';')[0],
        setCookie: res.headers.get('set-cookie') || '',
        location: res.headers.get('location')
    };
}
const login = (username, password) =>
    call('POST', '/api/auth/login', { body: { username, password } });

function wsSync(cookie, payload) {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`,
            { headers: { Cookie: cookie, Origin: ORIGIN } });
        const timer = setTimeout(() => { ws.close(); reject(new Error('ws timeout')); }, 8000);
        ws.on('message', data => {
            const msg = JSON.parse(String(data));
            if (msg.type === 'INIT_STATE') {
                ws.send(JSON.stringify({ type: 'SYNC_STATE', payload, action: 'auth test' }));
            } else if (msg.type === 'STATE_REJECTED' || msg.type === 'STATE_SAVED') {
                clearTimeout(timer); ws.close(); resolve(msg);
            }
        });
        ws.on('error', err => { clearTimeout(timer); reject(err); });
    });
}

(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdi-auth-test-'));
    const stateFile = path.join(dir, 'app-state.json');
    let server = await startServer(stateFile);
    try {
        // دون جلسة: الصفحة إلى الدخول، API ‏401، صفحة الدخول والأصول عامة
        let r = await call('GET', '/');
        assert.strictEqual(r.status, 302);
        assert.strictEqual(r.location, '/login');
        r = await call('GET', '/api/state');
        assert.strictEqual(r.status, 401);
        r = await call('GET', '/login');
        assert.strictEqual(r.status, 200);
        assert.ok(r.text.includes('login-form'));
        r = await call('GET', '/css/style.css');
        assert.strictEqual(r.status, 200, 'public assets stay public (PR #11)');

        // دخول خاطئ ثم صحيح بالمدير المزروع
        r = await login('admin', 'wrong-password');
        assert.strictEqual(r.status, 401);
        r = await login('admin', 'seed-admin-password');
        assert.strictEqual(r.status, 200, 'seeded admin must sign in');
        assert.strictEqual(r.json.user.role, 'admin');
        assert.ok(r.setCookie.includes('HttpOnly'), 'cookie HttpOnly');
        assert.ok(r.setCookie.includes('SameSite=Lax'), 'cookie SameSite');
        const admin = r.cookie;

        r = await call('GET', '/api/auth/me', { cookie: admin });
        assert.deepStrictEqual(r.json.user, { username: 'admin', role: 'admin' });

        // إنشاء محرر ومشاهد
        r = await call('POST', '/api/users', {
            cookie: admin,
            body: { username: 'editor1', password: 'editor-password', role: 'editor' }
        });
        assert.strictEqual(r.status, 201);
        r = await call('POST', '/api/users', {
            cookie: admin,
            body: { username: 'viewer1', password: 'viewer-password', role: 'viewer' }
        });
        assert.strictEqual(r.status, 201);
        r = await call('POST', '/api/users', {
            cookie: admin,
            body: { username: 'editor1', password: 'editor-password', role: 'editor' }
        });
        assert.strictEqual(r.status, 409, 'duplicate username rejected');
        r = await call('GET', '/api/users', { cookie: admin });
        assert.deepStrictEqual(r.json.users.map(u => u.username),
            ['admin', 'editor1', 'viewer1']);
        assert.ok(!JSON.stringify(r.json).includes('passwordHash'), 'no hashes exposed');
        assert.ok(!JSON.stringify(r.json).includes('editor-password'), 'no passwords exposed');

        const editor = (await login('editor1', 'editor-password')).cookie;
        const viewer = (await login('viewer1', 'viewer-password')).cookie;

        // المشاهد: عرض نعم، حفظ/مسح/إدارة لا
        r = await call('GET', '/api/state', { cookie: viewer });
        assert.strictEqual(r.status, 200);
        const v0 = r.json.version;
        r = await call('POST', '/api/state', {
            cookie: viewer, body: { instructors: [{ id: '1', name: 'X' }], version: v0 }
        });
        assert.strictEqual(r.status, 403, 'viewer cannot save');
        r = await call('POST', '/api/reset', { cookie: viewer, body: { type: 'slots' } });
        assert.strictEqual(r.status, 403, 'viewer cannot reset');
        r = await call('GET', '/api/users', { cookie: viewer });
        assert.strictEqual(r.status, 403, 'viewer cannot manage users');
        const viewerWs = await wsSync(viewer,
            { instructors: [{ id: '1', name: 'X' }], version: v0 });
        assert.strictEqual(viewerWs.error, 'forbidden-role', 'viewer WS sync rejected');

        // المحرر: حفظ نعم، مسح كلي وإدارة مستخدمين لا
        r = await call('POST', '/api/state', {
            cookie: editor, body: { instructors: [{ id: '100001', name: 'E' }], version: v0 }
        });
        assert.strictEqual(r.status, 200, 'editor can save');
        r = await call('POST', '/api/reset', { cookie: editor, body: { type: 'wipe' } });
        assert.strictEqual(r.status, 403, 'editor cannot full-wipe');
        r = await call('GET', '/api/users', { cookie: editor });
        assert.strictEqual(r.status, 403, 'editor cannot manage users');

        // تغيير كلمة مرور النفس: الحالية مطلوبة، والجلسات الأخرى تُلغى
        const editorSecond = (await login('editor1', 'editor-password')).cookie;
        r = await call('POST', '/api/auth/change-password', {
            cookie: editor,
            body: { currentPassword: 'nope-nope', newPassword: 'editor-new-password' }
        });
        assert.strictEqual(r.status, 401);
        r = await call('POST', '/api/auth/change-password', {
            cookie: editor,
            body: { currentPassword: 'editor-password', newPassword: 'editor-new-password' }
        });
        assert.strictEqual(r.status, 200);
        const editorNew = r.cookie;
        r = await call('GET', '/api/auth/me', { cookie: editorSecond });
        assert.strictEqual(r.status, 401, 'other sessions revoked on password change');
        r = await call('GET', '/api/auth/me', { cookie: editorNew });
        assert.strictEqual(r.status, 200, 'current session re-issued');

        // المدير يعيد تعيين كلمة مرور المشاهد ويعطّله: جلساته تُلغى ودخوله يُرفض
        r = await call('POST', '/api/users/viewer1', {
            cookie: admin, body: { password: 'viewer-new-password', disabled: true }
        });
        assert.strictEqual(r.status, 200);
        r = await call('GET', '/api/auth/me', { cookie: viewer });
        assert.strictEqual(r.status, 401, 'disabled user sessions revoked');
        r = await login('viewer1', 'viewer-new-password');
        assert.strictEqual(r.status, 401, 'disabled user cannot sign in');
        r = await call('POST', '/api/users/viewer1', {
            cookie: admin, body: { disabled: false, role: 'editor' }
        });
        assert.strictEqual(r.status, 200);
        r = await login('viewer1', 'viewer-new-password');
        assert.strictEqual(r.status, 200);
        assert.strictEqual(r.json.user.role, 'editor', 'role change applies');

        // حماية آخر مدير
        r = await call('POST', '/api/users/admin', {
            cookie: admin, body: { disabled: true }
        });
        assert.strictEqual(r.status, 422, 'last admin cannot be disabled');

        // خروج يلغي الجلسة
        r = await call('POST', '/api/auth/logout', { cookie: admin, body: {} });
        assert.strictEqual(r.status, 200);
        r = await call('GET', '/api/auth/me', { cookie: admin });
        assert.strictEqual(r.status, 401, 'logout revokes session');

        // لا كلمات مرور في السجل
        assert.ok(!server.output.includes('seed-admin-password'));
        assert.ok(!server.output.includes('editor-new-password'));

        // إعادة تشغيل: الزرع لا يطغى على كلمة المرور المعدّلة ولا يكرر المدير
        server.kill('SIGTERM');
        await new Promise(res => server.on('exit', res));
        server = await startServer(stateFile);
        r = await login('editor1', 'editor-new-password');
        assert.strictEqual(r.status, 200, 'changed password survives restart');
        const admin2 = (await login('admin', 'seed-admin-password')).cookie;
        r = await call('GET', '/api/users', { cookie: admin2 });
        assert.strictEqual(r.json.users.filter(u => u.username === 'admin').length, 1);

        console.log('auth-users.test.js: all passed');
    } finally {
        if (server.exitCode === null) server.kill('SIGKILL');
    }
})().catch(err => {
    console.error(err);
    process.exit(1);
});
