const assert = require('assert');
const Compact = require('../js/compactEmptyReport.js');

const row = (id, name, date, slot, time, classification) => ({
    instructorId: id, instructorName: name, date, day: 'Tuesday', slot, time,
    classification, isError: classification.includes('ERROR'),
    classificationAr: 'خطأ مراجعة', classificationEn: 'Review error'
});

const rows = [
    // Instructor A: 3 consecutive free + 1 separate free on 22/12
    row('1', 'Ahmed', '22/12/2026', 5, '09:15', 'ALL_EMPTY_FREE'),
    row('1', 'Ahmed', '22/12/2026', 6, '09:55', 'ALL_EMPTY_FREE'),
    row('1', 'Ahmed', '22/12/2026', 7, '10:35', 'ALL_EMPTY_FREE'),
    row('1', 'Ahmed', '22/12/2026', 12, '14:25', 'ALL_EMPTY_FREE'),
    // manual/stopped and confirmed must never count as free
    row('1', 'Ahmed', '22/12/2026', 8, '11:30', 'FREE_ONLY_MANUAL_OR_STOPPED'),
    row('2', 'Bilal', '22/12/2026', 1, '06:20', 'CONFIRMED_ALL_THREE'),
    // review error listed apart
    row('2', 'Bilal', '22/12/2026', 2, '07:00', 'AV_OCCUPIED_FREE_EMPTY_ERROR'),
    // second date, instructor B free once; instructor C never free
    row('2', 'Bilal', '23/12/2026', 3, '07:40', 'ALL_EMPTY_FREE'),
    row('3', 'Carim', '23/12/2026', 3, '07:40', 'CONFIRMED_ALL_THREE')
];

const model = Compact.buildModel(rows, [
    { id: '1', name: 'Ahmed', shiftCode: 'S1', vehicleType: 'LMFM' },
    { id: '2', name: 'Bilal', shiftCode: 'S2', vehicleType: 'LMFA' },
    { id: '3', name: 'Carim', shiftCode: 'S1', vehicleType: 'MC' }
]);

assert.strictEqual(model.totalFree, 5, 'only ALL_EMPTY_FREE counts');
assert.strictEqual(model.errors.length, 1);
assert.strictEqual(model.instructorsTotal, 3);
assert.strictEqual(model.instructorsWithoutFree, 1, 'Carim omitted but counted');
assert.strictEqual(model.dates.length, 2);
const day1 = model.dates[0];
assert.strictEqual(day1.freeCount, 4);
assert.strictEqual(day1.instructors.length, 1, 'instructor without free omitted from table');
assert.deepStrictEqual(day1.instructors[0].ranges.map(r => Compact.rangeLabel(r)),
    ['09:15–10:35 (3)', '14:25'], 'consecutive slots collapse to a range');

const html = Compact.renderHtml(model, { lang: 'ar', issuedAt: '23/12/2026 08:30' });
assert.ok(html.includes('09:15–10:35 (3)'));
assert.ok(html.includes('أخطاء تحتاج مراجعة'));
assert.ok(!html.includes('11:30'), 'manual/stopped slot time must not appear');
assert.ok(html.includes('مدربون بلا أي حصة فارغة'));

console.log('compact-empty tests passed');
