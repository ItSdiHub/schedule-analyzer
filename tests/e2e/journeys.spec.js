// Four core E2E journeys. Runs against a local server with a throwaway
// state file and a deliberately dead DATABASE_URL (see playwright.config.js):
// production is never touched.
const { test, expect } = require('@playwright/test');

test.describe.configure({ mode: 'serial' });

// Synthetic Availability report generated in-test: 11 dummy instructors,
// one page each, in the same text shape js/pdfParser.js extracts from the
// official report. Never use a real report here: it carries student data
// and does not exist on CI runners (that was the CI failure: ENOENT).
function buildAvailabilityPdf() {
    const escapeText = s => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
    const pages = [];
    for (let i = 1; i <= 11; i++) {
        const lines = [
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
