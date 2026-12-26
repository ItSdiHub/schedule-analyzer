const assert = require('assert');
const { SDIBalancePrediction } = require('../js/balancePrediction.js');
const { SDIDayPlanParser } = require('../js/dayPlanParser.js');

// Synthetic data only — never real student data in tests.
// 27/12/2026 is a Sunday (Sun-Tue-Thu group); 26/12/2026 is a Saturday
// (Sat-Mon-Wed group); Friday 01/01/2027 is the official day off.
const plan = (instructorId, instructorName, date, sessions) =>
    ({ instructorId, instructorName, date, sessions });
const sess = (slot, time, studentId, extra = {}) =>
    ({ slot, time, studentId, studentName: 'Student ' + studentId, course: 'LMFM30R', location: 'R', ...extra });
const dayPlan = (instructors, date) => ({ date, dates: [date], instructors });

// --- Countdown: balance 0 is occupied last session, frees next training day
{
    const dp = dayPlan([plan('1', 'Inst A', '27/12/2026', [
        sess(3, '07:40', '10000001', { remainingBalance: 0 }),
        sess(4, '08:20', '10000002', { remainingBalance: 1 }),
        sess(5, '09:15', '10000003', { remainingBalance: 2 }),
        sess(7, '10:35', '10000004', { remainingBalance: 3 }),
        sess(8, '11:30', '10000005') // blank balance: never recorded/shown
    ])], '27/12/2026');
    const r = SDIBalancePrediction.predict(dp, null);
    assert.strictEqual(r.baseDate, '27/12/2026');
    assert.strictEqual(r.windowEnd, '03/01/2027', '7-day window from latest Day Plan date');
    assert.deepStrictEqual(r.predictions.map(p => [p.studentId, p.lastSessionDate, p.freeDate]), [
        ['10000001', '27/12/2026', '29/12/2026'], // 0 occupied Sun, free Tue
        ['10000002', '29/12/2026', '31/12/2026'], // 1 -> Tue is 0/last, free Thu
        ['10000003', '31/12/2026', '03/01/2027']  // 2 -> Thu last, free Sun (window edge, included)
    ], 'balance 3 frees 05/01, outside the 7-day window; blank never appears');
    const all = SDIBalancePrediction.predict(dp, null, { includeOutsideWindow: true });
    assert.strictEqual(all.predictions.length, 4);
    assert.strictEqual(all.predictions[3].freeDate, '05/01/2027');
    assert.ok(!JSON.stringify(all).includes('10000005'), 'blank balance not recorded or displayed');
}

// --- Friday skip: Thu balance 0 frees Sunday, not Friday/Saturday
{
    const dp = dayPlan([plan('1', 'Inst A', '31/12/2026', [
        sess(3, '07:40', '10000001', { remainingBalance: 0 })
    ])], '31/12/2026'); // Thursday
    const r = SDIBalancePrediction.predict(dp, null);
    assert.strictEqual(r.predictions[0].freeDate, '03/01/2027', 'Friday 01/01 skipped');
}

// --- Sat-Mon-Wed group
{
    const dp = dayPlan([plan('1', 'Inst A', '26/12/2026', [
        sess(3, '07:40', '10000001', { remainingBalance: 1 })
    ])], '26/12/2026'); // Saturday
    const r = SDIBalancePrediction.predict(dp, null);
    assert.deepStrictEqual(
        [r.predictions[0].lastSessionDate, r.predictions[0].freeDate],
        ['28/12/2026', '30/12/2026'], 'Sat balance 1 -> Mon last, Wed free');
}

// --- Empty covered day (official holiday) is skipped
{
    const dp = dayPlan([plan('1', 'Inst A', '27/12/2026', [
        sess(3, '07:40', '10000001', { remainingBalance: 0 })
    ])], '27/12/2026');
    const freeSlots = {
        instructors: [{ instructorId: '1', dates: ['29/12/2026', '31/12/2026'] }],
        records: [{ instructorId: '1', date: '31/12/2026', slot: 9, studentId: '10000009' }]
    };
    const r = SDIBalancePrediction.predict(dp, freeSlots);
    assert.strictEqual(r.predictions[0].freeDate, '31/12/2026',
        'Tue 29/12 covered-but-empty (holiday) skipped, frees Thu');
}

// --- Manual fix session consumes balance, its one-off slot not predicted
{
    // Balance 2 on Sun; a fix session Mon (other group/time) consumes one,
    // so Tue recurring is the last (0) and the slot frees Thu, not Sun.
    const dp = dayPlan([
        plan('1', 'Inst A', '27/12/2026', [sess(3, '07:40', '10000001', { remainingBalance: 2 })]),
        plan('2', 'Inst B', '28/12/2026', [sess(9, '13:45', '10000001')])
    ], '28/12/2026');
    const r = SDIBalancePrediction.predict(dp, null);
    assert.strictEqual(r.predictions.length, 1, 'fix slot itself is not predicted to free');
    assert.deepStrictEqual(
        [r.predictions[0].instructorId, r.predictions[0].lastSessionDate, r.predictions[0].freeDate],
        ['1', '29/12/2026', '31/12/2026'], 'fix session brought freeing earlier');
}

// --- Two sessions a day share one balance; each slot frees separately
{
    // Recurring slots 3 (07:40) and 5 (09:15) Sun-Tue-Thu, balance 3 at
    // Sun slot 3: Sun slot5 (2), Tue slot3 (1), Tue slot5 (0, last).
    // Slot 3 frees Thu 07:40, slot 5 frees Thu 09:15.
    const dp = dayPlan([
        plan('1', 'Inst A', '27/12/2026', [
            sess(3, '07:40', '10000001', { remainingBalance: 3 }),
            sess(5, '09:15', '10000001')
        ]),
        plan('1', 'Inst A', '29/12/2026', [
            sess(3, '07:40', '10000001'),
            sess(5, '09:15', '10000001')
        ])
    ], '29/12/2026');
    const r = SDIBalancePrediction.predict(dp, null, { includeOutsideWindow: true });
    // Latest balance observation is Sun (only numeric one); window base is
    // latest Day Plan date 29/12, both Thu frees are inside 7 days anyway.
    assert.deepStrictEqual(r.predictions.map(p => [p.slot, p.lastSessionDate, p.freeDate]), [
        [3, '29/12/2026', '31/12/2026'],
        [5, '29/12/2026', '31/12/2026']
    ]);
}

// --- Trainer change: only the new trainer's slot is predicted
{
    const dp = dayPlan([
        plan('1', 'Old Inst', '22/12/2026', [sess(3, '07:40', '10000001')]),
        plan('1', 'Old Inst', '24/12/2026', [sess(3, '07:40', '10000001')]),
        plan('2', 'New Inst', '27/12/2026', [sess(6, '09:55', '10000001', { remainingBalance: 0 })])
    ], '27/12/2026');
    const r = SDIBalancePrediction.predict(dp, null);
    assert.strictEqual(r.predictions.length, 1);
    assert.deepStrictEqual(
        [r.predictions[0].instructorId, r.predictions[0].slot, r.predictions[0].freeDate],
        ['2', 6, '29/12/2026'], 'old trainer pattern is history after the change');
}

// --- Newer data overrides: still booked after predicted free date
{
    const dp = dayPlan([
        plan('1', 'Inst A', '27/12/2026', [sess(3, '07:40', '10000001', { remainingBalance: 0 })]),
        plan('1', 'Inst A', '29/12/2026', [sess(3, '07:40', '10000001')]) // renewed/still booked
    ], '29/12/2026');
    const r = SDIBalancePrediction.predict(dp, null, { includeOutsideWindow: true });
    assert.strictEqual(r.predictions.length, 0, 'newer booking suppresses the prediction');
}
{
    // Another student already booked at the predicted free slot/date.
    const dp = dayPlan([plan('1', 'Inst A', '27/12/2026', [
        sess(3, '07:40', '10000001', { remainingBalance: 0 })
    ])], '27/12/2026');
    const freeSlots = {
        instructors: [{ instructorId: '1', dates: ['29/12/2026'] }],
        records: [{ instructorId: '1', date: '29/12/2026', slot: 3, time: '07:40', studentId: '10000002' }]
    };
    const r = SDIBalancePrediction.predict(dp, freeSlots);
    assert.strictEqual(r.predictions.length, 0, 'slot already rebooked is not freeing');
}

// --- Y/R do not affect the calculation
{
    const dp = dayPlan([plan('1', 'Inst A', '27/12/2026', [
        sess(3, '07:40', '10000001', { remainingBalance: 0, location: 'Y' }),
        sess(4, '08:20', '10000002', { remainingBalance: 0, location: 'R' })
    ])], '27/12/2026');
    const r = SDIBalancePrediction.predict(dp, null);
    assert.deepStrictEqual(r.predictions.map(p => p.freeDate), ['29/12/2026', '29/12/2026']);
}

// --- "-1 Must Pay" is exactly balance 0: occupied last, frees next day
{
    const dp = dayPlan([plan('1', 'Inst A', '27/12/2026', [
        sess(11, '12:00', '10000001', { remainingBalance: -1, balanceMustPay: true }),
        sess(12, '12:30', '10000002', { remainingBalance: 0 })
    ])], '27/12/2026'); // Sunday
    const r = SDIBalancePrediction.predict(dp, null);
    assert.deepStrictEqual(r.predictions.map(p => [p.studentId, p.balance, p.balanceMustPay, p.lastSessionDate, p.freeDate]), [
        ['10000001', -1, true, '27/12/2026', '29/12/2026'],
        ['10000002', 0, false, '27/12/2026', '29/12/2026']
    ], 'Must Pay frees next training day like 0, flag kept for display');
    const html = SDIBalancePrediction.renderHtml(r, { lang: 'ar' });
    assert.ok(html.includes('-1 Must Pay'), 'balance cell shows -1 Must Pay, not plain 0');
}

// --- Balance text parsing variants (PDF zone text / Excel cell)
{
    const parse = SDIDayPlanParser.parseBalanceText;
    assert.deepStrictEqual(parse('-1 Must Pay'), { remainingBalance: -1, balanceMustPay: true });
    assert.deepStrictEqual(parse('-1MustPay'), { remainingBalance: -1, balanceMustPay: true });
    assert.deepStrictEqual(parse(' - 1  must pay '), { remainingBalance: -1, balanceMustPay: true });
    assert.deepStrictEqual(parse('Must Pay'), { remainingBalance: -1, balanceMustPay: true });
    assert.deepStrictEqual(parse(-1), { remainingBalance: -1 });
    assert.deepStrictEqual(parse('0'), { remainingBalance: 0 });
    assert.deepStrictEqual(parse(' 3 '), { remainingBalance: 3 });
    assert.strictEqual(parse(''), null, 'blank: nothing recorded');
    assert.strictEqual(parse(undefined), null);
    assert.strictEqual(parse('abc'), null);
}


// --- Grouped by trainer, sorted by time, no repeated slot, training days
// (Mahmoud 2026-12-26). DP4-shaped: several trainers, one date, balances
// 0/1/2 inside the window; count must stay the deduped slot count.
{
    const dp = dayPlan([
        plan('2', 'Trainer B', '27/12/2026', [ // Sunday group
            sess(5, '09:15', '10000021', { remainingBalance: 1 }),
            sess(3, '07:40', '10000022', { remainingBalance: 0 })
        ]),
        plan('1', 'Trainer A', '27/12/2026', [
            sess(4, '08:20', '10000011', { remainingBalance: 2 }),
            sess(3, '07:40', '10000012', { remainingBalance: 0 })
        ]),
        plan('3', 'Trainer C', '26/12/2026', [ // Saturday group
            sess(3, '07:40', '10000031', { remainingBalance: 0 })
        ])
    ], '27/12/2026');
    const r = SDIBalancePrediction.predict(dp, null);
    assert.strictEqual(r.predictions.length, 5, 'count unchanged: one row per freeing slot');
    assert.deepStrictEqual(r.predictions.map(p => [p.instructorName, p.time, p.studentId]), [
        ['Trainer A', '07:40', '10000012'],
        ['Trainer A', '08:20', '10000011'],
        ['Trainer B', '07:40', '10000022'],
        ['Trainer B', '09:15', '10000021'],
        ['Trainer C', '07:40', '10000031']
    ], 'grouped by trainer, slots by time within trainer (not by free date)');
    assert.deepStrictEqual(r.predictions.map(p => p.trainingGroup), [
        [0, 2, 4], [0, 2, 4], [0, 2, 4], [0, 2, 4], [6, 1, 3]
    ], 'approved training group carried per slot');
    const html = SDIBalancePrediction.renderHtml(r, { lang: 'ar' });
    assert.strictEqual((html.match(/predicted-free-trainer/g) || []).length, 3,
        'one heading per trainer');
    assert.ok(html.indexOf('Trainer A') < html.indexOf('Trainer B') &&
              html.indexOf('Trainer B') < html.indexOf('Trainer C'),
        'trainer headings in order');
    assert.ok(html.includes('الأحد - الثلاثاء - الخميس'), 'Sun-Tue-Thu days label (ar)');
    assert.ok(html.includes('السبت - الاثنين - الأربعاء'), 'Sat-Mon-Wed days label (ar)');
    assert.ok(html.includes('أيام التدريب'), 'training-days column (ar)');
    const htmlEn = SDIBalancePrediction.renderHtml(r, { lang: 'en' });
    assert.ok(htmlEn.includes('Sunday - Tuesday - Thursday'), 'Sun-Tue-Thu days label (en)');
    assert.ok(htmlEn.includes('Saturday - Monday - Wednesday'), 'Sat-Mon-Wed days label (en)');
    // A duplicated identical prediction renders once, earliest free date kept.
    const dup = { predictions: [...r.predictions, { ...r.predictions[0] },
        { ...r.predictions[0], freeDate: '31/12/2026' }] };
    const dupHtml = SDIBalancePrediction.renderHtml(dup, { lang: 'ar' });
    assert.strictEqual((dupHtml.match(/\(#10000012\)/g) || []).length, 1,
        'same trainer+slot+student never repeated');
    assert.strictEqual(SDIBalancePrediction.dedupePredictions(dup.predictions).length, 5);
    assert.strictEqual(
        SDIBalancePrediction.dedupePredictions(dup.predictions)
            .find(p => p.studentId === '10000012').freeDate,
        '29/12/2026', 'earliest free date kept on dedupe');
}

// --- Parser: balance column captured by position, blank stays absent.
// Mock pdf.js items in DP4 shape: transform[4]=row coord, transform[5]=
// column coord (slot ~170, time ~194, name ~255-392, course ~426,
// R/Y ~515, balance ~561, student ID ~730).
(async () => {
    const item = (str, row, col) => ({ str, transform: [1, 0, 0, 1, row, col] });
    const rowItems = (row, slot, time, name, loc, balance, id) => [
        item(String(slot), row, 170), item(time, row, 194),
        ...name.split(' ').map((w, i) => item(w, row, 260 + i * 40)),
        item('LMFM30R', row, 426), item(loc, row, 515),
        ...(balance === null ? [] : [item(String(balance), row, 561)]),
        item(id, row, 730)
    ];
    const items = [
        item('Staff', 90, 297), item('ID:', 90, 327), item('MHAMED', 90, 346),
        item('102414', 106, 346), item('Test', 106, 413), item('Instructor', 106, 450),
        item('27/12/2026', 106, 684),
        ...rowItems(165, 3, '07:40', 'STUDENT ONE', 'R', 0, '10000001'),
        ...rowItems(187, 4, '08:20', 'STUDENT TWO', 'Y', 2, '10000002'),
        ...rowItems(209, 5, '09:15', 'STUDENT THREE', 'R', null, '10000003'),
        // "-1 Must Pay" split into separate text items (DP4 shape)
        item('11', 231, 170), item('12:00', 231, 194),
        item('STUDENT', 231, 260), item('FOUR', 231, 300),
        item('MCFM25R', 231, 426), item('R', 231, 515),
        item('-1', 231, 539), item('Must', 231, 550), item('Pay', 231, 573),
        item('10000004', 231, 730),
        // "-1 Must Pay" as a single text item
        ...rowItems(253, 12, '12:30', 'STUDENT FIVE', 'R', '-1 Must Pay', '10000005')
    ];
    globalThis.pdfjsLib = {
        GlobalWorkerOptions: {},
        getDocument: () => ({
            promise: Promise.resolve({
                numPages: 1,
                getPage: async () => ({ getTextContent: async () => ({ items }) })
            })
        })
    };
    const parsed = await SDIDayPlanParser.parsePdfFile({
        name: 'DP-synthetic.pdf', arrayBuffer: async () => new ArrayBuffer(0)
    });
    const sessions = parsed.instructors[0].sessions;
    assert.strictEqual(sessions.length, 5);
    assert.strictEqual(sessions[0].remainingBalance, 0, 'balance 0 captured (not treated as blank)');
    assert.strictEqual(sessions[1].remainingBalance, 2);
    assert.ok(!('remainingBalance' in sessions[2]), 'blank balance: no field recorded');
    assert.deepStrictEqual(
        [sessions[3].remainingBalance, sessions[3].balanceMustPay], [-1, true],
        'split "-1" "Must" "Pay" items captured as Must Pay');
    assert.deepStrictEqual(
        [sessions[4].remainingBalance, sessions[4].balanceMustPay], [-1, true],
        'single "-1 Must Pay" item captured as Must Pay');
    const r = SDIBalancePrediction.predict(parsed, null);
    assert.deepStrictEqual(r.predictions.map(p => [p.studentId, p.freeDate]),
        [['10000001', '29/12/2026'], ['10000002', '03/01/2027'],
         ['10000004', '29/12/2026'], ['10000005', '29/12/2026']],
        'Must Pay slots free next training day like balance 0; rows sorted by trainer then time');
    assert.ok(SDIBalancePrediction.renderHtml(r, { lang: 'ar' }).includes('-1 Must Pay'));

    // Rendered section is bilingual; Mahmoud asked for no explanatory
    // header note in the UI (2026-12-26), in either language.
    const html = SDIBalancePrediction.renderHtml(r, { lang: 'ar' });
    assert.ok(html.includes('حصص ستتحرر خلال 7 أيام'));
    assert.ok(!html.includes('ليس خاليًا مؤكدًا'), 'header note removed (ar)');
    assert.ok(!html.includes('من تاريخ أحدث Day Plan'), 'from-date line removed (ar)');
    const htmlEn = SDIBalancePrediction.renderHtml(r, { lang: 'en' });
    assert.ok(htmlEn.includes('Slots Freeing Within 7 Days'));
    assert.ok(!htmlEn.includes('Predicted is not confirmed free'), 'header note removed (en)');
    assert.ok(!htmlEn.includes('From latest Day Plan date'), 'from-date line removed (en)');
    assert.ok(!html.includes('10000003'), 'blank-balance student never displayed');

    console.log('balance-prediction tests passed');
})().catch(err => { console.error(err); process.exit(1); });
