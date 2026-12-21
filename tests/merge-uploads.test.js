const assert = require('assert');
const { SDIDayPlanParser } = require('../js/dayPlanParser');
const { SDIFreeSlotsParser } = require('../js/freeSlotsParser');

const plan = (date, instructorId, studentId) => ({
    fileName: `DP-${date}.pdf`, date, dates: [date],
    instructors: [{
        instructorId, instructorName: `Instructor ${instructorId}`, date,
        sessions: [{ slot: 1, studentId, studentName: 'Student', location: 'R' }]
    }]
});

// Uploading tomorrow's Day Plan alone keeps today; re-uploading the same
// instructor+date replaces it with the newer report.
let dayPlan = SDIDayPlanParser.mergeParsed(
    plan('19/12/2026', '100001', '11111111'),
    plan('20/12/2026', '100001', '22222222')
);
assert.deepStrictEqual(dayPlan.dates.sort(), ['19/12/2026', '20/12/2026']);
assert.strictEqual(dayPlan.instructors.length, 2);
dayPlan = SDIDayPlanParser.mergeParsed(dayPlan, plan('19/12/2026', '100001', '33333333'));
assert.strictEqual(dayPlan.instructors.length, 2);
assert.strictEqual(
    dayPlan.instructors.find(p => p.date === '19/12/2026').sessions[0].studentId,
    '33333333'
);
// A second file for the same date with other instructors (DP1 then DP2,
// uploaded one after another) adds them instead of replacing the first.
dayPlan = SDIDayPlanParser.mergeParsed(dayPlan, plan('19/12/2026', '100002', '44444444'));
assert.strictEqual(dayPlan.instructors.length, 3);

const free = (dates, records) => ({
    fileName: 'FREE.pdf', pages: 1,
    instructors: [{
        instructorId: '100001', instructorName: 'Instructor 100001',
        slots: [1, 2], times: { 1: '06:20', 2: '07:00' },
        dates, days: Object.fromEntries(dates.map(d => [d, 'SAT']))
    }],
    records
});

// A newer Free Slots report covering 19/12 replaces that date's cells, so a
// slot that became free disappears, while 20/12 from before is kept.
let freeSlots = SDIFreeSlotsParser.mergeParsed(
    free(['19/12/2026', '20/12/2026'], [
        { instructorId: '100001', date: '19/12/2026', slot: 1, studentId: '11111111' },
        { instructorId: '100001', date: '20/12/2026', slot: 1, studentId: '22222222' }
    ]),
    free(['19/12/2026'], [
        { instructorId: '100001', date: '19/12/2026', slot: 2, studentId: '33333333' }
    ])
);
assert.deepStrictEqual(freeSlots.dates.sort(), ['19/12/2026', '20/12/2026']);
assert.deepStrictEqual(
    freeSlots.records.map(r => `${r.date}|${r.slot}|${r.studentId}`).sort(),
    ['19/12/2026|2|33333333', '20/12/2026|1|22222222']
);
assert.strictEqual(freeSlots.stats.occupied, 2);
assert.strictEqual(freeSlots.stats.totalCells, 4);

console.log('merge-uploads tests passed');
