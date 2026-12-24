'use strict';
/**
 * Playwright E2E configuration (journeys live in tests/e2e/).
 *
 * The webServer boots the real app on a test port with:
 *  - a throwaway state file in the OS temp dir (SDI_STATE_FILE),
 *  - a throwaway users file seeded with a test-only admin,
 *  - DATABASE_URL pointed at a dead local address so the server can
 *    never reach Neon/production from a test run (it falls back to the
 *    local JSON state, exactly like an offline run).
 * Never point BASE_URL at production for tests that mutate state.
 */
const os = require('os');
const path = require('path');
const { defineConfig, devices } = require('@playwright/test');

const PORT = Number(process.env.E2E_PORT || 5199);
const stateFile = path.join(os.tmpdir(), `sdi-e2e-state-${PORT}.json`);
// Unique per run: config is loaded by workers too, so deleting a shared
// file here would wipe the seeded admin mid-run.
const authFile = path.join(os.tmpdir(), `sdi-e2e-users-${PORT}-${Date.now()}.json`);

module.exports = defineConfig({
    testDir: './tests/e2e',
    timeout: 30_000,
    retries: process.env.CI ? 2 : 0,
    workers: process.env.CI ? 2 : undefined,
    reporter: [['html', { open: 'never' }], ['list']],
    use: {
        baseURL: process.env.BASE_URL || `http://127.0.0.1:${PORT}`,
        trace: 'on-first-retry',
        screenshot: 'only-on-failure',
        video: 'retain-on-failure'
    },
    projects: [
        { name: 'chromium', use: { ...devices['Desktop Chrome'] } }
    ],
    webServer: {
        command: 'node server.js',
        // Wait on the TCP port, not /healthz: with the deliberately dead
        // DATABASE_URL below, /healthz correctly answers 503.
        port: PORT,
        reuseExistingServer: !process.env.CI,
        timeout: 30_000,
        env: {
            PORT: String(PORT),
            SDI_STATE_FILE: stateFile,
            SDI_AUTH_FILE: authFile,
            APP_USERNAME: process.env.E2E_APP_USERNAME || 'e2e',
            APP_PASSWORD: process.env.E2E_APP_PASSWORD || 'e2e-test-only-password',
            // Dead address on purpose: guarantees no production DB access.
            DATABASE_URL: 'postgresql://127.0.0.1:1/none?sslmode=disable'
        }
    }
});
