'use strict';
/**
 * نظام مستخدمين مصغّر (2026-12-24): اسم مستخدم + كلمة مرور مجزأة scrypt
 * بملح، جلسات كوكي HttpOnly (يُحفظ تجزئة التوكن فقط)، وثلاث صلاحيات:
 * admin / editor / viewer. التخزين في Neon (app_users/app_sessions) عند
 * تهيئة DATABASE_URL، أو ملف JSON محلي بجانب ملف الحالة عند غيابها
 * (وضع محلي/اختبارات). كلمات المرور لا تظهر ولا تُسجَّل أبدًا.
 *
 * زرع أول مدير: عند عدم وجود أي مستخدم يُنشأ مدير من
 * APP_USERNAME/APP_PASSWORD الحاليين في بيئة الاستضافة، مرة واحدة فقط؛
 * لا يطغى على تغيير لاحق لكلمة المرور من داخل البرنامج.
 * الاسترداد: ضبط APP_ADMIN_RECOVERY_PASSWORD في بيئة الاستضافة وإعادة
 * التشغيل يعيد كلمة مرور المدير (APP_USERNAME) إليها ويفعّله ويلغي
 * جلساته؛ احذف المتغير فور نجاح الدخول حتى لا يعيد الضبط عند كل إقلاع.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('./db');

const ROLES = ['admin', 'editor', 'viewer'];
const SESSION_COOKIE = 'sdi_session';
const SESSION_TTL_MS = parseInt(process.env.SDI_SESSION_TTL_MS || '', 10) || 12 * 60 * 60 * 1000;
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

function logEvent(event, fields = {}) {
    console.log(JSON.stringify({ ts: new Date().toISOString(), event, ...fields }));
}

function normalizeUsername(u) {
    return String(u || '').trim().toLowerCase();
}
function validUsername(u) {
    return /^[a-z0-9._-]{2,40}$/.test(u);
}
function validPassword(p) {
    return typeof p === 'string' && p.length >= 8 && p.length <= 200;
}

function hashPassword(password) {
    const salt = crypto.randomBytes(16);
    const hash = crypto.scryptSync(password, salt, SCRYPT.keylen, SCRYPT);
    return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p,
        salt.toString('base64'), hash.toString('base64')].join('$');
}

function verifyPassword(password, stored) {
    try {
        const parts = String(stored || '').split('$');
        if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
        const [, N, r, p, saltB64, hashB64] = parts;
        const expected = Buffer.from(hashB64, 'base64');
        const actual = crypto.scryptSync(String(password || ''),
            Buffer.from(saltB64, 'base64'), expected.length,
            { N: Number(N), r: Number(r), p: Number(p) });
        return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
    } catch (e) {
        return false;
    }
}

// تجزئة وهمية لمعادلة زمن الرد عند غياب المستخدم (لا كشف لوجود الحساب)
const DUMMY_HASH = hashPassword(crypto.randomBytes(24).toString('hex'));

// ---------- مخزن الملف المحلي ----------
function authFilePath() {
    if (process.env.SDI_AUTH_FILE) return process.env.SDI_AUTH_FILE;
    const stateFile = process.env.SDI_STATE_FILE ||
        path.join(__dirname, 'data', 'app-state.json');
    return path.join(path.dirname(stateFile), 'app-users.json');
}
function useDatabase() {
    return !!process.env.DATABASE_URL && !process.env.SDI_AUTH_FILE;
}
function readFileStore() {
    try {
        const data = JSON.parse(fs.readFileSync(authFilePath(), 'utf8'));
        return {
            users: Array.isArray(data.users) ? data.users : [],
            sessions: Array.isArray(data.sessions) ? data.sessions : []
        };
    } catch (e) {
        return { users: [], sessions: [] };
    }
}
function writeFileStore(store) {
    const file = authFilePath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
}

// ---------- عمليات المستخدمين/الجلسات ----------
async function listUsers() {
    if (useDatabase()) {
        const r = await db.query(
            'SELECT username, role, disabled, created_at, updated_at FROM app_users ORDER BY username');
        return r.rows.map(row => ({
            username: row.username, role: row.role, disabled: !!row.disabled,
            createdAt: row.created_at, updatedAt: row.updated_at
        }));
    }
    return readFileStore().users.map(u => ({
        username: u.username, role: u.role, disabled: !!u.disabled,
        createdAt: u.createdAt, updatedAt: u.updatedAt
    })).sort((a, b) => a.username.localeCompare(b.username));
}

async function getUser(username) {
    if (useDatabase()) {
        const r = await db.query(
            'SELECT username, password_hash, role, disabled FROM app_users WHERE username = $1',
            [username]);
        const row = r.rows[0];
        return row ? {
            username: row.username, passwordHash: row.password_hash,
            role: row.role, disabled: !!row.disabled
        } : null;
    }
    const u = readFileStore().users.find(x => x.username === username);
    return u ? { username: u.username, passwordHash: u.passwordHash, role: u.role, disabled: !!u.disabled } : null;
}

async function countUsers() {
    if (useDatabase()) {
        const r = await db.query('SELECT count(*)::int AS n FROM app_users');
        return r.rows[0].n;
    }
    return readFileStore().users.length;
}

async function createUser(username, password, role) {
    const now = new Date().toISOString();
    if (useDatabase()) {
        await db.query(
            `INSERT INTO app_users (username, password_hash, role, disabled, created_at, updated_at)
             VALUES ($1, $2, $3, false, now(), now())`,
            [username, hashPassword(password), role]);
        return;
    }
    const store = readFileStore();
    store.users.push({
        username, passwordHash: hashPassword(password), role,
        disabled: false, createdAt: now, updatedAt: now
    });
    writeFileStore(store);
}

async function updateUser(username, fields) {
    if (useDatabase()) {
        const sets = [];
        const params = [];
        if (fields.password !== undefined) { params.push(hashPassword(fields.password)); sets.push(`password_hash = $${params.length}`); }
        if (fields.role !== undefined) { params.push(fields.role); sets.push(`role = $${params.length}`); }
        if (fields.disabled !== undefined) { params.push(!!fields.disabled); sets.push(`disabled = $${params.length}`); }
        if (!sets.length) return;
        params.push(username);
        await db.query(
            `UPDATE app_users SET ${sets.join(', ')}, updated_at = now() WHERE username = $${params.length}`,
            params);
        return;
    }
    const store = readFileStore();
    const u = store.users.find(x => x.username === username);
    if (!u) return;
    if (fields.password !== undefined) u.passwordHash = hashPassword(fields.password);
    if (fields.role !== undefined) u.role = fields.role;
    if (fields.disabled !== undefined) u.disabled = !!fields.disabled;
    u.updatedAt = new Date().toISOString();
    writeFileStore(store);
}

function tokenHash(token) {
    return crypto.createHash('sha256').update(String(token)).digest('hex');
}

async function createSession(username) {
    const token = crypto.randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
    if (useDatabase()) {
        await db.query(
            'INSERT INTO app_sessions (token_hash, username, expires_at) VALUES ($1, $2, $3)',
            [tokenHash(token), username, expiresAt.toISOString()]);
    } else {
        const store = readFileStore();
        store.sessions = store.sessions.filter(s => new Date(s.expiresAt) > new Date());
        store.sessions.push({ tokenHash: tokenHash(token), username, expiresAt: expiresAt.toISOString() });
        writeFileStore(store);
    }
    return { token, expiresAt };
}

async function resolveSession(token) {
    if (!token) return null;
    if (useDatabase()) {
        const r = await db.query(
            `SELECT u.username, u.role, u.disabled, s.expires_at
             FROM app_sessions s JOIN app_users u ON u.username = s.username
             WHERE s.token_hash = $1`, [tokenHash(token)]);
        const row = r.rows[0];
        if (!row || row.disabled || new Date(row.expires_at) <= new Date()) return null;
        return { username: row.username, role: row.role };
    }
    const store = readFileStore();
    const s = store.sessions.find(x => x.tokenHash === tokenHash(token));
    if (!s || new Date(s.expiresAt) <= new Date()) return null;
    const u = store.users.find(x => x.username === s.username);
    if (!u || u.disabled) return null;
    return { username: u.username, role: u.role };
}

async function deleteSession(token) {
    if (!token) return;
    if (useDatabase()) {
        await db.query('DELETE FROM app_sessions WHERE token_hash = $1', [tokenHash(token)]);
        return;
    }
    const store = readFileStore();
    store.sessions = store.sessions.filter(s => s.tokenHash !== tokenHash(token));
    writeFileStore(store);
}

async function revokeUserSessions(username) {
    if (useDatabase()) {
        await db.query('DELETE FROM app_sessions WHERE username = $1', [username]);
        return;
    }
    const store = readFileStore();
    store.sessions = store.sessions.filter(s => s.username !== username);
    writeFileStore(store);
}

// ---------- زرع أول مدير + الاسترداد ----------
let seedPromise = null;
function ensureSeedAdmin() {
    if (seedPromise) return seedPromise;
    seedPromise = (async () => {
        const adminName = normalizeUsername(process.env.APP_USERNAME || 'admin');
        const recovery = process.env.APP_ADMIN_RECOVERY_PASSWORD;
        if (recovery) {
            const existing = await getUser(adminName);
            if (!existing) {
                await createUser(adminName, recovery, 'admin');
            } else if (!verifyPassword(recovery, existing.passwordHash) ||
                       existing.role !== 'admin' || existing.disabled) {
                await updateUser(adminName, { password: recovery, role: 'admin', disabled: false });
                await revokeUserSessions(adminName);
            }
            logEvent('admin_recovery_applied', { user: adminName });
            return;
        }
        if ((await countUsers()) > 0) return;
        const seedPassword = process.env.APP_PASSWORD;
        if (!seedPassword) return; // وضع محلي بلا مصادقة
        await createUser(adminName, seedPassword, 'admin');
        logEvent('admin_seeded', { user: adminName });
    })().catch(err => {
        seedPromise = null; // اسمح بإعادة المحاولة عند عودة القاعدة
        logEvent('admin_seed_failed', { message: err.message });
        throw err;
    });
    return seedPromise;
}

// ---------- كوكي الجلسة ----------
function parseCookies(req) {
    const out = {};
    String(req.headers.cookie || '').split(';').forEach(part => {
        const i = part.indexOf('=');
        if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    });
    return out;
}
function sessionTokenFromRequest(req) {
    return parseCookies(req)[SESSION_COOKIE] || null;
}
function isSecureRequest(req) {
    return String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https' ||
        process.env.NODE_ENV === 'production';
}
function sessionCookieHeader(req, token, expiresAt) {
    const maxAge = Math.max(0, Math.floor((expiresAt.getTime() - Date.now()) / 1000));
    return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; ` +
        `Max-Age=${maxAge}; Expires=${expiresAt.toUTCString()}` +
        (isSecureRequest(req) ? '; Secure' : '');
}
function clearCookieHeader(req) {
    return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; ` +
        'Expires=Thu, 01 Jan 1970 00:00:00 GMT' + (isSecureRequest(req) ? '; Secure' : '');
}

module.exports = {
    ROLES, SESSION_COOKIE, normalizeUsername, validUsername, validPassword,
    hashPassword, verifyPassword, DUMMY_HASH,
    listUsers, getUser, countUsers, createUser, updateUser,
    createSession, resolveSession, deleteSession, revokeUserSessions,
    ensureSeedAdmin, sessionTokenFromRequest,
    sessionCookieHeader, clearCookieHeader
};
