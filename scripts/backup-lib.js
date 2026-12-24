'use strict';
/**
 * Shared helpers for scripts/backup-state.js and scripts/restore-state.js.
 *
 * Backup payload (JSON, then gzip, then optional AES-256-GCM encryption):
 *   { format, version, createdAt, source, state, reportImports, reportRecords }
 * A sidecar `<file>.manifest.json` records SHA-256 checksums of both the
 * stored file and the uncompressed JSON payload, plus record counts.
 * Secrets never enter the payload or manifest: connection strings and keys
 * come from environment variables only.
 */
const crypto = require('crypto');
const zlib = require('zlib');

const FORMAT = 'sdi-schedule-analyzer-backup';
const FORMAT_VERSION = 1;

function sha256(buffer) {
    return crypto.createHash('sha256').update(buffer).digest('hex');
}

function countsOf(payload) {
    const state = (payload && payload.state) || {};
    return {
        instructors: Array.isArray(state.instructors) ? state.instructors.length : 0,
        dayPlanInstructors: state.dayPlan && Array.isArray(state.dayPlan.instructors)
            ? state.dayPlan.instructors.length : 0,
        freeSlotsRecords: state.freeSlots && Array.isArray(state.freeSlots.records)
            ? state.freeSlots.records.length : 0,
        reportImports: Array.isArray(payload.reportImports) ? payload.reportImports.length : 0,
        reportRecords: Array.isArray(payload.reportRecords) ? payload.reportRecords.length : 0,
        stateVersion: typeof state.version === 'number' ? state.version : null
    };
}

// AES-256-GCM with a key derived from the passphrase via scrypt.
// Envelope is JSON with base64 fields so the format stays inspectable.
function encryptBuffer(plain, passphrase) {
    const salt = crypto.randomBytes(16);
    const iv = crypto.randomBytes(12);
    const key = crypto.scryptSync(passphrase, salt, 32);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
    const envelope = {
        format: FORMAT + '-encrypted',
        version: FORMAT_VERSION,
        kdf: 'scrypt',
        cipher: 'aes-256-gcm',
        salt: salt.toString('base64'),
        iv: iv.toString('base64'),
        tag: cipher.getAuthTag().toString('base64'),
        data: ciphertext.toString('base64')
    };
    return Buffer.from(JSON.stringify(envelope), 'utf8');
}

function decryptBuffer(buffer, passphrase) {
    let envelope;
    try {
        envelope = JSON.parse(buffer.toString('utf8'));
    } catch (e) {
        throw new Error('Encrypted backup is not a valid envelope JSON.');
    }
    if (!envelope || envelope.format !== FORMAT + '-encrypted') {
        throw new Error('File is not an encrypted SDI backup envelope.');
    }
    if (!passphrase) {
        throw new Error('Backup is encrypted: set BACKUP_ENCRYPTION_KEY to restore it.');
    }
    const key = crypto.scryptSync(passphrase, Buffer.from(envelope.salt, 'base64'), 32);
    const decipher = crypto.createDecipheriv(
        'aes-256-gcm', key, Buffer.from(envelope.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
    try {
        return Buffer.concat([
            decipher.update(Buffer.from(envelope.data, 'base64')),
            decipher.final()
        ]);
    } catch (e) {
        throw new Error('Decryption failed: wrong BACKUP_ENCRYPTION_KEY or corrupted file.');
    }
}

function isEncrypted(buffer) {
    try {
        const head = JSON.parse(buffer.toString('utf8'));
        return !!head && head.format === FORMAT + '-encrypted';
    } catch (e) {
        return false;
    }
}

/** payload object -> { fileBuffer, manifest } (manifest lacks file name). */
function packBackup(payload, encryptionKey) {
    const plainJson = Buffer.from(JSON.stringify(payload), 'utf8');
    const gzipped = zlib.gzipSync(plainJson, { level: 9 });
    const encrypted = !!encryptionKey;
    const fileBuffer = encrypted ? encryptBuffer(gzipped, encryptionKey) : gzipped;
    const manifest = {
        format: FORMAT,
        version: FORMAT_VERSION,
        createdAt: payload.createdAt,
        source: payload.source,
        encrypted,
        compression: 'gzip',
        sha256File: sha256(fileBuffer),
        sha256Payload: sha256(plainJson),
        fileBytes: fileBuffer.length,
        payloadBytes: plainJson.length,
        counts: countsOf(payload)
    };
    return { fileBuffer, manifest };
}

/**
 * Stored file buffer + manifest -> payload object.
 * Verifies both checksums; throws on any mismatch (fail closed).
 */
function unpackBackup(fileBuffer, manifest, encryptionKey) {
    if (manifest) {
        if (manifest.format !== FORMAT) {
            throw new Error('Manifest format mismatch: not an SDI schedule-analyzer backup.');
        }
        if (manifest.sha256File && sha256(fileBuffer) !== manifest.sha256File) {
            throw new Error('Checksum mismatch: backup file does not match its manifest (corrupted or tampered).');
        }
    }
    let gzipped = fileBuffer;
    if (isEncrypted(fileBuffer)) {
        gzipped = decryptBuffer(fileBuffer, encryptionKey);
    } else if (manifest && manifest.encrypted) {
        throw new Error('Manifest says the backup is encrypted but the file is not.');
    }
    let plainJson;
    try {
        plainJson = zlib.gunzipSync(gzipped);
    } catch (e) {
        throw new Error('Backup payload is not valid gzip data.');
    }
    if (manifest && manifest.sha256Payload && sha256(plainJson) !== manifest.sha256Payload) {
        throw new Error('Checksum mismatch: decompressed payload does not match its manifest.');
    }
    let payload;
    try {
        payload = JSON.parse(plainJson.toString('utf8'));
    } catch (e) {
        throw new Error('Backup payload is not valid JSON.');
    }
    if (!payload || payload.format !== FORMAT || !payload.state ||
        typeof payload.state !== 'object') {
        throw new Error('Backup payload has an unexpected shape (missing state).');
    }
    return payload;
}

function pgSsl(connectionString) {
    return /sslmode=disable/i.test(connectionString)
        ? false
        : { rejectUnauthorized: false };
}

module.exports = {
    FORMAT,
    FORMAT_VERSION,
    sha256,
    countsOf,
    packBackup,
    unpackBackup,
    isEncrypted,
    pgSsl
};
