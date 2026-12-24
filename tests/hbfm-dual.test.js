const assert = require('assert');
const { SDIPdfParser } = require('../js/pdfParser');
const { SDIDayPlanParser } = require('../js/dayPlanParser');

// مدرب مزدوج الفئة: شاحنة ثقيلة HTFM وباص ثقيل HBFM في نفس الوردية
const parsed = [{
    id: '900001', name: 'Dual Heavy Instructor', gender: 'male',
    students: [
        { slot: 13, days: 'SAT-MON-WED', id: '11111111', name: 'A', course: 'HTFM20R', startDate: '01-12-2026' },
        { slot: 14, days: 'SAT-MON-WED', id: '22222222', name: 'B', course: 'HBFM20R', startDate: '01-12-2026' },
        { slot: 15, days: 'SUN-TUE-THU', id: '33333333', name: 'C', course: 'HBFM20R', startDate: '01-12-2026' },
        { slot: 16, days: 'SUN-TUE-THU', id: '44444444', name: 'D', course: 'HTFM20R', startDate: '01-12-2026' }
    ]
}];
const [inst] = SDIPdfParser.buildOfficialInstructorsFromParsed(parsed);
assert.deepStrictEqual([...inst.categories].sort(), ['HB', 'HT'], 'both categories kept');
assert.strictEqual(inst.categoryCounts.HB, 2);
assert.strictEqual(inst.categoryCounts.HT, 2);
assert.strictEqual(inst.shiftCode, 'HTFM+HBFM-S2');
assert.strictEqual(inst.minSlot, 13);
assert.strictEqual(inst.maxSlot, 24);
assert.ok(inst.vehicleType.includes('HBFM') && inst.vehicleType.includes('HTFM'));
// حصص الباص ظاهرة في الجدول بكود دورتها
const hbSlots = inst.fullSchedule.filter(s =>
    (s.satDetails && /^HB/.test(s.satDetails.course || '')) ||
    (s.sunDetails && /^HB/.test(s.sunDetails.course || '')));
assert.strictEqual(hbSlots.length, 2);

// مدرب باص ثقيل فقط: فئة HB ووردية 12 حصة
const [busOnly] = SDIPdfParser.buildOfficialInstructorsFromParsed([{
    id: '900002', name: 'Bus Only', gender: 'male',
    students: [{ slot: 1, days: 'SAT-THU', id: '55555555', name: 'E', course: 'HBFM20R', startDate: '01-12-2026' }]
}]);
assert.strictEqual(busOnly.category, 'HB');
assert.strictEqual(busOnly.shiftCode, 'HBFM-S1');
assert.strictEqual(busOnly.maxSlot, 12);

// قاعدة حد الحصتين: 3 حصص لطالب في يوم (منها باص وشاحنة) تُنبَّه وتبقى
const violations = SDIDayPlanParser.findDailyLimitViolations({
    date: '24/12/2026',
    instructors: [{
        instructorId: '900001', instructorName: 'Dual', date: '24/12/2026',
        sessions: [
            { slot: 13, studentId: '77777777', course: 'HTFM20R' },
            { slot: 14, studentId: '77777777', course: 'HBFM20R' },
            { slot: 15, studentId: '77777777', course: 'HBFM20R' },
            { slot: 16, studentId: '88888888', course: 'HBFM20R' },
            { slot: 17, studentId: '88888888', course: 'HTFM20R' }
        ]
    }]
}, null);
assert.strictEqual(violations.length, 1, 'only the 3-session student is flagged');
assert.strictEqual(violations[0].count, 3);

// قاعدة السعة المشتركة: 24 إجمالية عبر مجموعتي الأيام (12 لكل مجموعة،
// الجمعة إجازة بلا سعة). مزدوج عنده 5 باص في مجموعة واحدة: سعة الشاحنة
// في تلك المجموعة 12-5=7، وإجمالاً HT=19 وHB=5 والمجموع 24 لا 48.
const { allocateHeavyCapacity } = require('../js/app');
let alloc = allocateHeavyCapacity(24, 8, 11, 5);
assert.deepStrictEqual(alloc, { HT: { cap: 19, emp: 8 }, HB: { cap: 5, emp: 0 } });
assert.strictEqual(alloc.HT.cap + alloc.HB.cap, 24, 'shared total capacity is 24');
// باص فقط: سعته كالشاحنة تماماً 24 وفارغته تحت الباص
alloc = allocateHeavyCapacity(24, 19, 0, 5);
assert.deepStrictEqual(alloc, { HT: { cap: 0, emp: 0 }, HB: { cap: 24, emp: 19 } });
// شاحنة فقط: لا خصم
alloc = allocateHeavyCapacity(24, 9, 15, 0);
assert.deepStrictEqual(alloc, { HT: { cap: 24, emp: 9 }, HB: { cap: 0, emp: 0 } });

// سطر السعة بعد الخصم في بطاقتي الشاحنة والباص
const { heavyCapacityNote } = require('../js/app');
assert.strictEqual(
    heavyCapacityNote('HT', { cap: 43, grossCap: 48, deducted: 5 }, true),
    'السعة 43 (48 − 5 باص مشترك)');
assert.strictEqual(
    heavyCapacityNote('HT', { cap: 43, grossCap: 48, deducted: 5 }, false),
    'Capacity 43 (48 − 5 shared bus)');
assert.strictEqual(
    heavyCapacityNote('HB', { cap: 5, grossCap: 0, sharedBus: 5, fullCap: 0 }, true),
    'السعة 5 (باص مدرب مشترك، خُصمت من سعة الشاحنة)');
// مدربان مختلفان: سعة كاملة 24 لكل مدرب دون خصم
assert.strictEqual(
    heavyCapacityNote('HT', { cap: 24, grossCap: 24, deducted: 0 }, true),
    'السعة 24 (كاملة، 24 لكل مدرب)');
assert.strictEqual(
    heavyCapacityNote('HB', { cap: 24, grossCap: 24, sharedBus: 0, fullCap: 24 }, true),
    'السعة 24 (كاملة، 24 لكل مدرب)');
// باص مشترك وباص مستقل معاً
assert.strictEqual(
    heavyCapacityNote('HB', { cap: 29, grossCap: 24, sharedBus: 5, fullCap: 24 }, true),
    'السعة 29 (24 كاملة + 5 باص مشترك خُصمت من الشاحنة)');

console.log('hbfm dual-category tests passed');
