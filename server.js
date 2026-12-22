/**
 * خادم نظام تقارير الحصص الرسمي والتزامن اللحظي متعدد المستخدمين
 * Sharjah Driving Institute (SDI) - Schedule Analyzer Realtime Server
 * 
 * الميزات:
 * 1. تقديم ملفات النظام والمحرر (Static File Server).
 * 2. تزامن فوري ثنائي الاتجاه عبر WebSocket بين جميع المستخدمين والأجهزة المتصلة.
 * 3. حفظ الحالة المركزية المشتركة في data/app-state.json لضمان عدم ضياع التعديلات.
 * 4. دعم تعدد المستخدمين على نفس الشبكة المحلية (LAN / Wi-Fi).
 * 
 * تطوير: م/ محمود محمد
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { WebSocketServer, WebSocket } = require('ws');
const { initDatabase, queueSaveState, clearDatabase, databaseStatus } = require('./db');

const PORT = process.env.PORT || 5173;
const MAX_BODY_BYTES = 5 * 1024 * 1024; // حد حجم جسم الطلب/رسالة WebSocket
const ROOT_DIR = __dirname;
const DATA_DIR = path.join(ROOT_DIR, 'data');
const STATE_FILE = process.env.SDI_STATE_FILE || path.join(DATA_DIR, 'app-state.json');

// التأكد من وجود مجلد البيانات
if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
}

// تحميل البيانات الافتراضية الأولية من sampleData.js و sampleDayPlan.js
let defaultInstructors = [];
try {
    const { OFFICIAL_INSTRUCTORS } = require('./js/sampleData.js');
    defaultInstructors = OFFICIAL_INSTRUCTORS;
} catch (e) {
    console.error('Could not load sampleData.js:', e.message);
}

let defaultDayPlan = null;
try {
    const { DEFAULT_DAY_PLAN_DATA } = require('./js/sampleDayPlan.js');
    defaultDayPlan = DEFAULT_DAY_PLAN_DATA;
} catch (e) {
    console.error('Could not load sampleDayPlan.js:', e.message);
}

let SDIMasterRoster = null;
try {
    const rosterModule = require('./js/masterRoster.js');
    SDIMasterRoster = rosterModule.SDIMasterRoster;
} catch (e) {
    console.error('Could not load masterRoster.js:', e.message);
}

// الحالة المركزية في الذاكرة
let appState = {
    instructors: defaultInstructors,
    dayPlan: defaultDayPlan,
    activeFileName: "بيانات عيّنة — لم يتم رفع ملف Availability رسمي بعد",
    activeFileTime: "",
    dayPlanFileName: "بيانات عيّنة — لم يتم رفع Day Plan رسمي بعد",
    dayPlanFileTime: "",
    freeSlots: null,
    freeSlotsFileName: "لم يتم الرفع بعد",
    freeSlotsFileTime: "",
    lastUpdatedBy: "بيانات عيّنة أولية",
    updatedAt: new Date().toISOString(),
    version: 1,
    wiped: false
};

// الحالة الفارغة الكاملة بعد «مسح جميع البيانات وتصفير القاعدة»
function buildWipedState(previousVersion, actionDesc) {
    return {
        instructors: [],
        dayPlan: null,
        activeFileName: "لا يوجد ملف نشط (تم مسح جميع البيانات وتصفير القاعدة)",
        activeFileTime: "",
        dayPlanFileName: "لم يتم الرفع بعد",
        dayPlanFileTime: "",
        freeSlots: null,
        freeSlotsFileName: "لم يتم الرفع بعد",
        freeSlotsFileTime: "",
        lastUpdatedBy: actionDesc,
        updatedAt: new Date().toISOString(),
        version: (previousVersion || 1) + 1,
        wiped: true
    };
}

// قراءة الحالة المحفوظة سابقاً إن وجدت
if (fs.existsSync(STATE_FILE)) {
    try {
        const raw = fs.readFileSync(STATE_FILE, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.instructors) && (parsed.instructors.length > 0 || parsed.wiped)) {
            appState = parsed;
            // حالة محفوظة موجودة: لا إحياء لبيانات العيّنة مهما قلّ عدد المدربين،
            // ولا ملء Day Plan افتراضي عند غيابه — المحفوظ هو المرجع كما هو.
            if (SDIMasterRoster && Array.isArray(appState.instructors)) {
                appState.instructors.forEach(inst => {
                    if (SDIMasterRoster.isFlexibleRole(inst)) {
                        SDIMasterRoster.pruneSupervisorSchedule(inst);
                    }
                });
            }
            console.log(`[SDI Server] Loaded persistent state with ${appState.instructors.length} instructors (v${appState.version}).`);
        }
    } catch (err) {
        console.error('[SDI Server] Error reading state file:', err.message);
    }
} else {
    saveStateToDisk();
}

function saveStateToDisk(action = '', queueDb = true) {
    try {
        fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
        fs.writeFileSync(STATE_FILE, JSON.stringify(appState, null, 2), 'utf8');
    } catch (err) {
        console.error('[SDI Server] Failed to save state to disk:', err.message);
    }
    if (queueDb) queueSaveState(appState, action);
}

// عميل قديم لم يستلم المسح بعد لا يجوز أن يُعيد البيانات الممسوحة بمزامنة قديمة.
// بعد المسح، غياب رقم النسخة نفسه يُعد مزامنة قديمة ويُرفض.
function isStaleSyncAfterWipe(clientVersion) {
    return appState.wiped &&
        !(typeof clientVersion === 'number' && Number.isFinite(clientVersion) && clientVersion >= (appState.version || 0));
}

// كتابة متزامنة: نسخة أقدم صراحة من نسخة الخادم لا يجوز أن تمسح حفظًا أحدث.
// غياب النسخة قبل أي مسح مقبول توافقًا مع عملاء قدامى.
function isStaleVersion(clientVersion) {
    return typeof clientVersion === 'number' && Number.isFinite(clientVersion) &&
        clientVersion < (appState.version || 0);
}

// تحقق بنية الحالة قبل قبولها حتى لا تُحفظ حالة فاسدة تمسح السليمة
function validateStatePayload(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return 'payload-not-object';
    if (!Array.isArray(data.instructors)) return 'instructors-not-array';
    for (const inst of data.instructors) {
        if (!inst || typeof inst !== 'object' || Array.isArray(inst)) return 'instructor-not-object';
        if (inst.id === undefined || inst.id === null || String(inst.id).trim() === '') return 'instructor-missing-id';
        if (inst.name === undefined || inst.name === null || String(inst.name).trim() === '') return 'instructor-missing-name';
    }
    for (const key of ['dayPlan', 'freeSlots']) {
        const v = data[key];
        if (v !== undefined && v !== null && (typeof v !== 'object' || Array.isArray(v))) return `${key}-not-object`;
    }
    if (data.version !== undefined && data.version !== null &&
        (typeof data.version !== 'number' || !Number.isFinite(data.version))) return 'version-not-number';
    return null;
}

// قراءة جسم الطلب بحد حجم صارم؛ التجاوز يرد 413 دون تراكم في الذاكرة
function readBody(req, res, onBody) {
    const chunks = [];
    let size = 0;
    let rejected = false;
    req.on('data', chunk => {
        if (rejected) return;
        size += chunk.length;
        if (size > MAX_BODY_BYTES) {
            rejected = true;
            res.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ error: 'payload-too-large', maxBytes: MAX_BODY_BYTES }));
            req.destroy();
            return;
        }
        chunks.push(chunk);
    });
    req.on('end', () => {
        if (!rejected) onBody(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', () => { rejected = true; });
}

// حد محاولات تسجيل الدخول الفاشلة لكل IP
const AUTH_FAIL_LIMIT = 10;
const AUTH_WINDOW_MS = 5 * 60 * 1000;
const AUTH_BLOCK_MS = 5 * 60 * 1000;
const authFailures = new Map(); // ip -> { fails: [timestamps], blockedUntil }

function authBlockedForMs(req) {
    const rec = authFailures.get(req.socket?.remoteAddress || 'unknown');
    if (!rec || !rec.blockedUntil) return 0;
    const remaining = rec.blockedUntil - Date.now();
    return remaining > 0 ? remaining : 0;
}

function recordAuthFailure(req) {
    const ip = req.socket?.remoteAddress || 'unknown';
    const now = Date.now();
    const rec = authFailures.get(ip) || { fails: [], blockedUntil: 0 };
    rec.fails = rec.fails.filter(t => now - t < AUTH_WINDOW_MS);
    rec.fails.push(now);
    if (rec.fails.length >= AUTH_FAIL_LIMIT) {
        rec.blockedUntil = now + AUTH_BLOCK_MS;
        rec.fails = [];
    }
    authFailures.set(ip, rec);
}

function clearAuthFailures(req) {
    authFailures.delete(req.socket?.remoteAddress || 'unknown');
}

function isAuthorized(req) {
    const password = process.env.APP_PASSWORD;
    if (!password) return true;
    const username = process.env.APP_USERNAME || 'admin';
    const header = req.headers.authorization || '';
    if (!header.startsWith('Basic ')) return false;
    const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
    return decoded === `${username}:${password}`;
}

// استخراج عناوين IP المحلية للمشاركة عبر الشبكة
function getLocalIps() {
    const nets = os.networkInterfaces();
    const ips = [];
    for (const name of Object.keys(nets)) {
        for (const net of nets[name]) {
            if (net.family === 'IPv4' && !net.internal) {
                ips.push(net.address);
            }
        }
    }
    return ips;
}

// MIME Types للملفات الثابتة
const MIME_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.pdf': 'application/pdf',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf'
};

// إنشاء خادم HTTP
const server = http.createServer((req, res) => {
    if (req.url === '/healthz' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, database: databaseStatus() }));
        return;
    }
    const blockedMs = authBlockedForMs(req);
    if (blockedMs > 0) {
        res.writeHead(429, { 'Retry-After': String(Math.ceil(blockedMs / 1000)) });
        res.end('Too many failed login attempts');
        return;
    }
    if (!isAuthorized(req)) {
        if ((req.headers.authorization || '').startsWith('Basic ')) recordAuthFailure(req);
        res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="SDI Schedule Analyzer"' });
        res.end('Authentication required');
        return;
    }
    clearAuthFailures(req);
    // CORS لنفس الأصل فقط بدل *
    res.setHeader('Vary', 'Origin');
    const origin = req.headers.origin;
    if (origin) {
        try {
            if (new URL(origin).host === req.headers.host) {
                res.setHeader('Access-Control-Allow-Origin', origin);
                res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
                res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
            }
        } catch (e) { /* Origin غير صالح: لا سماح CORS */ }
    }

    if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
    }

    const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = parsedUrl.pathname;

    // --- واجهات البرمجة REST API ---
    if (pathname === '/api/state' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(appState));
        return;
    }

    if (pathname === '/api/state' && req.method === 'POST') {
        readBody(req, res, (body) => {
            try {
                const data = JSON.parse(body);
                const invalid = validateStatePayload(data);
                if (invalid) {
                    res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
                    res.end(JSON.stringify({ error: 'invalid-state', reason: invalid }));
                    return;
                }
                if (isStaleSyncAfterWipe(data.version)) {
                    res.writeHead(409, { 'Content-Type': 'application/json; charset=utf-8' });
                    res.end(JSON.stringify({ error: 'stale-state-after-wipe', state: appState }));
                    return;
                }
                if (isStaleVersion(data.version)) {
                    res.writeHead(409, { 'Content-Type': 'application/json; charset=utf-8' });
                    res.end(JSON.stringify({ error: 'stale-state-version', state: appState }));
                    return;
                }
                {
                    appState.wiped = data.instructors.length === 0 && data.wiped === true;
                    appState.instructors = data.instructors;
                    if (data.activeFileName) appState.activeFileName = data.activeFileName;
                    if (data.activeFileTime) appState.activeFileTime = data.activeFileTime;
                    if (data.dayPlan !== undefined) appState.dayPlan = data.dayPlan;
                    if (data.dayPlanFileName) appState.dayPlanFileName = data.dayPlanFileName;
                    if (data.dayPlanFileTime) appState.dayPlanFileTime = data.dayPlanFileTime;
                    if (data.freeSlots !== undefined) appState.freeSlots = data.freeSlots;
                    if (data.freeSlotsFileName) appState.freeSlotsFileName = data.freeSlotsFileName;
                    if (data.freeSlotsFileTime) appState.freeSlotsFileTime = data.freeSlotsFileTime;
                    appState.lastUpdatedBy = data.user || data.clientId || 'مستخدم';
                    appState.updatedAt = new Date().toISOString();
                    appState.version = (appState.version || 1) + 1;
                    
                    saveStateToDisk(data.action || 'تحديث البيانات');

                    broadcastMessage({
                        type: 'STATE_UPDATED',
                        payload: appState,
                        senderId: data.clientId,
                        action: data.action || 'تحديث البيانات'
                    }, data.clientId);

                    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
                    res.end(JSON.stringify({ success: true, version: appState.version }));
                }
            } catch (e) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: e.message }));
            }
        });
        return;
    }

    if (pathname === '/api/reset' && req.method === 'POST') {
        readBody(req, res, async (body) => {
            let resetType = 'slots';
            try {
                if (body) {
                    const parsed = JSON.parse(body);
                    if (parsed.type) resetType = parsed.type;
                }
            } catch (e) {}

            let actionDesc = 'تصفير الحصص بالكامل (0% إشغال)';

            if (resetType === 'wipe') {
                // مسح جميع البيانات وتصفير القاعدة: المدربون وDay Plan وFree Slots
                // وأسماء/أوقات الملفات، ثم جداول Neon وسجل الحالات وسجلات التقارير.
                actionDesc = 'مسح جميع البيانات وتصفير القاعدة';
                appState = buildWipedState(appState.version, actionDesc);
                // كتابة JSON المحلي بالحالة الفارغة دون إدراج سجل حالة جديد في Neon،
                // ثم تصفير جداول القاعدة فعلياً وانتظار اكتماله قبل الرد والبث.
                saveStateToDisk(actionDesc, false);
                const dbResult = await clearDatabase(appState, actionDesc);
                broadcastMessage({
                    type: 'STATE_UPDATED',
                    payload: appState,
                    action: actionDesc
                });
                res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ success: true, resetType, databaseCleared: dbResult.cleared, state: appState }));
                return;
            } else if (resetType === 'default') {
                appState.wiped = false;
                appState.instructors = JSON.parse(JSON.stringify(defaultInstructors));
                appState.activeFileName = "بيانات عيّنة — ليست ملفًا رسميًا";
                appState.activeFileTime = "";
                actionDesc = 'استعادة بيانات العيّنة (ليست ملفًا رسميًا)';
            } else {
                appState.wiped = false;
                // 'slots': تصفير كافة الحصص لجميع المدربين ليصبح الإشغال 0%
                appState.instructors.forEach(inst => {
                    inst.occupied = 0;
                    inst.empty = inst.capacity;
                    inst.rate = "0.0";
                    if (Array.isArray(inst.fullSchedule)) {
                        inst.fullSchedule.forEach(s => {
                            s.sat = 'empty';
                            s.sun = 'empty';
                        });
                    }
                    if (Array.isArray(inst.slotsRows)) {
                        inst.slotsRows.forEach(r => {
                            r.sat = 'خالية';
                            r.sun = 'خالية';
                        });
                    }
                });
                appState.activeFileTime = "⚡ تم تصفير كافة الحصص (0% إشغال)";
                actionDesc = 'تصفير وتفريغ كافة الحصص بالكامل (0% إشغال)';
            }

            appState.lastUpdatedBy = actionDesc;
            appState.updatedAt = new Date().toISOString();
            appState.version = (appState.version || 1) + 1;

            saveStateToDisk(actionDesc);

            broadcastMessage({
                type: 'STATE_UPDATED',
                payload: appState,
                action: actionDesc
            });

            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ success: true, resetType, state: appState }));
        });
        return;
    }

    if (pathname === '/api/info' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
            port: PORT,
            onlineUsers: wss.clients.size,
            localIps: getLocalIps(),
            instructorsCount: appState.instructors.length,
            version: appState.version,
            updatedAt: appState.updatedAt,
            database: databaseStatus()
        }));
        return;
    }

    // --- خدمة الملفات الثابتة (Static Files) ---
    let safePath = path.normalize(decodeURIComponent(pathname)).replace(/^(\.\.[\/\\])+/, '');
    if (safePath === '/' || safePath === '\\') {
        safePath = '/index.html';
    }

    const filePath = path.join(ROOT_DIR, safePath);

    fs.stat(filePath, (err, stats) => {
        if (err || !stats.isFile()) {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('404 Not Found');
            return;
        }

        const ext = path.extname(filePath).toLowerCase();
        const contentType = MIME_TYPES[ext] || 'application/octet-stream';

        res.writeHead(200, {
            'Content-Type': contentType,
            'Cache-Control': 'no-cache, no-store, must-revalidate'
        });

        const stream = fs.createReadStream(filePath);
        stream.pipe(res);
    });
});

// إنشاء خادم WebSocket
const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: MAX_BODY_BYTES,
    verifyClient: (info, done) => {
        if (authBlockedForMs(info.req) > 0) return done(false, 429, 'Too many failed login attempts');
        if (!isAuthorized(info.req)) {
            if ((info.req.headers.authorization || '').startsWith('Basic ')) recordAuthFailure(info.req);
            return done(false, 401, 'Authentication required');
        }
        clearAuthFailures(info.req);
        done(true);
    }
});

function broadcastMessage(data, excludeClientId = null) {
    const raw = JSON.stringify(data);
    wss.clients.forEach(client => {
        if (client.readyState === WebSocket.OPEN) {
            if (!excludeClientId || client.clientId !== excludeClientId) {
                client.send(raw);
            }
        }
    });
}

function broadcastOnlineUsers() {
    const count = wss.clients.size;
    const msg = JSON.stringify({
        type: 'ONLINE_USERS_COUNT',
        count: count
    });
    wss.clients.forEach(client => {
        if (client.readyState === WebSocket.OPEN) {
            client.send(msg);
        }
    });
}

wss.on('connection', (ws, req) => {
    const clientIp = req.socket.remoteAddress;
    ws.clientId = 'client_' + Math.random().toString(36).substring(2, 9);
    ws.isAlive = true;

    console.log(`[SDI Realtime] New user connected (${ws.clientId}) from ${clientIp}. Total online: ${wss.clients.size}`);

    ws.send(JSON.stringify({
        type: 'INIT_STATE',
        clientId: ws.clientId,
        payload: appState,
        onlineUsers: wss.clients.size,
        localIps: getLocalIps(),
        port: PORT
    }));

    broadcastOnlineUsers();

    ws.on('pong', () => {
        ws.isAlive = true;
    });

    ws.on('message', (message) => {
        try {
            const data = JSON.parse(message.toString());

            if (data.type === 'SYNC_STATE') {
                const invalid = validateStatePayload(data.payload);
                if (invalid) {
                    ws.send(JSON.stringify({ type: 'STATE_REJECTED', error: 'invalid-state', reason: invalid, payload: appState }));
                } else if (isStaleSyncAfterWipe(data.payload.version)) {
                    ws.send(JSON.stringify({ type: 'STATE_REJECTED', error: 'stale-state-after-wipe', payload: appState, action: 'مسح جميع البيانات وتصفير القاعدة' }));
                } else if (isStaleVersion(data.payload.version)) {
                    ws.send(JSON.stringify({ type: 'STATE_REJECTED', error: 'stale-state-version', payload: appState }));
                } else {
                    appState.wiped = data.payload.instructors.length === 0 && data.payload.wiped === true;
                    appState.instructors = data.payload.instructors;
                    if (SDIMasterRoster && Array.isArray(appState.instructors)) {
                        appState.instructors.forEach(inst => {
                            if (SDIMasterRoster.isFlexibleRole(inst)) {
                                SDIMasterRoster.pruneSupervisorSchedule(inst);
                            }
                        });
                    }
                    if (data.payload.activeFileName) appState.activeFileName = data.payload.activeFileName;
                    if (data.payload.activeFileTime) appState.activeFileTime = data.payload.activeFileTime;
                    if (data.payload.dayPlan !== undefined) appState.dayPlan = data.payload.dayPlan;
                    if (data.payload.dayPlanFileName) appState.dayPlanFileName = data.payload.dayPlanFileName;
                    if (data.payload.dayPlanFileTime) appState.dayPlanFileTime = data.payload.dayPlanFileTime;
                    if (data.payload.freeSlots !== undefined) appState.freeSlots = data.payload.freeSlots;
                    if (data.payload.freeSlotsFileName) appState.freeSlotsFileName = data.payload.freeSlotsFileName;
                    if (data.payload.freeSlotsFileTime) appState.freeSlotsFileTime = data.payload.freeSlotsFileTime;
                    appState.lastUpdatedBy = data.userName || ws.clientId;
                    appState.updatedAt = new Date().toISOString();
                    appState.version = (appState.version || 1) + 1;

                    saveStateToDisk(data.action || 'تحديث البيانات');

                    console.log(`[SDI Realtime] State updated by ${ws.clientId} (action: ${data.action || 'update'}). Broadcasting to ${wss.clients.size} clients.`);

                    // إقرار للمرسل برقم النسخة الجديد حتى لا تُرفض مزامنته التالية كقديمة
                    ws.send(JSON.stringify({ type: 'STATE_SAVED', version: appState.version }));

                    broadcastMessage({
                        type: 'STATE_UPDATED',
                        payload: appState,
                        senderId: ws.clientId,
                        action: data.action || 'تحديث البيانات'
                    }, ws.clientId);
                }
            } else if (data.type === 'PING') {
                ws.send(JSON.stringify({ type: 'PONG' }));
            }
        } catch (err) {
            console.error('[SDI Realtime] Error handling message:', err.message);
        }
    });

    ws.on('close', () => {
        console.log(`[SDI Realtime] User disconnected (${ws.clientId}). Remaining online: ${wss.clients.size}`);
        broadcastOnlineUsers();
    });

    ws.on('error', (err) => {
        console.error(`[SDI Realtime] WebSocket error (${ws.clientId}):`, err.message);
    });
});

const interval = setInterval(() => {
    wss.clients.forEach(ws => {
        if (ws.isAlive === false) {
            return ws.terminate();
        }
        ws.isAlive = false;
        ws.ping();
    });
}, 30000);

wss.on('close', () => {
    clearInterval(interval);
});

async function startServer() {
    const dbState = await initDatabase();
    if (dbState && Array.isArray(dbState.instructors) && (dbState.instructors.length > 0 || dbState.wiped)) {
        if ((dbState.version || 0) >= (appState.version || 0)) {
            appState = dbState;
            console.log(`[SDI DB] Loaded online state v${appState.version} from Neon.`);
        } else {
            queueSaveState(appState, 'Seed Neon from newer local state');
        }
    } else if (databaseStatus().connected) {
        queueSaveState(appState, 'Initial Neon seed');
    }

    server.listen(PORT, '0.0.0.0', () => {
    const localIps = getLocalIps();
    console.log('================================================================');
    console.log(`🚀 خادم نظام تقارير الحصص والتزامن اللحظي المباشر يعمل بنجاح!`);
    console.log(`📍 الرابط المحلي على جهازك:  http://localhost:${PORT}`);
    localIps.forEach(ip => {
        console.log(`🌐 رابط المشاركة مع أجهزة الشبكة: http://${ip}:${PORT}`);
    });
    console.log('⚡ تقنية التزامن المباشر: WebSocket ثنائي الاتجاه نشط على /ws');
    console.log('👥 التحديث التلقائي مفعّل فورياً لجميع المستخدمين المتصلين!');
    console.log('================================================================');
    });
}

startServer().catch(err => {
    console.error('[SDI Server] Startup failed:', err);
    process.exit(1);
});
