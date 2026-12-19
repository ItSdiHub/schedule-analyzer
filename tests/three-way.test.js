const assert = require('assert');
const { SDIThreeWayComparison } = require('../js/threeWayComparison');

const instructors = [{
    id: '100001', name: 'Test Instructor',
    fullSchedule: [
        { slot: 1, sat: 'occupied', origSat: 'occupied', satDetails: { studentId: '11111111', startDate: '01-12-2026' } },
        { slot: 2, sat: 'occupied', origSat: 'occupied', satDetails: { studentId: '22222222', startDate: '21-12-2026' } },
        { slot: 3, sat: 'occupied', origSat: 'occupied', satDetails: { studentId: '33333333', startDate: '01-12-2026' } },
        { slot: 4, sat: 'empty', origSat: 'empty', satDetails: {} }
    ]
}];
const dayPlan = {
    date: '19/12/2026', dates: ['19/12/2026'],
    instructors: [{
        instructorId: '100001', instructorName: 'Test Instructor', date: '19/12/2026',
        sessions: [{ slot: 1, studentId: '11111111' }]
    }]
};
const freeSlots = {
    instructors: [{
        instructorId: '100001', instructorName: 'Test Instructor',
        slots: [1, 2, 3, 4], times: { 1: '06:20', 2: '07:00', 3: '07:40', 4: '08:20' },
        dates: ['19/12/2026'], days: { '19/12/2026': 'SAT' }
    }],
    records: [
        { instructorId: '100001', date: '19/12/2026', slot: 1, studentId: '11111111' },
        { instructorId: '100001', date: '19/12/2026', slot: 2, studentId: '99999999' },
        { instructorId: '100001', date: '19/12/2026', slot: 4, studentId: '44444444' }
    ]
};

const result = SDIThreeWayComparison.compare(instructors, dayPlan, freeSlots);
assert.strictEqual(result.rows[0].classification, 'CONFIRMED_ALL_THREE');
assert.strictEqual(result.rows[1].classification, 'FREE_ONLY_MANUAL_OR_STOPPED'); // future Start DT
assert.strictEqual(result.rows[1].futureAvailability, '22222222');
assert.strictEqual(result.rows[2].classification, 'AV_OCCUPIED_FREE_EMPTY_ERROR');
assert.strictEqual(result.rows[3].classification, 'FREE_ONLY_MANUAL_OR_STOPPED');
console.log('three-way comparison tests passed');
