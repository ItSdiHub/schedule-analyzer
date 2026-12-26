// Four core E2E journeys. Runs against a local server with a throwaway
// state file and a deliberately dead DATABASE_URL (see playwright.config.js):
// production is never touched.
const { test, expect } = require('@playwright/test');

test.describe.configure({ mode: 'serial' });

const E2E_USER = process.env.E2E_APP_USERNAME || 'e2e';
const E2E_PASSWORD = process.env.E2E_APP_PASSWORD || 'e2e-test-only-password';

async function signIn(page, username = E2E_USER, password = E2E_PASSWORD) {
    await page.goto('/');
    await expect(page.locator('#login-form')).toBeVisible();
    await page.locator('#login-username').fill(username);
    await page.locator('#login-password').fill(password);
    await page.locator('#login-submit').click();
    await expect(page.locator('#tab-btn-comparison')).toBeVisible();
}

test.beforeEach(async ({ page }) => {
    await signIn(page);
});

// Synthetic Availability report generated in-test: 11 dummy instructors,
// one page each, in the same text shape js/pdfParser.js extracts from the
// official report. Never use a real report here: it carries student data
// and does not exist on CI runners (that was the CI failure: ENOENT).
function buildAvailabilityPdf() {
    const escapeText = s => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
    const pages = [];
    for (let i = 1; i <= 11; i++) {
        // Instructor 1 is dual-category heavy (HTFM + HBFM) so the HBFM
        // KPI card must show a non-zero occupied count after upload.
        const lines = i === 1 ? [
            `Instructor ${900000 + i} ALL - E2E Instructor ${i}`,
            `1 [06:20-06:50] ${26100000 + i} E2E Student HTFM20R SAT-MON-WED 19-12-2026`,
            `2 [06:50-07:20] ${26200000 + i} E2E Student HBFM20R SUN-TUE-THU 19-12-2026`,
            `3 [07:20-07:50] ${26300000 + i} E2E Student HBFM20R SUN-TUE-THU 19-12-2026`
        ] : [
            `Instructor ${900000 + i} ALL - E2E Instructor ${i}`,
            `1 [06:20-07:00] ${26100000 + i} E2E Student LMFM30R SAT-MON-WED 19-12-2026`,
            `2 [07:00-07:40] ${26200000 + i} E2E Student LMFM30R SUN-TUE-THU 19-12-2026`
        ];
        const content = ['BT /F1 12 Tf 50 780 Td 16 TL',
            ...lines.map((l, idx) => `${idx ? 'T* ' : ''}(${escapeText(l)}) Tj`),
            'ET'].join('\n');
        pages.push(content);
    }
    // Objects: 1 catalog, 2 pages, 3 font, then page+content pairs.
    const objects = [
        '<< /Type /Catalog /Pages 2 0 R >>',
        `<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`,
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
    ];
    pages.forEach((content, i) => {
        objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] ` +
            `/Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`);
        objects.push(`<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`);
    });
    let pdf = '%PDF-1.4\n';
    const offsets = [];
    objects.forEach((body, i) => {
        offsets.push(Buffer.byteLength(pdf));
        pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    });
    const xref = Buffer.byteLength(pdf);
    pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` +
        offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('') +
        `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(pdf, 'latin1');
}

test('upload: Availability PDF is parsed and becomes the active file', async ({ page }) => {
    // Partial-upload guard asks for explicit confirmation vs sample data.
    page.on('dialog', d => d.accept());
    await page.goto('/');
    await expect(page.locator('#tab-btn-comparison')).toBeVisible();
    await page.setInputFiles('#universal-file-input', {
        name: 'AV.pdf', mimeType: 'application/pdf', buffer: buildAvailabilityPdf()
    });
    await expect(page.locator('#active-file-name')).toContainText('AV.pdf', { timeout: 20000 });
    const instructors = await page.evaluate(() => window.app.instructors.length);
    expect(instructors).toBe(11);
});

// Wait until the app booted AND the server INIT_STATE was applied;
// injecting state before that races the INIT_STATE overwrite (flaky).
async function waitForAppReady(page) {
    await expect.poll(
        () => page.evaluate(() => !!(window.app && window.app.serverVersion !== null)),
        { timeout: 15000 }
    ).toBe(true);
}

test('3+ sessions in a day warn and are kept', async ({ page }) => {
    await page.goto('/');
    await waitForAppReady(page);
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
    await signIn(a);
    await signIn(b);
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


test('interactive editor renders filter buttons and days table as real elements', async ({ page }) => {
    await page.goto('/');
    await waitForAppReady(page);
    await page.locator('#tab-btn-interactive').click();
    const view = page.locator('#view-interactive');
    await expect(view.locator('.period-filter-btn')).toHaveCount(3);
    await expect(view.locator('table.interactive-days-table').first()).toBeVisible();
    await expect(view.locator('.slot-day-btn-interactive').first()).toBeVisible();
    const text = await view.innerText();
    expect(text).not.toContain('<div');
    expect(text).not.toContain('<table');
    expect(text).not.toContain('period-filter-btn');
});

test('modals share one design system: sizes, centering, Esc close', async ({ page }) => {
    await page.goto('/');
    await waitForAppReady(page);
    const cases = [
        ['#network-share-modal', '.modal-box', 640, () => window.app.showNetworkShareModal()],
        ['#reset-confirm-modal', '.modal-box', 640, () => window.app.showModal(document.getElementById('reset-confirm-modal'))],
        ['#instructor-coding-modal', '.sdi-modal-card', 640, () => window.app.openInstructorModal('create')],
        ['#users-modal', '.sdi-modal-card', 820, () => window.app.openUsersModal()],
        ['#users-modal', '.sdi-modal-card', 440, () => window.app.openChangePasswordModal()]
    ];
    for (const [sel, cardSel, width, open] of cases) {
        await page.evaluate(open);
        const modal = page.locator(sel);
        await expect(modal).toBeVisible();
        await page.waitForTimeout(350); // let the open animation settle
        const box = await modal.locator(cardSel).boundingBox();
        const vp = page.viewportSize();
        expect(Math.round(box.width)).toBe(width);
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(vp.width);
        expect(box.y + box.height).toBeLessThanOrEqual(vp.height);
        await page.keyboard.press('Escape');
        await expect(modal).toBeHidden();
    }
});

test('HBFM: heavy-bus KPI card shows non-zero occupied after Availability upload', async ({ page }) => {
    page.on('dialog', d => d.accept());
    await page.goto('/');
    await expect(page.locator('#tab-btn-comparison')).toBeVisible();
    await page.setInputFiles('#universal-file-input', {
        name: 'AV.pdf', mimeType: 'application/pdf', buffer: buildAvailabilityPdf()
    });
    await expect(page.locator('#active-file-name')).toContainText('AV.pdf', { timeout: 20000 });
    const hbCard = page.locator('.cat-kpi-card', { hasText: 'HBFM' }).first();
    await expect(hbCard).toBeVisible();
    await expect(hbCard.locator('.cat-kpi-val').first()).toHaveText('2');
    const hbOcc = await page.evaluate(() => window.app.computeStats().categories.HB.occ);
    expect(hbOcc).toBe(2);
    // Capacity-after-deduction lines on both heavy cards (dual trainer:
    // 2 bus sessions deducted from the shared 24 truck capacity).
    await expect(page.locator('[data-capacity-note="HT"]'))
        .toHaveText('السعة 22 (24 − 2 باص مشترك)');
    await expect(page.locator('[data-capacity-note="HB"]'))
        .toHaveText('السعة 2 (باص مدرب مشترك، خُصمت من سعة الشاحنة)');
});

test('predicted free slots tab shows balance countdown, blank hidden', async ({ page }) => {
    await page.goto('/');
    await waitForAppReady(page);
    await page.evaluate(() => {
        window.app.dayPlanData = {
            date: '27/12/2026', dates: ['27/12/2026'],
            instructors: [{
                instructorId: '102414', instructorName: 'E2E Instructor', date: '27/12/2026',
                sessions: [
                    { slot: 3, time: '07:40', studentId: '10000001', studentName: 'E2E Last', course: 'LMFM30R', location: 'R', remainingBalance: 0 },
                    { slot: 4, time: '08:20', studentId: '10000002', studentName: 'E2E Blank', course: 'LMFM30R', location: 'R' }
                ]
            }]
        };
        window.app.freeSlotsData = null;
        window.app.refresh();
        window.app.switchTab('predicted');
    });
    const view = page.locator('#view-predicted');
    await expect(view).toBeVisible();
    await expect(view).toContainText('حصص ستتحرر خلال 7 أيام');
    await expect(view).toContainText('29/12/2026'); // balance 0 Sun -> free Tue
    await expect(view).toContainText('10000001');
    await expect(view).toContainText('E2E Instructor'); // grouped under trainer heading
    await expect(view).toContainText('الأحد - الثلاثاء - الخميس'); // approved training days
    await expect(view).not.toContainText('10000002'); // blank balance never shown
    await expect(page.locator('#predicted-free-pill')).toHaveText('1');
});

test('stopped student: basic slot red in interactive, note in comparison, fix unaffected', async ({ page }) => {
    await page.goto('/');
    await waitForAppReady(page);
    await page.evaluate(() => {
        const mkInst = (id, name) => {
            const fullSchedule = [];
            for (let slot = 1; slot <= 10; slot++) {
                fullSchedule.push({ slot, sat: 'empty', sun: 'empty', satDetails: {}, sunDetails: {} });
            }
            return {
                id, name, shortName: name, category: 'LMFM', shift: 'S1', gender: 'male',
                minSlot: 1, maxSlot: 10, shiftCode: 'LMFM-S1', vehicleType: 'LMFM',
                fullSchedule, students: []
            };
        };
        const main = mkInst('900001', 'E2E Main Trainer');
        main.fullSchedule[2].sun = 'occupied'; // slot 3: basic appointment, empty in Day Plan
        main.fullSchedule[2].sunDetails = { studentName: 'E2E Stopped', studentId: '10000001', course: 'LMFM30R', location: 'R' };
        main.fullSchedule[3].sun = 'occupied'; // slot 4: basic present in Day Plan
        main.fullSchedule[3].sunDetails = { studentName: 'E2E Active', studentId: '10000002', course: 'LMFM30R', location: 'R' };
        const other = mkInst('900002', 'E2E Other Trainer');
        window.app.instructors = [main, other];
        window.app.selectedInstId = '900001';
        window.app.activePeriodFilter = 'all';
        window.app.dayPlanData = {
            date: '27/12/2026', dates: ['27/12/2026'],
            instructors: [
                { instructorId: '900001', instructorName: 'E2E Main Trainer', date: '27/12/2026',
                  sessions: [
                      { slot: 4, time: '08:20', studentId: '10000002', studentName: 'E2E Active', course: 'LMFM30R', location: 'R' },
                      { slot: 5, time: '09:15', studentId: '10000001', studentName: 'E2E Stopped', course: 'LMFM30R', location: 'R' }
                  ] },
                { instructorId: '900002', instructorName: 'E2E Other Trainer', date: '27/12/2026',
                  sessions: [
                      { slot: 6, time: '09:55', studentId: '10000001', studentName: 'E2E Stopped', course: 'LMFM30R', location: 'R' }
                  ] }
            ]
        };
        window.app.freeSlotsData = null;
        window.app.comparisonDayKey = 'auto';
        window.app.comparisonFilterStatus = 'all';
        window.app.comparisonInstId = 'all';
        window.app.refresh();
        window.app.switchTab('interactive');
    });
    const interactive = page.locator('#view-interactive');
    await expect(interactive).toBeVisible();
    const red = interactive.locator('.stopped-slot[data-is-stopped="1"]');
    await expect(red).toHaveCount(1); // only the basic slot; fix sessions stay as-is
    await expect(red).toContainText('متوقف؟ مراجعة');
    await page.evaluate(() => window.app.switchTab('comparison'));
    const comparison = page.locator('#view-comparison');
    await expect(comparison).toBeVisible();
    await expect(comparison).toContainText('متوقفون محتملون');
    await expect(comparison).toContainText('10000001');
    await expect(comparison.locator('.badge-stopped').first())
        .toContainText('فعال في Availability ولا يوجد له سجل في موعده الأساسي');
});

test('users: admin creates a viewer, viewer is view-only, password change and logout work', async ({ page }) => {
    // Admin creates a viewer from the management modal
    await page.locator('#manage-users-btn').click();
    await expect(page.locator('#users-modal')).toBeVisible();
    await page.locator('#new-user-name').fill('e2e-viewer');
    await page.locator('#new-user-password').fill('viewer-test-password');
    await page.locator('#new-user-role').selectOption('viewer');
    await page.locator('[data-action="user-create"]').click();
    await expect(page.locator('#users-modal-body')).toContainText('e2e-viewer');
    await page.locator('[data-action="close-users-modal"]').click();

    // Change own password, then sign out and back in with the new one
    await page.locator('#change-password-btn').click();
    await page.locator('#pw-current').fill(E2E_PASSWORD);
    await page.locator('#pw-new').fill('e2e-new-password');
    await page.locator('#pw-confirm').fill('e2e-new-password');
    await page.locator('[data-action="password-change-submit"]').click();
    await expect(page.locator('#users-modal')).toBeHidden();
    await page.locator('#logout-btn').click();
    await expect(page.locator('#login-form')).toBeVisible();
    await signIn(page, E2E_USER, 'e2e-new-password');

    // Viewer signs in: upload controls hidden, no user management
    await page.locator('#logout-btn').click();
    await expect(page.locator('#login-form')).toBeVisible();
    await signIn(page, 'e2e-viewer', 'viewer-test-password');
    await expect(page.locator('#current-user-chip')).toContainText('e2e-viewer');
    await expect(page.locator('[data-action="upload-availability"]').first()).toBeHidden();
    await expect(page.locator('#manage-users-btn')).toBeHidden();
    await page.locator('#logout-btn').click();
    await expect(page.locator('#login-form')).toBeVisible();
});


