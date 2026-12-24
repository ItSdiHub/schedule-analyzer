// Four core E2E journeys. Runs against a local server with a throwaway
// state file and a deliberately dead DATABASE_URL (see playwright.config.js):
// production is never touched.
const { test, expect } = require('@playwright/test');
const path = require('path');
const os = require('os');

test.describe.configure({ mode: 'serial' });

const AV_PDF = path.join(os.homedir(), 'workspace', 'user', 'files', 'AV.pdf');

test('upload: Availability PDF is parsed and becomes the active file', async ({ page }) => {
    // Partial-upload guard asks for explicit confirmation vs sample data.
    page.on('dialog', d => d.accept());
    await page.goto('/');
    await expect(page.locator('#tab-btn-comparison')).toBeVisible();
    await page.setInputFiles('#universal-file-input', AV_PDF);
    await expect(page.locator('#active-file-name')).toContainText('AV.pdf', { timeout: 20000 });
    const instructors = await page.evaluate(() => window.app.instructors.length);
    expect(instructors).toBe(11);
});

test('3+ sessions in a day warn and are kept', async ({ page }) => {
    await page.goto('/');
    await page.evaluate(() => {
        window.app.dayPlanData = {
            date: '24/12/2026', dates: ['24/12/2026'],
            instructors: [{
                instructorId: '102414', instructorName: 'E2E Instructor', date: '24/12/2026',
                sessions: [1, 2, 3].map(slot => ({ slot, studentId: '99900123', studentName: 'E2E Student' }))
            }]
        };
        window.app.refresh();
        window.app.switchTab('comparison');
    });
    const panel = page.locator('.warnings-panel');
    await expect(panel).toBeVisible();
    await panel.locator('[data-action="toggle-warnings"]').click();
    await expect(panel).toContainText('99900123');
    const kept = await page.evaluate(() =>
        window.app.dayPlanData.instructors[0].sessions.length);
    expect(kept).toBe(3); // warned, never deleted
});

test('two clients stay in sync over WebSocket', async ({ browser }) => {
    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    const a = await ctxA.newPage();
    const b = await ctxB.newPage();
    await a.goto('/');
    await b.goto('/');
    await expect(a.locator('#realtime-dot')).toBeVisible();
    const marker = 'E2E-SYNC-' + Date.now();
    await a.evaluate((m) => {
        window.app.activeFileName = m;
        window.app.syncStateWithServer('e2e sync check');
    }, marker);
    await expect.poll(async () => b.evaluate(() => window.app.activeFileName),
        { timeout: 15000 }).toBe(marker);
    await ctxA.close();
    await ctxB.close();
});

test('compact print builds the landscape free-slots report', async ({ page }) => {
    await page.goto('/');
    await page.evaluate(() => { window.print = () => { window.__printed = true; }; });
    await page.locator('[data-action="print-compact"]').first().click();
    await expect(page.locator('#compact-print-container')).not.toBeEmpty();
    await expect.poll(async () => page.evaluate(() => !!window.__printed),
        { timeout: 10000 }).toBe(true);
    // Old print button remains beside the compact one (owner decision).
    await expect(page.locator('[data-action="print-report"][data-print-type="report2"]').first()).toBeVisible();
});
