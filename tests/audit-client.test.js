const assert = require('assert');
const { SDIDayPlanParser } = require('../js/dayPlanParser');
const { SDIPdfParser } = require('../js/pdfParser');
// threeWayComparison delegates violation counting to SDIDayPlanParser
// (a window global in the browser, loaded before it in index.html).
global.SDIDayPlanParser = SDIDayPlanParser;
const { SDIThreeWayComparison } = require('../js/threeWayComparison');

const DATE = '22/12/2026';
const session = (slot, studentId, extra = {}) => ({
    slot, studentId, studentName: `Student ${studentId}`,
    course: 'LMFM30R', location: 'R', ...extra
});
const plan = (instructorId, sessions, date = DATE) => ({
    instructorId, instructorName: `Instructor ${instructorId}`,
    shortName: `Instructor ${instructorId}`, date, sessions
});

// 1) Student with 3 Day Plan sessions in one day (across instructors):
// violation is reported and all three sessions are KEPT (2026-12-22 rule).
let dayPlan = SDIDayPlanParser.finalizeDayPlan([
    plan('100001', [session(1, '11111111'), session(2, '11111111')]),
    plan('100002', [session(3, '11111111')])
], 'DP.pdf');
let violations = SDIDayPlanParser.findDailyLimitViolations(dayPlan, null);
assert.strictEqual(violations.length, 1);
assert.strictEqual(violations[0].source, 'DAY_PLAN');
assert.strictEqual(violations[0].studentId, '11111111');
assert.strictEqual(violations[0].date, DATE);
assert.strictEqual(violations[0].count, 3);
assert.deepStrictEqual(violations[0].slots, [1, 2, 3]);
assert.strictEqual(violations[0].instructors.length, 2);
assert.strictEqual(dayPlan.stats.totalSessions, 3, 'sessions must be kept, not deleted');
assert.strictEqual(dayPlan.dailyLimitViolations.length, 1);
assert.ok(dayPlan.warnings.some(w => w.type === 'STUDENT_DAILY_LIMIT_EXCEEDED'
    && w.messageAr.includes('باقية')));

// 2) Two sessions in a day are allowed: no violation.
dayPlan = SDIDayPlanParser.finalizeDayPlan([
    plan('100001', [session(1, '11111111'), session(2, '11111111')])
], 'DP.pdf');
assert.deepStrictEqual(SDIDayPlanParser.findDailyLimitViolations(dayPlan, null), []);
assert.strictEqual(dayPlan.stats.totalSessions, 2);

// 2b) Motorcycle dual: a student who is student2 in one shared session is
// counted once for that session, not twice.
dayPlan = SDIDayPlanParser.finalizeDayPlan([
    plan('100001', [
        session(6, '11111111', { course: 'MCFM30R', location: 'Y' }),
        session(7, '22222222', {
            course: 'MCFM30R', location: 'Y', hasDualStudents: true,
            student2Id: '11111111', student2Name: 'Student 11111111'
        })
    ])
], 'DP.pdf');
assert.deepStrictEqual(SDIDayPlanParser.findDailyLimitViolations(dayPlan, null), [],
    'dual-student session must count once per student');

// 3) Three Free Slots sessions for one student across instructors: violation.
const freeSlots = {
    instructors: [{
        instructorId: '100001', instructorName: 'Instructor 100001',
        slots: [1, 2, 3], times: { 1: '06:20', 2: '07:00', 3: '07:40' },
        dates: [DATE], days: { [DATE]: 'TUE' }
    }],
    records: [
        { instructorId: '100001', instructorName: 'Instructor 100001', date: DATE, slot: 1, studentId: '11111111' },
        { instructorId: '100002', instructorName: 'Instructor 100002', date: DATE, slot: 2, studentId: '11111111' },
        { instructorId: '100003', instructorName: 'Instructor 100003', date: DATE, slot: 3, studentId: '11111111' },
        // duplicate of the same cell must not inflate the count
        { instructorId: '100003', instructorName: 'Instructor 100003', date: DATE, slot: 3, studentId: '11111111' },
        { instructorId: '100001', instructorName: 'Instructor 100001', date: DATE, slot: 2, studentId: '22222222' },
        { instructorId: '100001', instructorName: 'Instructor 100001', date: DATE, slot: 3, studentId: '22222222' }
    ]
};
violations = SDIDayPlanParser.findDailyLimitViolations(null, freeSlots);
assert.strictEqual(violations.length, 1);
assert.strictEqual(violations[0].source, 'FREE_SLOTS');
assert.strictEqual(violations[0].count, 3);
assert.strictEqual(violations[0].instructors.length, 3);
// ...and the three-way comparison surfaces the same violations
const threeWay = SDIThreeWayComparison.compare([], null, freeSlots);
assert.strictEqual(threeWay.dailyLimitViolations.length, 1);
assert.strictEqual(threeWay.dailyLimitViolations[0].studentId, '11111111');

// 4) Corrected empty Day Plan for instructor+date clears the old slice on
// merge, keeps other dates, and never appears as a ghost instructor.
const existing = SDIDayPlanParser.finalizeDayPlan([
    plan('100001', [session(1, '11111111')]),
    plan('100001', [session(1, '22222222')], '23/12/2026'),
    plan('100002', [session(1, '33333333')])
], 'DP-old.pdf');
const correctedEmpty = SDIDayPlanParser.finalizeDayPlan([
    { instructorId: '100001', instructorName: 'Instructor 100001', date: DATE, sessions: [] }
], 'DP-corrected.pdf');
assert.deepStrictEqual(correctedEmpty.instructors, []);
assert.strictEqual(correctedEmpty.emptyReplacements.length, 1);
assert.strictEqual(correctedEmpty.emptyReplacements[0].instructorId, '100001');
assert.strictEqual(correctedEmpty.emptyReplacements[0].date, DATE);

const merged = SDIDayPlanParser.mergeParsed(existing, correctedEmpty);
assert.strictEqual(merged.instructors.length, 2, 'only the corrected slice is cleared');
assert.ok(!merged.instructors.some(p => p.instructorId === '100001' && p.date === DATE));
assert.ok(merged.instructors.some(p => p.instructorId === '100001' && p.date === '23/12/2026'));
assert.ok(merged.instructors.some(p => p.instructorId === '100002' && p.date === DATE));
assert.strictEqual(merged.clearedSlices.length, 1);
assert.deepStrictEqual(merged.emptyReplacements, [], 'markers are consumed by the merge');

// Clearing the only slice yields an empty (but valid) Day Plan, not an error.
const onlySlice = SDIDayPlanParser.finalizeDayPlan([
    plan('100001', [session(1, '11111111')])
], 'DP.pdf');
const clearedAll = SDIDayPlanParser.mergeParsed(onlySlice, correctedEmpty);
assert.deepStrictEqual(clearedAll.instructors, []);
assert.strictEqual(clearedAll.stats.totalSessions, 0);

// 5) Availability D at the last slot of the shift does not cross into the
// next shift, and a warning is recorded; D one slot earlier still expands.
const [inst] = SDIPdfParser.buildOfficialInstructorsFromParsed([{
    id: '100001', name: 'Instructor 100001', shortName: 'Instructor 100001',
    students: [
        { id: '11111111', name: 'A', course: 'LMFM30D', days: 'SAT-MON-WED', slot: 10, time: '', startDate: '' },
        { id: '22222222', name: 'B', course: 'LMFM30D', days: 'SUN-TUE-THU', slot: 8, time: '', startDate: '' }
    ]
}]);
assert.strictEqual(inst.maxSlot, 10);
const slot10 = inst.fullSchedule.find(s => s.slot === 10);
const slot11 = inst.fullSchedule.find(s => s.slot === 11);
const slot9 = inst.fullSchedule.find(s => s.slot === 9);
assert.strictEqual(slot10.sat, 'occupied');
assert.strictEqual(slot11.sat, 'empty', 'D at last slot must not occupy the next shift');
assert.strictEqual(slot9.sun, 'occupied', 'D at slot 8 still expands to slot 9');
assert.ok(inst.parseWarnings.some(w => w.type === 'DOUBLE_AT_LAST_SLOT' && w.slot === 10));

// 5b) Defaulted days/course in Availability produce parse warnings.
const [instDefaults] = SDIPdfParser.buildOfficialInstructorsFromParsed([{
    id: '100002', name: 'Instructor 100002', shortName: 'Instructor 100002',
    students: [
        { id: '11111111', name: 'A', course: 'LMFM30R', days: 'SAT-THU', slot: 1, time: '', startDate: '', daysDefaulted: true, courseDefaulted: true }
    ]
}]);
assert.ok(instDefaults.parseWarnings.some(w => w.type === 'DEFAULT_DAYS_USED'));
assert.ok(instDefaults.parseWarnings.some(w => w.type === 'DEFAULT_COURSE_USED'));

console.log('audit-client tests passed');
