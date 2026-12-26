const assert = require('assert');
const { SDIComparisonEngine } = require('../js/comparisonEngine.js');

// Synthetic data only — never real student data in tests.
// Rule (Mahmoud 2026-12-26): judgement is the BASIC appointment only.
// Active in Availability at main trainer/time, basic slot empty in the
// latest Day Plan for that trainer in the student's group => possibly
// stopped. Fix sessions (main trainer other time, or another trainer)
// do not affect it and are never themselves flagged.
// 27/12/2026 Sunday, 29/12/2026 Tuesday (Sun group); 26/12 Saturday.

function availInstructor(overrides = {}) {
    const fullSchedule = [];
    for (let slot = 1; slot <= 10; slot++) {
        fullSchedule.push({ slot, sat: 'empty', sun: 'empty', satDetails: {}, sunDetails: {} });
    }
    const inst = {
        id: '900001', name: 'Synthetic Main Trainer', shortName: 'Main',
        category: 'LMFM', shift: 'S1', gender: 'male', minSlot: 1, maxSlot: 10,
        fullSchedule, students: [], ...overrides
    };
    return inst;
}
function occupy(inst, slot, group, details) {
    const s = inst.fullSchedule.find(x => x.slot === slot);
    s[group] = 'occupied';
    s[group + 'Details'] = details;
    return inst;
}
const plan = (instructorId, instructorName, date, sessions) =>
    ({ instructorId, instructorName, date, sessions });
const sess = (slot, studentId) =>
    ({ slot, time: '07:40', studentId, studentName: 'Student ' + studentId, course: 'LMFM30R', location: 'R' });
const dayPlan = (instructors, date) => ({ date, dates: [date], instructors });
const stoppedSlots = r => r.instructors.flatMap(i => i.slots.filter(s => s.isStopped));

// --- Basic slot empty in Day Plan => flagged stopped with clear wording
{
    const inst = occupy(availInstructor(), 3, 'sun',
        { studentName: 'Synthetic Stopped', studentId: '10000001', course: 'LMFM30R', location: 'R' });
    const dp = dayPlan([plan('900001', 'Synthetic Main Trainer', '27/12/2026',
        [sess(1, '10000009')])], '27/12/2026');
    const r = SDIComparisonEngine.compare([inst], dp, 'auto');
    assert.strictEqual(r.stats.stoppedSessions, 1);
    assert.strictEqual(r.stats.notInPlanSessions, 1);
    const [s] = stoppedSlots(r);
    assert.strictEqual(s.slot, 3);
    assert.strictEqual(s.studentId, '10000001');
    assert.ok(s.statusTextAr.includes('فعال في Availability'));
    assert.ok(s.statusTextAr.includes('موعده الأساسي'));
    assert.ok(s.statusTextAr.includes('مراجعة وتفعيل'));
    assert.ok(s.statusTextEn.includes('active in Availability'));
    assert.strictEqual(s.badgeClass, 'badge-stopped');
    assert.strictEqual(r.instructors[0].stats.stopped, 1);
}

// --- Basic slot present in Day Plan => not flagged
{
    const inst = occupy(availInstructor(), 3, 'sun',
        { studentName: 'Synthetic Active', studentId: '10000002', course: 'LMFM30R', location: 'R' });
    const dp = dayPlan([plan('900001', 'Synthetic Main Trainer', '27/12/2026',
        [sess(3, '10000002')])], '27/12/2026');
    const r = SDIComparisonEngine.compare([inst], dp, 'auto');
    assert.strictEqual(r.stats.stoppedSessions, 0);
    assert.strictEqual(stoppedSlots(r).length, 0);
}

// --- Fix elsewhere (main trainer other time + another trainer) still
// flagged; the fix slots themselves are manual-extra, never stopped
{
    const inst = occupy(availInstructor(), 3, 'sun',
        { studentName: 'Synthetic Fix', studentId: '10000003', course: 'LMFM30R', location: 'R' });
    const other = availInstructor({ id: '900002', name: 'Synthetic Other Trainer' });
    const dp = dayPlan([
        plan('900001', 'Synthetic Main Trainer', '27/12/2026', [sess(5, '10000003')]),
        plan('900002', 'Synthetic Other Trainer', '27/12/2026', [sess(6, '10000003')])
    ], '27/12/2026');
    const r = SDIComparisonEngine.compare([inst, other], dp, 'auto');
    assert.strictEqual(r.stats.stoppedSessions, 1, 'fix does not cancel the basic-slot judgement');
    const fixSlots = r.instructors.flatMap(i => i.slots.filter(s => s.status === 'MANUAL_EXTRA'));
    assert.strictEqual(fixSlots.length, 2);
    assert.ok(fixSlots.every(s => !s.isStopped), 'fix session itself is not flagged red');
}

// --- Trainer absent from partial Day Plan => never flagged
{
    const inst = occupy(availInstructor(), 3, 'sun',
        { studentName: 'Synthetic Absent', studentId: '10000004', course: 'LMFM30R', location: 'R' });
    const other = availInstructor({ id: '900002', name: 'Synthetic Other Trainer' });
    const dp = dayPlan([plan('900002', 'Synthetic Other Trainer', '27/12/2026',
        [sess(1, '10000009')])], '27/12/2026');
    const r = SDIComparisonEngine.compare([inst, other], dp, 'auto');
    assert.strictEqual(r.stats.stoppedSessions, 0);
    assert.ok(r.missingFromPlanInstructors.some(i => i.id === '900001'));
}

// --- Wrong-group Day Plan date => not flagged (auto and manual override)
{
    const inst = occupy(availInstructor(), 3, 'sun',
        { studentName: 'Synthetic Sun', studentId: '10000005', course: 'LMFM30R', location: 'R' });
    const dp = dayPlan([plan('900001', 'Synthetic Main Trainer', '26/12/2026',
        [sess(1, '10000009')])], '26/12/2026'); // Saturday group
    assert.strictEqual(SDIComparisonEngine.compare([inst], dp, 'auto').stats.stoppedSessions, 0);
    assert.strictEqual(SDIComparisonEngine.compare([inst], dp, 'sun').stats.stoppedSessions, 0,
        'manual day override cannot flag from a wrong-group plan date');
}

// --- No student identity in Availability => no false red, old wording kept
{
    const inst = occupy(availInstructor(), 3, 'sun', { course: 'LMFM30R', location: 'R' });
    const dp = dayPlan([plan('900001', 'Synthetic Main Trainer', '27/12/2026', [])], '27/12/2026');
    const r = SDIComparisonEngine.compare([inst], dp, 'auto');
    assert.strictEqual(r.stats.notInPlanSessions, 1);
    assert.strictEqual(r.stats.stoppedSessions, 0);
    const s = r.instructors[0].slots.find(x => x.slot === 3);
    assert.strictEqual(s.isStopped, false);
    assert.ok(s.statusTextAr.includes('غير مدرجة'));
}

// --- Identity recovered from instructor students list
{
    const inst = occupy(availInstructor({
        students: [{ slot: 3, days: 'SUN-TUE-THU', name: 'Synthetic Listed', id: '10000006', course: 'LMFM30R' }]
    }), 3, 'sun', { course: 'LMFM30R', location: 'R' });
    const dp = dayPlan([plan('900001', 'Synthetic Main Trainer', '27/12/2026', [])], '27/12/2026');
    const r = SDIComparisonEngine.compare([inst], dp, 'auto');
    assert.strictEqual(r.stats.stoppedSessions, 1);
    assert.strictEqual(stoppedSlots(r)[0].studentId, '10000006');
}

// --- Latest Day Plan date for the group governs, older plans do not flag
{
    const inst = occupy(availInstructor(), 3, 'sun',
        { studentName: 'Synthetic Latest', studentId: '10000007', course: 'LMFM30R', location: 'R' });
    const dp = dayPlan([
        plan('900001', 'Synthetic Main Trainer', '27/12/2026', []),
        plan('900001', 'Synthetic Main Trainer', '29/12/2026', [sess(3, '10000007')])
    ], '29/12/2026');
    assert.strictEqual(SDIComparisonEngine.compare([inst], dp, 'auto').stats.stoppedSessions, 0,
        'present in latest plan: older empty plan must not flag');
    const dp2 = dayPlan([
        plan('900001', 'Synthetic Main Trainer', '27/12/2026', [sess(3, '10000007')]),
        plan('900001', 'Synthetic Main Trainer', '29/12/2026', [])
    ], '29/12/2026');
    assert.strictEqual(SDIComparisonEngine.compare([inst], dp2, 'auto').stats.stoppedSessions, 1,
        'empty in latest plan: flagged once, not per plan entry');
}

// --- Fixed (manual) Availability slot is not a basic appointment
{
    const inst = occupy(availInstructor(), 3, 'sun',
        { studentName: 'Synthetic Fixed', studentId: '10000008', course: 'LMFM30R', location: 'R', isFixed: true });
    const dp = dayPlan([plan('900001', 'Synthetic Main Trainer', '27/12/2026', [])], '27/12/2026');
    assert.strictEqual(SDIComparisonEngine.compare([inst], dp, 'auto').stats.stoppedSessions, 0);
}

// --- Date parsing for latest-plan selection
{
    assert.ok(SDIComparisonEngine.parsePlanDateValue('29/12/2026') >
        SDIComparisonEngine.parsePlanDateValue('27/12/2026'));
    assert.strictEqual(SDIComparisonEngine.parsePlanDateValue('2026-12-29'),
        SDIComparisonEngine.parsePlanDateValue('29/12/2026'));
    assert.strictEqual(SDIComparisonEngine.parsePlanDateValue(''), -1);
}

console.log('stopped-student tests passed');
