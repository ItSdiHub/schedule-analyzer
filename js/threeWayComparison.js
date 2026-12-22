/**
 * Three-way comparison: Availability + Day Plan(s) + Free Slots.
 * Key: instructorId + exact date + slot.
 * A differing Availability student whose Start DT is after the session date
 * is a future booking, not a same-date ID mismatch.
 */
const SDIThreeWayComparison = {
    parseDate(value) {
        if (!value) return null;
        const m = String(value).trim().match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/);
        if (!m) return null;
        return new Date(Date.UTC(+m[3], +m[2] - 1, +m[1]));
    },

    dayGroup(dateStr) {
        const d = this.parseDate(dateStr);
        if (!d) return 'sat';
        return [6, 1, 3].includes(d.getUTCDay()) ? 'sat' : 'sun'; // Sat/Mon/Wed vs Sun/Tue/Thu
    },

    idsFromDetails(details) {
        const ids = new Set();
        if (!details) return ids;
        if (details.studentId) ids.add(String(details.studentId).trim());
        if (details.student2Id) ids.add(String(details.student2Id).trim());
        return ids;
    },

    sameSet(a, b) {
        return a.size === b.size && [...a].every(x => b.has(x));
    },

    classify(a, d, f) {
        const hasD = d !== null;
        if (hasD && a.size && d.size && f.size && this.sameSet(a, d) && this.sameSet(a, f)) return 'CONFIRMED_ALL_THREE';
        if (!hasD && a.size && f.size && this.sameSet(a, f)) return 'AV_FREE_MATCH_NO_DAY_PLAN';
        if (hasD && d.size && f.size && this.sameSet(d, f) && !a.size) return 'DAY_PLAN_FREE_MATCH_AV_MISSING';
        if (hasD && a.size && d.size && this.sameSet(a, d) && !f.size) return 'AV_DAY_PLAN_OCCUPIED_FREE_EMPTY_ERROR';
        if (f.size && !a.size && (!hasD || !d.size)) return 'FREE_ONLY_MANUAL_OR_STOPPED';
        if (!a.size && !f.size && (!hasD || !d.size)) return 'ALL_EMPTY_FREE';
        if (a.size && !f.size && (!hasD || !d.size)) return 'AV_OCCUPIED_FREE_EMPTY_ERROR';
        if (hasD && d.size && !a.size && !f.size) return 'DAY_PLAN_OCCUPIED_FREE_EMPTY_ERROR';
        return 'ID_MISMATCH_ERROR';
    },

    labels: {
        CONFIRMED_ALL_THREE: ['مؤكدة في التقارير الثلاثة', 'Confirmed in all three'],
        AV_FREE_MATCH_NO_DAY_PLAN: ['متطابقة Availability + Free Slots (لا يوجد Day Plan لهذا التاريخ)', 'Availability + Free Slots match (no Day Plan)'],
        DAY_PLAN_FREE_MATCH_AV_MISSING: ['متطابقة Day Plan + Free Slots وغير موجودة في Availability', 'Day Plan + Free Slots match, missing in Availability'],
        FREE_ONLY_MANUAL_OR_STOPPED: ['Free Slots فقط — مشغولة يدويًا/طالب متوقف ضمن رصيده', 'Free Slots only — manual/stopped, occupied'],
        ALL_EMPTY_FREE: ['خالية نهائيًا', 'Finally free'],
        ID_MISMATCH_ERROR: ['اختلاف رقم الطالب في نفس التاريخ — خطأ يحتاج مراجعة', 'Same-date student ID mismatch — review'],
        AV_OCCUPIED_FREE_EMPTY_ERROR: ['مشغولة في Availability وخالية في Free Slots — خطأ يحتاج مراجعة', 'Occupied in Availability, free in Free Slots — review'],
        DAY_PLAN_OCCUPIED_FREE_EMPTY_ERROR: ['مشغولة في Day Plan وخالية في Free Slots — خطأ يحتاج مراجعة', 'Occupied in Day Plan, free in Free Slots — review'],
        AV_DAY_PLAN_OCCUPIED_FREE_EMPTY_ERROR: ['مشغولة في Availability/Day Plan وخالية في Free Slots — خطأ يحتاج مراجعة', 'Occupied in Availability/Day Plan, free in Free Slots — review']
    },

    // مخالفات 3+ حصص في اليوم (قاعدة 2026-12-22): تحذير فقط، الحصص تبقى.
    // التنفيذ الأساسي في SDIDayPlanParser.findDailyLimitViolations.
    findDailyLimitViolations(dayPlanData, freeSlotsData) {
        if (typeof SDIDayPlanParser !== 'undefined' && SDIDayPlanParser.findDailyLimitViolations) {
            return SDIDayPlanParser.findDailyLimitViolations(dayPlanData, freeSlotsData);
        }
        return [];
    },

    compare(availabilityInstructors, dayPlanData, freeSlotsData) {
        if (!freeSlotsData || !Array.isArray(freeSlotsData.instructors) || !freeSlotsData.instructors.length) {
            return {
                hasData: false, rows: [], stats: {}, message: 'يرجى رفع تقرير Free Slots.',
                dailyLimitViolations: this.findDailyLimitViolations(dayPlanData, freeSlotsData)
            };
        }
        const availById = new Map((availabilityInstructors || []).map(i => [String(i.id), i]));
        const freeMap = new Map();
        (freeSlotsData.records || []).forEach(r => {
            const key = `${r.instructorId}|${r.date}|${r.slot}`;
            if (!freeMap.has(key)) freeMap.set(key, new Set());
            freeMap.get(key).add(String(r.studentId));
        });

        const dayPlanByKey = new Map();
        (dayPlanData?.instructors || []).forEach(plan => {
            const date = plan.date || dayPlanData.date;
            if (!date) return;
            const key = `${plan.instructorId}|${date}`;
            if (!dayPlanByKey.has(key)) dayPlanByKey.set(key, new Map());
            const slotMap = dayPlanByKey.get(key);
            (plan.sessions || []).forEach(s => {
                if (!slotMap.has(s.slot)) slotMap.set(s.slot, new Set());
                if (s.studentId) slotMap.get(s.slot).add(String(s.studentId).trim());
                if (s.student2Id) slotMap.get(s.slot).add(String(s.student2Id).trim());
            });
        });

        const rows = [];
        freeSlotsData.instructors.forEach(freeInst => {
            const availInst = availById.get(String(freeInst.instructorId));
            (freeInst.dates || []).forEach(date => {
                const group = this.dayGroup(date);
                const sessionDate = this.parseDate(date);
                (freeInst.slots || []).forEach(slot => {
                    let availIds = new Set();
                    let availDetails = {};
                    let availEntries = [];
                    // Prefer the parsed Availability student list: fullSchedule
                    // details can be enriched/mutated by the UI (e.g. Day Plan
                    // names), which must not change the Availability source.
                    if (availInst && Array.isArray(availInst.students) && availInst.students.length) {
                        availInst.students.forEach(st => {
                            const days = String(st.days || '');
                            const inGroup = group === 'sat'
                                ? ['SAT-MON-WED', 'SAT-THU', 'DAILY', 'SAT-FRI', 'FRI-SAT'].includes(days)
                                : ['SUN-TUE-THU', 'SAT-THU', 'DAILY', 'SAT-FRI', 'FRI-SAT'].includes(days);
                            if (!inGroup) return;
                            const isDouble = /D$/i.test(st.course || '');
                            // D عند آخر حصة في الوردية لا تتجاوز لوردية أخرى
                            const doubleNextInShift = isDouble && st.slot + 1 === slot &&
                                (typeof availInst.maxSlot !== 'number' || st.slot + 1 <= availInst.maxSlot);
                            if (st.slot === slot || doubleNextInShift) {
                                const id = String(st.id || st.studentId || '').trim();
                                if (id) availEntries.push({ id, startDate: st.startDate || st.startDt || '', course: st.course || '' });
                                const id2 = String(st.student2Id || '').trim();
                                if (id2) availEntries.push({ id: id2, startDate: st.startDate || st.startDt || '', course: st.student2Course || st.course || '' });
                            }
                        });
                        availIds = new Set(availEntries.map(e => e.id));
                        if (availEntries.length) availDetails = { startDate: availEntries[0].startDate, course: availEntries[0].course };
                    } else if (availInst?.fullSchedule) {
                        const slotObj = availInst.fullSchedule.find(s => s.slot === slot);
                        if (slotObj) {
                            availDetails = slotObj[group === 'sat' ? 'satDetails' : 'sunDetails'] || {};
                            const orig = group === 'sat' ? slotObj.origSat : slotObj.origSun;
                            const occupied = orig !== undefined ? orig === 'occupied' : slotObj[group] === 'occupied';
                            if (occupied && !availDetails.isFixed) availIds = this.idsFromDetails(availDetails);
                            else if (occupied && availDetails.isFixed && orig === 'occupied') availIds = this.idsFromDetails(availDetails);
                            availEntries = [...availIds].map(id => ({ id, startDate: availDetails.startDate || availDetails.startDt || '', course: availDetails.course || '' }));
                        }
                    }

                    const planSlots = dayPlanByKey.get(`${freeInst.instructorId}|${date}`);
                    const dayPlanIds = planSlots ? (planSlots.get(slot) || new Set()) : null;
                    const freeIds = freeMap.get(`${freeInst.instructorId}|${date}|${slot}`) || new Set();

                    let effectiveAvailIds = new Set();
                    let futureAvailabilityIds = new Set();
                    availEntries.forEach(entry => {
                        const startDate = this.parseDate(entry.startDate);
                        const isFuture = startDate && sessionDate && startDate > sessionDate &&
                            !freeIds.has(entry.id) && !(dayPlanIds && dayPlanIds.has(entry.id));
                        if (isFuture) futureAvailabilityIds.add(entry.id);
                        else effectiveAvailIds.add(entry.id);
                    });

                    const classification = this.classify(effectiveAvailIds, dayPlanIds, freeIds);
                    rows.push({
                        instructorId: String(freeInst.instructorId),
                        instructorName: availInst?.name || freeInst.instructorName,
                        inAvailability: !!availInst,
                        date,
                        day: freeInst.days?.[date] || '',
                        slot,
                        time: freeInst.times?.[slot] || '',
                        availability: [...effectiveAvailIds].join(','),
                        availabilityRaw: [...availIds].join(','),
                        futureAvailability: [...futureAvailabilityIds].join(','),
                        availabilityStartDate: availDetails.startDate || availDetails.startDt || '',
                        availabilityCourse: availDetails.course || '',
                        dayPlan: dayPlanIds === null ? 'NO_DAY_PLAN' : [...dayPlanIds].join(','),
                        hasDayPlan: dayPlanIds !== null,
                        freeSlots: [...freeIds].join(','),
                        classification,
                        classificationAr: this.labels[classification][0],
                        classificationEn: this.labels[classification][1],
                        isError: classification.includes('ERROR'),
                        finalOccupied: freeIds.size > 0 || classification.includes('ERROR')
                    });
                });
            });
        });

        const count = list => list.reduce((acc, r) => {
            acc[r.classification] = (acc[r.classification] || 0) + 1;
            return acc;
        }, {});
        const overlapRows = rows.filter(r => r.inAvailability);
        return {
            hasData: true,
            rows,
            overlapRows,
            stats: count(rows),
            overlapStats: count(overlapRows),
            totalCells: rows.length,
            overlapCells: overlapRows.length,
            dates: [...new Set(rows.map(r => r.date))],
            dayPlanDates: [...new Set((dayPlanData?.instructors || []).map(p => p.date || dayPlanData.date).filter(Boolean))],
            errors: rows.filter(r => r.isError).length,
            overlapErrors: overlapRows.filter(r => r.isError).length,
            dailyLimitViolations: this.findDailyLimitViolations(dayPlanData, freeSlotsData)
        };
    }
};

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { SDIThreeWayComparison };
}
