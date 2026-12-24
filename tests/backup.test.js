'use strict';
/**
 * Backup/restore round-trip test (file source/target only — no database,
 * no production data): generate a dummy state, back it up, verify that
 * tampering and missing confirmation are refused, delete the target,
 * restore, and compare. Also covers the encrypted variant.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sdi-backup-test-'));

function run(script, args, env) {
    return spawnSync(process.execPath, [path.join(ROOT, 'scripts', script), ...args], {
        cwd: ROOT,
        encoding: 'utf8',
        env: {
            PATH: process.env.PATH,
            // Explicitly blank so a developer .env / shell value can never
            // point this test at a real database.
            DATABASE_URL: '',
            BACKUP_API_URL: '',
            RESTORE_DATABASE_URL: '',
            ...env
        }
    });
}

try {
    const dummyState = {
        instructors: [
            { id: '100001', name: 'Dummy One', fullSchedule: [{ slot: 1, sat: 'occupied' }] },
            { id: '100002', name: 'Dummy Two', fullSchedule: [] }
        ],
        dayPlan: {
            date: '19/12/2026', dates: ['19/12/2026'],
            instructors: [{
                instructorId: '100001', instructorName: 'Dummy One', date: '19/12/2026',
                sessions: [{ slot: 1, studentId: '11111111' }]
            }]
        },
        freeSlots: {
            records: [{ instructorId: '100001', date: '19/12/2026', slot: 1, studentId: '11111111' }]
        },
        version: 42,
        wiped: false
    };
    const sourceFile = path.join(tmp, 'app-state.json');
    fs.writeFileSync(sourceFile, JSON.stringify(dummyState, null, 2));
    const backupDir = path.join(tmp, 'backups');

    // 1) Plain backup
    let res = run('backup-state.js', [], {
        BACKUP_STATE_FILE: sourceFile, BACKUP_DIR: backupDir
    });
    assert.strictEqual(res.status, 0, res.stderr);
    const backupFile = fs.readdirSync(backupDir)
        .filter(f => f.endsWith('.json.gz'))
        .map(f => path.join(backupDir, f))[0];
    assert.ok(backupFile, 'backup file created');
    assert.ok(fs.existsSync(backupFile + '.manifest.json'), 'manifest created');
    const manifest = JSON.parse(fs.readFileSync(backupFile + '.manifest.json', 'utf8'));
    assert.strictEqual(manifest.counts.instructors, 2);
    assert.strictEqual(manifest.counts.freeSlotsRecords, 1);
    assert.strictEqual(manifest.counts.stateVersion, 42);
    assert.strictEqual(manifest.encrypted, false);

    // 2) Restore without confirmation is refused and writes nothing
    const targetFile = path.join(tmp, 'restored', 'app-state.json');
    res = run('restore-state.js', [backupFile], { RESTORE_STATE_FILE: targetFile });
    assert.strictEqual(res.status, 2, 'unconfirmed restore refused: ' + res.stdout + res.stderr);
    assert.ok(!fs.existsSync(targetFile), 'nothing written without confirmation');

    // 3) Tampered backup fails checksum verification
    const tampered = path.join(tmp, 'tampered.json.gz');
    const bytes = fs.readFileSync(backupFile);
    bytes[bytes.length - 5] ^= 0xff;
    fs.writeFileSync(tampered, bytes);
    fs.copyFileSync(backupFile + '.manifest.json', tampered + '.manifest.json');
    res = run('restore-state.js', [tampered, '--confirm'], { RESTORE_STATE_FILE: targetFile });
    assert.notStrictEqual(res.status, 0, 'tampered backup rejected');
    assert.match(res.stderr, /[Cc]hecksum/);
    assert.ok(!fs.existsSync(targetFile), 'tampered restore wrote nothing');

    // 4) Confirmed restore after deleting the target reproduces the state
    res = run('restore-state.js', [backupFile, '--confirm'], { RESTORE_STATE_FILE: targetFile });
    assert.strictEqual(res.status, 0, res.stderr);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(targetFile, 'utf8')), dummyState);
    fs.rmSync(targetFile);
    res = run('restore-state.js', [backupFile, '--verify-only'], {});
    assert.strictEqual(res.status, 0, res.stderr);
    assert.ok(!fs.existsSync(targetFile), 'verify-only wrote nothing');

    // 5) Encrypted backup: wrong key refused, right key restores
    const encDir = path.join(tmp, 'backups-enc');
    res = run('backup-state.js', [], {
        BACKUP_STATE_FILE: sourceFile, BACKUP_DIR: encDir,
        BACKUP_ENCRYPTION_KEY: 'test-passphrase-not-a-real-secret'
    });
    assert.strictEqual(res.status, 0, res.stderr);
    const encFile = fs.readdirSync(encDir)
        .filter(f => f.endsWith('.json.gz.enc'))
        .map(f => path.join(encDir, f))[0];
    assert.ok(encFile, 'encrypted backup created');

    res = run('restore-state.js', [encFile, '--confirm'], {
        RESTORE_STATE_FILE: targetFile, BACKUP_ENCRYPTION_KEY: 'wrong-passphrase'
    });
    assert.notStrictEqual(res.status, 0, 'wrong key rejected');
    assert.ok(!fs.existsSync(targetFile), 'wrong-key restore wrote nothing');

    res = run('restore-state.js', [encFile, '--confirm'], {
        RESTORE_STATE_FILE: targetFile,
        BACKUP_ENCRYPTION_KEY: 'test-passphrase-not-a-real-secret'
    });
    assert.strictEqual(res.status, 0, res.stderr);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(targetFile, 'utf8')), dummyState);

    // 6) No source configured -> exit 3 (scheduled job skips quietly)
    res = run('backup-state.js', [], { BACKUP_STATE_FILE: '' });
    assert.strictEqual(res.status, 3, 'no-source exit code');

    console.log('backup/restore tests passed');
} finally {
    fs.rmSync(tmp, { recursive: true, force: true });
}
