/**
 * خادم نظام تقارير الحصص الرسمي والتزامن اللحظي متعدد المستخدمين
 * Sharjah Driving Institute (SDI) - Schedule Analyzer Realtime Server
 *
 * الميزات:
 * 1. تقديم ملفات النظام والمحرر (Static File Server) بقائمة سماح صريحة.
 * 2. تزامن فوري ثنائي الاتجاه عبر WebSocket بين جميع المستخدمين والأجهزة المتصلة.
 * 3. حفظ الحالة المركزية المشتركة في Neon (إن هيئت) وdata/app-state.json،
 *    ولا يُقرّ الحفظ للعميل إلا بعد اكتمال كتابة Neon فعليًا.
 * 4. دعم تعدد المستخدمين على نفس الشبكة المحلية (LAN / Wi-Fi).
 *
 * قرارات أمنية (2026-12-24):
 * - Origin: أصل خارجي على POST/WebSocket يُرفض دائمًا (403). غياب Origin
 *   يُقبل فقط مع مصادقة Basic صحيحة، أو في الوضع المحلي بلا APP_PASSWORD
 *   (المتصفحات ترسل Origin دائمًا في POST/WS، فحماية CSRF قائمة؛ والغياب
 *   يعني عميلًا غير متصفح). Sec-Fetch-Site: cross-site يُرفض أيضًا.
 * - Fail-closed: بيئة إنتاج (NODE_ENV=production أو DATABASE_URL موجود)
 *   بلا APP_PASSWORD = رفض إقلاع. محليًا يُسمح مع تحذير صريح في السجل.
 * - أخطاء API بصيغة Problem Details (RFC 9457) مع حقل error القديم توافقًا.
 *
 * تطوير: م/ محمود محمد
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib');
const crypto = require('crypto');
const { WebSocketServer, WebSocket } = require('ws');
const {
    initDatabase, queueSaveState, clearDatabase, databaseStatus,
    setReconnectHandler, flushSaveQueue, closeDatabase
} = require('./db');

const PORT = process.env.PORT || 5173;
const MAX_BODY_BYTES = 5 * 1024 * 1024; // حد حجم جسم الطلب/رسالة WebSocket
const ROOT_DIR = __dirname;
const DATA_DIR = path.join(ROOT_DIR, 'data');
const STATE_FILE = process.env.SDI_STATE_FILE || path.join(DATA_DIR, 'app-state.json');
const SAVE_TIMEOUT_MS = parseInt(process.env.SDI_SAVE_TIMEOUT_MS || '8000', 10) || 8000;
const TRUST_PROXY = process.env.TRUST_PROXY === '1' || process.env.TRUST_PROXY === 'true';

function logEvent(event, fields = {}) {
    console.log(JSON.stringify({ ts: new Date().toISOString(), event, ...fields }));
}

// --- Fail-closed: لا إقلاع إنتاجي بلا كلمة مرور ---
const IS_PRODUCTION = process.env.NODE_ENV === 'production' || !!process.env.DATABASE_URL;
if (!process.env.APP_PASSWORD) {
    if (IS_PRODUCTION) {
        console.error(JSON.stringify({
            ts: new Date().toISOString(), event: 'startup_refused',
            reason: 'APP_PASSWORD is required in production (NODE_ENV=production or DATABASE_URL set); refusing to start without authentication'
        }));
        process.exit(1);
    }
    logEvent('auth_disabled_local_warning', {
        message: 'APP_PASSWORD not set: running WITHOUT authentication (local development only)'
    });
}

// التأكد من وجود مجلد البيانات. فشل إنشائه (صلاحيات حاوية مثلًا) لا يجب
// أن يُسقط الخادم: Neon مصدر الحقيقة عند تهيئته، والملف المحلي احتياطي.
try {
    if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
    }
} catch (e) {
    logEvent('data_dir_unavailable', { message: e.message });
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
    writeStateFile();
}

function writeStateFile() {
    try {
        fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
        fs.writeFileSync(STATE_FILE, JSON.stringify(appState, null, 2), 'utf8');
        return true;
    } catch (err) {
        logEvent('state_file_write_failed', { message: err.message });
        return false;
    }
}

/**
 * Persist current in-memory state and WAIT for the result.
 * Resolves { saved: true } only after Neon commits (when configured) or the
 * local JSON file is written (when not). On final failure resolves
 * { saved: false, reason } — in-memory state is kept either way.
 */
async function persistState(action = '', { queueDb = true } = {}) {
    const diskOk = writeStateFile();
    if (!queueDb) return { saved: diskOk, persisted: 'local' };
    const dbResult = await Promise.race([
        queueSaveState(appState, action),
        new Promise(r => setTimeout(() => r({ saved: false, reason: 'save-timeout' }), SAVE_TIMEOUT_MS))
    ]);
    if (dbResult.saved) return dbResult;
    logEvent('save_not_persisted', { reason: dbResult.reason, version: appState.version });
    return dbResult;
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

// ---------- ترويسات أمنية على كل رد ----------
// CSP: script-src 'self' (الواجهة تزيل onclick المضمّنة)؛ style يحتاج
// 'unsafe-inline' لسمات style الديناميكية + خطوط Google؛ worker PDF من
// نفس الأصل (vendor/) مع blob احتياطًا؛ صور data/blob للتصدير والشعار.
const CSP = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: blob:",
    "connect-src 'self'",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'"
].join('; ');

function isHttpsRequest(req) {
    if (req.socket && req.socket.encrypted) return true;
    // خلف بروكسي TLS (Suga/Render): X-Forwarded-Proto. تزييفها لا يضر:
    // المتصفح يتجاهل HSTS الواصل عبر HTTP أصلًا.
    const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
    return proto === 'https';
}

function applySecurityHeaders(req, res) {
    res.setHeader('Content-Security-Policy', CSP);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    if (isHttpsRequest(req)) {
        res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
}

// ---------- ردود JSON مع gzip + Problem Details ----------
function sendJson(req, res, status, obj, extraHeaders = {}) {
    const body = Buffer.from(JSON.stringify(obj), 'utf8');
    const headers = {
        'Content-Type': extraHeaders['Content-Type'] || 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        ...extraHeaders
    };
    const acceptEncoding = String(req.headers['accept-encoding'] || '');
    if (body.length > 1024 && /\bgzip\b/.test(acceptEncoding)) {
        zlib.gzip(body, (err, compressed) => {
            if (err || res.writableEnded) {
                if (!res.writableEnded) { res.writeHead(status, headers); res.end(body); }
                return;
            }
            res.writeHead(status, {
                ...headers,
                'Content-Encoding': 'gzip',
                'Content-Length': compressed.length,
                'Vary': 'Accept-Encoding'
            });
            res.end(compressed);
        });
        return;
    }
    res.writeHead(status, { ...headers, 'Content-Length': body.length });
    res.end(body);
}

// RFC 9457 Problem Details + حقل error القديم حتى لا ينكسر العميل الحالي
function sendProblem(req, res, status, code, title, detail, extra = {}, extraHeaders = {}) {
    sendJson(req, res, status, {
        type: `urn:sdi:problem:${code}`,
        title,
        status,
        detail,
        instance: (req.url || '').split('?')[0],
        error: code,
        ...extra
    }, { 'Content-Type': 'application/problem+json; charset=utf-8', ...extraHeaders });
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
            sendProblem(req, res, 413, 'payload-too-large', 'Payload Too Large',
                `Request body exceeds ${MAX_BODY_BYTES} bytes.`, { maxBytes: MAX_BODY_BYTES });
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
const authSuccessLoggedAt = new Map(); // ip -> ts (تسجيل نجاح واحد كل 10 دقائق لكل IP)

function clientIp(req) {
    return req.socket?.remoteAddress || 'unknown';
}

function authBlockedForMs(req) {
    const rec = authFailures.get(clientIp(req));
    if (!rec || !rec.blockedUntil) return 0;
    const remaining = rec.blockedUntil - Date.now();
    return remaining > 0 ? remaining : 0;
}

function recordAuthFailure(req) {
    const ip = clientIp(req);
    const now = Date.now();
    const rec = authFailures.get(ip) || { fails: [], blockedUntil: 0 };
    rec.fails = rec.fails.filter(t => now - t < AUTH_WINDOW_MS);
    rec.fails.push(now);
    if (rec.fails.length >= AUTH_FAIL_LIMIT) {
        rec.blockedUntil = now + AUTH_BLOCK_MS;
        rec.fails = [];
        logEvent('auth_blocked', { ip, blockMs: AUTH_BLOCK_MS });
    }
    authFailures.set(ip, rec);
}

function clearAuthFailures(req) {
    authFailures.delete(clientIp(req));
}

function logAuthSuccess(req) {
    if (!process.env.APP_PASSWORD) return;
    const ip = clientIp(req);
    const last = authSuccessLoggedAt.get(ip) || 0;
    if (Date.now() - last < 10 * 60 * 1000) return;
    authSuccessLoggedAt.set(ip, Date.now());
    logEvent('auth_success', { ip, user: process.env.APP_USERNAME || 'admin' });
}

function isAuthorized(req) {
    const password = process.env.APP_PASSWORD;
    if (!password) return true;
    const username = process.env.APP_USERNAME || 'admin';
    const header = req.headers.authorization || '';
    if (!header.startsWith('Basic ')) return false;
    const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
    const expected = Buffer.from(`${username}:${password}`, 'utf8');
    const actual = Buffer.from(decoded, 'utf8');
    // مقارنة ثابتة الزمن عبر تجزئة حتى لا يتسرب الطول
    const a = crypto.createHash('sha256').update(actual).digest();
    const b = crypto.createHash('sha256').update(expected).digest();
    return crypto.timingSafeEqual(a, b);
}

// ---------- فحص Origin صارم ----------
function effectiveHost(req) {
    if (TRUST_PROXY && req.headers['x-forwarded-host']) {
        return String(req.headers['x-forwarded-host']).split(',')[0].trim();
    }
    return req.headers.host || '';
}

/**
 * Returns true when the request may proceed.
 * Foreign Origin -> always rejected. Missing Origin -> allowed only with
 * valid Basic auth, or in local no-password mode (see header decision).
 */
function originAllowed(req) {
    const fetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    if (fetchSite === 'cross-site') return false;
    const origin = req.headers.origin;
    if (!origin) {
        return !process.env.APP_PASSWORD || isAuthorized(req);
    }
    try {
        return new URL(origin).host === effectiveHost(req);
    } catch (e) {
        return false;
    }
}

function hasJsonContentType(req) {
    const ct = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    return ct === 'application/json' || ct.endsWith('+json');
}

function requestHasBody(req) {
    const len = parseInt(req.headers['content-length'] || '0', 10);
    return len > 0 || !!req.headers['transfer-encoding'];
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
    '.mjs': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.map': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf'
};
const COMPRESSIBLE = new Set(['.html', '.css', '.js', '.mjs', '.json', '.map', '.svg']);

// قائمة سماح الملفات العامة فقط: index.html وcss/ وjs/ وvendor/ وassets/
// كل ما عداها (data/ والكود والاختبارات و.env...) 404 حتى مع المصادقة.
const PUBLIC_DIRS = ['css', 'js', 'vendor', 'assets'];
const PUBLIC_EXTENSIONS = new Set(Object.keys(MIME_TYPES));

function resolvePublicFile(pathname) {
    let decoded;
    try { decoded = decodeURIComponent(pathname); } catch (e) { return null; }
    if (decoded.includes('\\') || decoded.includes('\0')) return null;
    if (decoded === '/' || decoded === '/index.html') {
        return path.join(ROOT_DIR, 'index.html');
    }
    const segments = decoded.split('/').filter(Boolean);
    if (segments.length < 2) return null;
    if (!PUBLIC_DIRS.includes(segments[0])) return null;
    if (segments.some(s => s === '.' || s === '..' || s.startsWith('.'))) return null;
    const ext = path.extname(segments[segments.length - 1]).toLowerCase();
    if (!PUBLIC_EXTENSIONS.has(ext)) return null;
    const filePath = path.join(ROOT_DIR, ...segments);
    const allowedRoot = path.join(ROOT_DIR, segments[0]);
    if (filePath !== allowedRoot && !filePath.startsWith(allowedRoot + path.sep)) return null;
    return filePath;
}

// أصول واجهة ثابتة (css/js/vendor/assets) تُقدَّم دون مصادقة: بعض
// المتصفحات لا تعيد إرسال Basic Auth للموارد الفرعية فتظهر الصفحة
// نصًا عاريًا بلا تنسيق. هي كود واجهة فقط بلا بيانات، والمستودع عام.
// index.html والبيانات وAPI وWebSocket تبقى محمية.
function isPublicAsset(pathname) {
    if (pathname === '/' || pathname === '/index.html') return false;
    return resolvePublicFile(pathname) !== null;
}

function serveStatic(req, res, pathname) {
    const filePath = resolvePublicFile(pathname);
    if (!filePath) {
        sendProblem(req, res, 404, 'not-found', 'Not Found', 'The requested resource does not exist.');
        return;
    }
    fs.stat(filePath, (err, stats) => {
        if (err || !stats.isFile()) {
            sendProblem(req, res, 404, 'not-found', 'Not Found', 'The requested resource does not exist.');
            return;
        }
        const ext = path.extname(filePath).toLowerCase();
        const contentType = MIME_TYPES[ext] || 'application/octet-stream';
        const isHtml = ext === '.html';
        const etag = `"${stats.size.toString(16)}-${Math.floor(stats.mtimeMs).toString(16)}"`;
        // HTML: إعادة تحقق دائمًا. أصول ثابتة: max-age قصير مع إعادة تحقق
        // (لا بصمات في أسماء الملفات، فلا كاش طويل خطير).
        const cacheControl = isHtml
            ? 'no-cache, must-revalidate'
            : 'public, max-age=3600, must-revalidate';

        if (req.headers['if-none-match'] === etag) {
            res.writeHead(304, { 'ETag': etag, 'Cache-Control': cacheControl });
            res.end();
            return;
        }

        const headers = {
            'Content-Type': contentType,
            'Cache-Control': cacheControl,
            'ETag': etag,
            'Last-Modified': stats.mtime.toUTCString(),
            'Vary': 'Accept-Encoding'
        };
        if (req.method === 'HEAD') {
            res.writeHead(200, { ...headers, 'Content-Length': stats.size });
            res.end();
            return;
        }
        const acceptEncoding = String(req.headers['accept-encoding'] || '');
        const stream = fs.createReadStream(filePath);
        stream.on('error', () => {
            if (!res.headersSent) {
                sendProblem(req, res, 500, 'internal-error', 'Internal Server Error', 'Failed to read the requested file.');
            } else {
                res.destroy();
            }
        });
        if (COMPRESSIBLE.has(ext) && stats.size > 1024 && /\bgzip\b/.test(acceptEncoding)) {
            res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip' });
            stream.pipe(zlib.createGzip()).pipe(res);
        } else {
            res.writeHead(200, { ...headers, 'Content-Length': stats.size });
            stream.pipe(res);
        }
    });
}

function applyStatePayload(data, updatedBy) {
    appState.wiped = data.instructors.length === 0 && data.wiped === true;
    appState.instructors = data.instructors;
    if (SDIMasterRoster && Array.isArray(appState.instructors)) {
        appState.instructors.forEach(inst => {
            if (SDIMasterRoster.isFlexibleRole(inst)) {
                SDIMasterRoster.pruneSupervisorSchedule(inst);
            }
        });
    }
    if (data.activeFileName) appState.activeFileName = data.activeFileName;
    if (data.activeFileTime) appState.activeFileTime = data.activeFileTime;
    if (data.dayPlan !== undefined) appState.dayPlan = data.dayPlan;
    if (data.dayPlanFileName) appState.dayPlanFileName = data.dayPlanFileName;
    if (data.dayPlanFileTime) appState.dayPlanFileTime = data.dayPlanFileTime;
    if (data.freeSlots !== undefined) appState.freeSlots = data.freeSlots;
    if (data.freeSlotsFileName) appState.freeSlotsFileName = data.freeSlotsFileName;
    if (data.freeSlotsFileTime) appState.freeSlotsFileTime = data.freeSlotsFileTime;
    appState.lastUpdatedBy = updatedBy;
    appState.updatedAt = new Date().toISOString();
    appState.version = (appState.version || 1) + 1;
}

// إنشاء خادم HTTP
const server = http.createServer((req, res) => {
    applySecurityHeaders(req, res);
    const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = parsedUrl.pathname;

    // فحص صحة عام: لا تفاصيل خطأ ولا معلومات داخلية، و503 عند انقطاع
    // قاعدة مهيأة. الحقول التي تعتمد عليها المراقبة محفوظة.
    if (pathname === '/healthz' && req.method === 'GET') {
        const db = databaseStatus();
        const dbDown = db.configured && !db.connected;
        const ok = !dbDown && db.saveHealthy;
        sendJson(req, res, dbDown ? 503 : 200, {
            ok,
            database: {
                configured: db.configured,
                connected: db.connected,
                saveHealthy: db.saveHealthy
            }
        });
        return;
    }

    // فحص Origin قبل المصادقة لطلبات تغيير الحالة
    if ((req.method === 'POST' || req.method === 'OPTIONS') && !originAllowed(req)) {
        logEvent('origin_rejected', { ip: clientIp(req), method: req.method, path: pathname, origin: req.headers.origin || null });
        sendProblem(req, res, 403, 'origin-rejected', 'Forbidden', 'Cross-origin requests are not allowed.');
        return;
    }

    // أصول الواجهة الثابتة دون مصادقة (انظر isPublicAsset)
    if ((req.method === 'GET' || req.method === 'HEAD') && isPublicAsset(pathname)) {
        serveStatic(req, res, pathname);
        return;
    }

    const blockedMs = authBlockedForMs(req);
    if (blockedMs > 0) {
        sendProblem(req, res, 429, 'too-many-auth-failures', 'Too Many Requests',
            'Too many failed login attempts. Try again later.', {},
            { 'Retry-After': String(Math.ceil(blockedMs / 1000)) });
        return;
    }
    if (!isAuthorized(req)) {
        if ((req.headers.authorization || '').startsWith('Basic ')) {
            recordAuthFailure(req);
            logEvent('auth_failure', { ip: clientIp(req), path: pathname });
        }
        sendProblem(req, res, 401, 'authentication-required', 'Unauthorized',
            'Authentication required.', {},
            { 'WWW-Authenticate': 'Basic realm="SDI Schedule Analyzer"' });
        return;
    }
    clearAuthFailures(req);
    logAuthSuccess(req);

    // CORS لنفس الأصل فقط بدل *
    res.setHeader('Vary', 'Origin, Accept-Encoding');
    const origin = req.headers.origin;
    if (origin) {
        try {
            if (new URL(origin).host === effectiveHost(req)) {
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

    // POST ذو جسم يشترط JSON
    if (req.method === 'POST' && requestHasBody(req) && !hasJsonContentType(req)) {
        sendProblem(req, res, 415, 'unsupported-media-type', 'Unsupported Media Type',
            'POST requests with a body must use Content-Type: application/json.');
        return;
    }

    // --- واجهات البرمجة REST API ---
    if (pathname === '/api/state' && req.method === 'GET') {
        sendJson(req, res, 200, appState);
        return;
    }

    if (pathname === '/api/state' && req.method === 'POST') {
        readBody(req, res, async (body) => {
            let data;
            try {
                data = JSON.parse(body);
            } catch (e) {
                sendProblem(req, res, 400, 'malformed-json', 'Bad Request', 'Request body is not valid JSON.');
                return;
            }
            const invalid = validateStatePayload(data);
            if (invalid) {
                sendProblem(req, res, 400, 'invalid-state', 'Bad Request',
                    'State payload failed validation.', { reason: invalid });
                return;
            }
            if (isStaleSyncAfterWipe(data.version)) {
                sendProblem(req, res, 409, 'stale-state-after-wipe', 'Conflict',
                    'This copy predates a full wipe; reload the current state.', { state: appState });
                return;
            }
            if (isStaleVersion(data.version)) {
                sendProblem(req, res, 409, 'stale-state-version', 'Conflict',
                    'A newer state exists on the server; reload before saving.', { state: appState });
                return;
            }
            applyStatePayload(data, data.user || data.clientId || 'مستخدم');
            const action = data.action || 'تحديث البيانات';
            broadcastMessage({
                type: 'STATE_UPDATED',
                payload: appState,
                senderId: data.clientId,
                action
            }, data.clientId);
            // الإقرار بعد اكتمال كتابة Neon فعليًا
            const result = await persistState(action);
            if (!result.saved) {
                sendProblem(req, res, 503, 'state-not-persisted', 'Service Unavailable',
                    'State was applied in memory but could not be persisted to the database yet. It will be re-saved when the database returns.',
                    { saved: false, version: appState.version, state: appState });
                return;
            }
            sendJson(req, res, 200, { success: true, saved: true, version: appState.version });
        });
        return;
    }

    if (pathname === '/api/reset' && req.method === 'POST') {
        readBody(req, res, async (body) => {
            let parsed;
            try {
                parsed = body ? JSON.parse(body) : null;
            } catch (e) {
                logEvent('reset_rejected', { ip: clientIp(req), reason: 'malformed-json' });
                sendProblem(req, res, 400, 'malformed-json', 'Bad Request', 'Request body is not valid JSON.');
                return;
            }
            const resetType = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
                ? parsed.type : undefined;
            if (!['wipe', 'default', 'slots'].includes(resetType)) {
                // نوع مجهول/مفقود: رفض صريح دون أي تصفير
                logEvent('reset_rejected', { ip: clientIp(req), reason: 'unknown-reset-type' });
                sendProblem(req, res, 422, 'unknown-reset-type', 'Unprocessable Entity',
                    'Reset type must be one of: wipe, default, slots. No state was changed.');
                return;
            }

            let actionDesc = 'تصفير الحصص بالكامل (0% إشغال)';

            if (resetType === 'wipe') {
                // مسح جميع البيانات وتصفير القاعدة: المدربون وDay Plan وFree Slots
                // وأسماء/أوقات الملفات، ثم جداول Neon وسجل الحالات وسجلات التقارير.
                actionDesc = 'مسح جميع البيانات وتصفير القاعدة';
                appState = buildWipedState(appState.version, actionDesc);
                writeStateFile();
                const dbResult = await clearDatabase(appState, actionDesc);
                logEvent('wipe_executed', { ip: clientIp(req), databaseCleared: !!dbResult.cleared, version: appState.version });
                broadcastMessage({
                    type: 'STATE_UPDATED',
                    payload: appState,
                    action: actionDesc
                });
                const db = databaseStatus();
                if (db.configured && !dbResult.cleared) {
                    sendProblem(req, res, 503, 'database-clear-failed', 'Service Unavailable',
                        'State was wiped in memory but the database could not be cleared yet.',
                        { saved: false, resetType, databaseCleared: false, version: appState.version, state: appState });
                    return;
                }
                sendJson(req, res, 200, { success: true, resetType, databaseCleared: dbResult.cleared, state: appState });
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

            logEvent('reset_executed', { ip: clientIp(req), resetType, version: appState.version });
            broadcastMessage({
                type: 'STATE_UPDATED',
                payload: appState,
                action: actionDesc
            });
            const result = await persistState(actionDesc);
            if (!result.saved) {
                sendProblem(req, res, 503, 'state-not-persisted', 'Service Unavailable',
                    'Reset was applied in memory but could not be persisted to the database yet.',
                    { saved: false, resetType, version: appState.version, state: appState });
                return;
            }
            sendJson(req, res, 200, { success: true, resetType, saved: true, state: appState });
        });
        return;
    }

    if (pathname === '/api/info' && req.method === 'GET') {
        sendJson(req, res, 200, {
            port: PORT,
            onlineUsers: wss.clients.size,
            localIps: getLocalIps(),
            instructorsCount: appState.instructors.length,
            version: appState.version,
            updatedAt: appState.updatedAt,
            database: databaseStatus()
        });
        return;
    }

    if (pathname.startsWith('/api/')) {
        const known = ['/api/state', '/api/reset', '/api/info'].includes(pathname);
        if (known) {
            sendProblem(req, res, 405, 'method-not-allowed', 'Method Not Allowed',
                `Method ${req.method} is not allowed on ${pathname}.`);
        } else {
            sendProblem(req, res, 404, 'not-found', 'Not Found', 'The requested API resource does not exist.');
        }
        return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendProblem(req, res, 405, 'method-not-allowed', 'Method Not Allowed',
            `Method ${req.method} is not allowed here.`);
        return;
    }

    // --- خدمة الملفات الثابتة (قائمة سماح فقط) ---
    serveStatic(req, res, pathname);
});

// إنشاء خادم WebSocket
const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: MAX_BODY_BYTES,
    verifyClient: (info, done) => {
        if (!originAllowed(info.req)) {
            logEvent('origin_rejected', {
                ip: clientIp(info.req), method: 'WS-UPGRADE', path: '/ws',
                origin: info.req.headers.origin || null
            });
            return done(false, 403, 'Cross-origin WebSocket connections are not allowed');
        }
        if (authBlockedForMs(info.req) > 0) return done(false, 429, 'Too many failed login attempts');
        if (!isAuthorized(info.req)) {
            if ((info.req.headers.authorization || '').startsWith('Basic ')) {
                recordAuthFailure(info.req);
                logEvent('auth_failure', { ip: clientIp(info.req), path: '/ws' });
            }
            return done(false, 401, 'Authentication required');
        }
        clearAuthFailures(info.req);
        logAuthSuccess(info.req);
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
    const clientIpAddr = req.socket.remoteAddress;
    ws.clientId = 'client_' + Math.random().toString(36).substring(2, 9);
    ws.isAlive = true;

    console.log(`[SDI Realtime] New user connected (${ws.clientId}) from ${clientIpAddr}. Total online: ${wss.clients.size}`);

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

    ws.on('message', async (message) => {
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
                    applyStatePayload(data.payload, data.userName || ws.clientId);
                    const action = data.action || 'تحديث البيانات';
                    const versionAtApply = appState.version;

                    console.log(`[SDI Realtime] State updated by ${ws.clientId} (action: ${action}). Broadcasting to ${wss.clients.size} clients.`);

                    broadcastMessage({
                        type: 'STATE_UPDATED',
                        payload: appState,
                        senderId: ws.clientId,
                        action
                    }, ws.clientId);

                    // إقرار الحفظ بعد اكتمال كتابة Neon فعليًا؛ عند الفشل
                    // النهائي إشعار ظاهر والحالة باقية في الذاكرة
                    const result = await persistState(action);
                    if (ws.readyState === WebSocket.OPEN) {
                        if (result.saved) {
                            ws.send(JSON.stringify({ type: 'STATE_SAVED', version: versionAtApply }));
                        } else {
                            ws.send(JSON.stringify({
                                type: 'STATE_SAVE_FAILED',
                                error: 'state-not-persisted',
                                reason: result.reason,
                                version: versionAtApply
                            }));
                        }
                    }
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

// عند عودة Neon بعد انقطاع: تبنّي نسخة القاعدة إن كانت أحدث، وإلا إعادة
// حفظ حالة الذاكرة (التي قد تحمل تعديلات لم تُحفظ أثناء الانقطاع)
setReconnectHandler(async (dbState) => {
    if (dbState && Array.isArray(dbState.instructors) &&
        (dbState.instructors.length > 0 || dbState.wiped) &&
        (dbState.version || 0) > (appState.version || 0)) {
        appState = dbState;
        writeStateFile();
        broadcastMessage({ type: 'STATE_UPDATED', payload: appState, action: 'استعادة الحالة من قاعدة البيانات' });
        logEvent('db_state_adopted', { version: appState.version });
    } else {
        const result = await queueSaveState(appState, 'إعادة حفظ بعد عودة قاعدة البيانات');
        logEvent('db_state_resaved', { saved: !!result.saved, version: appState.version });
    }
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
    logEvent('server_start', { port: Number(PORT), production: IS_PRODUCTION, database: databaseStatus().configured ? 'configured' : 'local-json' });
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

// إيقاف رشيق: إغلاق WS وHTTP وتفريغ أي حفظ معلّق قبل الخروج
let shuttingDown = false;
async function gracefulShutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    logEvent('server_shutdown_start', { signal });
    clearInterval(interval);
    wss.clients.forEach(ws => {
        try { ws.close(1001, 'Server shutting down'); } catch (e) { /* ignore */ }
    });
    const forceTimer = setTimeout(() => {
        wss.clients.forEach(ws => { try { ws.terminate(); } catch (e) { /* ignore */ } });
        if (server.closeAllConnections) server.closeAllConnections();
    }, 3000);
    if (forceTimer.unref) forceTimer.unref();
    await new Promise(resolve => {
        if (!server.listening) return resolve();
        server.close(() => resolve());
    });
    const flushed = await flushSaveQueue(8000);
    await closeDatabase();
    logEvent('server_stop', { signal, saveQueueFlushed: flushed });
    process.exit(0);
}
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

startServer().catch(err => {
    console.error('[SDI Server] Startup failed:', err);
    process.exit(1);
});
