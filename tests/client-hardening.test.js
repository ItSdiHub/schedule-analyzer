const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const indexHtml = read('index.html');
const appJs = read('js/app.js');
const css = read('css/style.css');
const { SDI_TRANSLATIONS } = require('../js/translations');
const {
    escapeHtmlValue, normalizeStudentId, checkUploadSignature,
    searchStudentSessions, SDI_MAX_UPLOAD_BYTES
} = require('../js/app');

// 1) No inline event handlers anywhere in the client (strict CSP script-src 'self')
for (const [name, src] of [['index.html', indexHtml], ['js/app.js', appJs]]) {
    const inline = src.match(/\son(click|change|input|submit|mouseenter|mousemove|mouseleave|mouseover|keydown|load|error)\s*=/g);
    assert.strictEqual(inline, null, `${name} must not contain inline handlers: ${inline}`);
}
assert.ok(appJs.includes('setupDelegatedEvents'), 'delegated events are wired');
assert.ok(appJs.includes("addEventListener('click'"), 'click delegation exists');

// 2) Unified escaping actually neutralizes markup and quotes
assert.strictEqual(
    escapeHtmlValue(`<img src=x onerror="alert('1')"> & "q"`),
    '&lt;img src=x onerror=&quot;alert(&#39;1&#39;)&quot;&gt; &amp; &quot;q&quot;');
assert.strictEqual(escapeHtmlValue(null), '');
assert.ok((appJs.match(/escapeHtml\(/g) || []).length > 100, 'escapeHtml used across templates');
assert.ok(!appJs.includes('toast.innerHTML'), 'toast uses textContent, not innerHTML');
assert.ok(appJs.includes('text.textContent'), 'toast message set via textContent');

// 3) ARIA: live regions, tabs, dialogs, icon-button names
assert.ok(indexHtml.includes('id="toast-container"') && indexHtml.includes('aria-live="polite"'));
assert.ok(indexHtml.includes('id="warnings-live"'));
assert.ok(indexHtml.includes('role="tablist"'));
assert.strictEqual((indexHtml.match(/role="tab"/g) || []).length, 6);
assert.strictEqual((indexHtml.match(/role="tabpanel"/g) || []).length, 6);
assert.ok(indexHtml.includes('id="tab-btn-predicted"') && indexHtml.includes('js/balancePrediction.js'),
    'predicted-free tab and module are wired');
assert.strictEqual((indexHtml.match(/role="dialog" aria-modal="true"/g) || []).length, 5);
assert.ok(appJs.includes("setAttribute('aria-selected'"), 'switchTab updates aria-selected');
assert.ok(indexHtml.includes('data-i18n-aria-label="ariaClose"'), 'close buttons have accessible names');
assert.ok(indexHtml.includes('data-i18n-aria-label="ariaThemeToggle"'), 'theme button has accessible name');
assert.ok(css.includes(':focus-visible'), 'visible focus style exists');
assert.ok(/min-height:\s*44px/.test(css), '44px touch targets');
assert.ok(/\.form-control[^{]*\{[^}]*font-size:\s*16px/.test(css) || css.includes('input, select, textarea { font-size: 16px; }'),
    'form fields >=16px (iOS zoom)');

// 4) Contrast: darkened orange/green meet WCAG AA 4.5:1 on white; old values gone from CSS
function luminance(hex) {
    const rgb = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
        .map(c => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)));
    return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}
const ratioOnWhite = hex => 1.05 / (luminance(hex) + 0.05);
assert.ok(ratioOnWhite('#c2410c') >= 4.5, 'darkened orange >= 4.5:1');
assert.ok(ratioOnWhite('#15803d') >= 4.5, 'darkened green >= 4.5:1');
assert.ok(ratioOnWhite('#047857') >= 4.5, 'darkened emerald >= 4.5:1');
assert.ok(!css.includes('#f37421') && !css.includes('#16a34a'), 'low-contrast colors removed from CSS');

// 5) Lazy vendor loading: not in initial HTML, loaded on first use from same paths
assert.ok(!indexHtml.includes('<script src="vendor/pdf.min.js'), 'PDF.js not loaded initially');
assert.ok(!indexHtml.includes('<script src="vendor/xlsx.full.min.js'), 'XLSX not loaded initially');
assert.ok(!indexHtml.includes('<script src="vendor/chart.umd.js'), 'Chart not loaded initially');
// Version query on lazy vendor paths busts stale browser caches after deploys.
assert.ok(/src: 'vendor\/pdf-shim\.mjs\?v=[\w.]+'/.test(appJs), 'PDF.js lazy module shim path');
assert.ok(/src: 'vendor\/xlsx\.full\.min\.js\?v=[\w.]+'/.test(appJs), 'XLSX lazy path');
assert.ok(/src: 'vendor\/chart\.umd\.js\?v=[\w.]+'/.test(appJs), 'Chart lazy path present');
assert.ok(!css.includes('@import'), 'duplicate font @import removed');
assert.ok(indexHtml.includes('width="144" height="48"'), 'logo has explicit dimensions');

// 6) Upload validation: size limit + signatures
assert.strictEqual(checkUploadSignature('a.pdf', 100, [0x25, 0x50, 0x44, 0x46, 0x2D]).ok, true);
assert.strictEqual(checkUploadSignature('a.pdf', 100, [0x50, 0x4B, 0x03, 0x04]).ok, false);
assert.strictEqual(checkUploadSignature('a.xlsx', 100, [0x50, 0x4B, 0x03, 0x04]).ok, true);
assert.strictEqual(checkUploadSignature('a.xlsx', 100, [0x25, 0x50, 0x44, 0x46]).ok, false);
assert.strictEqual(checkUploadSignature('a.xls', 100, [0xD0, 0xCF, 0x11, 0xE0]).ok, true);
assert.strictEqual(checkUploadSignature('a.csv', 100, [0x61, 0x2C, 0x62]).ok, true);
assert.strictEqual(checkUploadSignature('a.csv', 100, [0x61, 0x00, 0x62]).ok, false);
assert.strictEqual(checkUploadSignature('a.exe', 100, [0x4D, 0x5A]).reason, 'unsupported');
assert.strictEqual(checkUploadSignature('a.pdf', SDI_MAX_UPLOAD_BYTES + 1, [0x25, 0x50, 0x44, 0x46, 0x2D]).reason, 'too-large');
assert.ok(appJs.includes('validateUploadFiles'), 'validation wired into upload handlers');

// 7) Excel percentages are numbers with % format, not text
assert.ok(!/rate \+ "%"/.test(appJs), 'no rate + "%" text cells in app.js export');
assert.ok(appJs.includes("ws1[addr].z = '0.0%'"), 'KPI percent cells formatted');
assert.ok(appJs.includes("ws2[`G${r}`].z = '0.0%'"), 'instructor percent cells formatted');

// 8) Warnings panel + student search UI present and translated
for (const key of ['warningsPanelTitle', 'btnClearWarnings', 'studentSearchTitle',
    'studentSearchNoResults', 'badgeThreePlusDay', 'fileTooLarge',
    'fileSignatureMismatch', 'extraAvailabilityIgnored']) {
    assert.ok(SDI_TRANSLATIONS.ar[key], `ar translation: ${key}`);
    assert.ok(SDI_TRANSLATIONS.en[key], `en translation: ${key}`);
}
assert.ok(appJs.includes('renderWarningsPanelHtml'), 'persistent warnings panel rendered');
assert.ok(appJs.includes('renderStudentSearchHtml'), 'student search rendered');
assert.ok(appJs.includes('extraAvailabilityIgnored'), 'extra Availability drop warns');

// 9) Student search logic on dummy data (fake IDs only)
assert.strictEqual(normalizeStudentId('٩٩٩-001'), '999001');
const data = {
    instructors: [{
        id: '100001', name: 'Instructor A', maxSlot: 10,
        students: [
            { id: '999001', name: 'Student One', course: 'LMFM30D', days: 'SAT-MON-WED', slot: 1, time: '06:20', startDate: '19/12/2026' },
            { id: '999002', name: 'Student Two', course: 'LMFM30R', days: 'SAT-MON-WED', slot: 3, time: '', startDate: '' }
        ]
    }],
    dayPlanData: {
        date: '22/12/2026',
        instructors: [
            { instructorId: '100001', instructorName: 'Instructor A', date: '22/12/2026', sessions: [
                { slot: 1, time: '06:20', studentId: '999001', studentName: 'Student One', course: 'LMFM30R' },
                { slot: 2, time: '07:00', studentId: '999001', studentName: 'Student One', course: 'LMFM30R' }
            ] },
            { instructorId: '100002', instructorName: 'Instructor B', date: '22/12/2026', sessions: [
                { slot: 3, time: '07:40', studentId: '999001', studentName: 'Student One', course: 'LMFM30R' }
            ] }
        ]
    },
    freeSlotsData: {
        records: [
            { instructorId: '100001', instructorName: 'Instructor A', date: '22/12/2026', day: 'TUE', slot: 1, time: '06:20', studentId: '999001' },
            { instructorId: '100001', instructorName: 'Instructor A', date: '23/12/2026', day: 'WED', slot: 1, time: '06:20', studentId: '999001' }
        ]
    },
    threeWayRows: [
        { instructorId: '100001', date: '22/12/2026', slot: 1, day: 'TUE', time: '06:20',
          availability: '999001', classification: 'CONFIRMED_ALL_THREE',
          classificationAr: 'مؤكدة في التقارير الثلاثة', classificationEn: 'Confirmed in all three' }
    ]
};
// full ID: Availability double expands to 2 rows, Day Plan 3, Free Slots 2 = 7, none deleted
let res = searchStudentSessions('999001', data);
assert.strictEqual(res.total, 7);
assert.strictEqual(res.rows.filter(r => r.source === 'Availability').length, 2, 'D expands inside shift');
assert.strictEqual(res.rows.filter(r => r.source === 'Day Plan').length, 3);
assert.strictEqual(res.rows.filter(r => r.source === 'Free Slots').length, 2);
// 3+ in one day flagged on Day Plan rows, sessions kept
const dpRows = res.rows.filter(r => r.source === 'Day Plan');
assert.ok(dpRows.every(r => r.isThreePlusDay && r.dayCount === 3), '3+/day flagged');
assert.ok(res.rows.filter(r => r.source === 'Free Slots').every(r => !r.isThreePlusDay),
    'one session per Free Slots date is not flagged');
// match status attached where available
const confirmed = res.rows.find(r => r.source === 'Day Plan' && r.slot === 1);
assert.strictEqual(confirmed.classification, 'CONFIRMED_ALL_THREE');
// partial search + Arabic digits
res = searchStudentSessions('999', data);
assert.ok(res.total > 7, 'partial search matches both students');
res = searchStudentSessions('٩٩٩٠٠١', data);
assert.strictEqual(res.total, 7, 'Arabic-Indic digits normalized');
// too short + no results
assert.strictEqual(searchStudentSessions('99', data).tooShort, true);
assert.strictEqual(searchStudentSessions('555555', data).total, 0);

console.log('client-hardening tests passed');
