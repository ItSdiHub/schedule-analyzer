/**
 * Remaining-balance free-slot prediction (قاعدة محمود 2026-12-26).
 *
 * The numeric column in Day Plan is the student's remaining session
 * balance, counting down per session. Balance N on a session means N
 * further sessions follow, ending at 0; the 0 session itself is the
 * student's LAST registered session and is OCCUPIED that day. The same
 * trainer/time slot frees on the next training day of the student's
 * group (Sat-Mon-Wed or Sun-Tue-Thu; Friday off). A blank balance means
 * a large balance: it is never recorded, predicted, or displayed.
 * "-1 Must Pay" (Mahmoud's ruling 2026-12-26) is treated exactly like
 * balance 0: that session is occupied as the last registered session and
 * the slot frees on the next training day; it is displayed as
 * "-1 Must Pay", not as a plain 0.
 *
 * A student normally keeps the same trainer and fixed recurring time,
 * inferred from repetition across Day Plan / Free Slots. Manual "fix"
 * sessions at other times consume the shared balance (bringing the
 * recurring slot's freeing earlier) but their one-off slot is not itself
 * predicted to free. Two sessions a day share one balance, decremented
 * chronologically; each recurring slot's freeing is predicted separately.
 * Y (yard) / R (road) do not affect the calculation. Days that appear
 * covered-but-empty in uploaded reports (official holidays) are skipped,
 * as is Friday. Newer report data overrides a prediction: a known later
 * booking of the same student in the slot, or of another student at the
 * predicted free date, suppresses that prediction.
 *
 * Display window: slots freeing within 7 days of the latest Day Plan date.
 * Predicted is NOT confirmed free. Display is grouped by trainer
 * (Mahmoud 2026-12-26): each trainer's slots together, sorted by time,
 * the same slot never repeated, and the approved training days of the
 * group shown instead of repeating per-day details.
 */
const SDIBalancePrediction = {
    // JS getDay(): Sun=0 .. Sat=6. Training groups per Mahmoud's rule.
    GROUPS: [[6, 1, 3], [0, 2, 4]], // Sat-Mon-Wed, Sun-Tue-Thu
    WINDOW_DAYS: 7,

    parseDate(str) {
        const m = String(str || '').trim().match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
        if (!m) return null;
        const d = new Date(Date.UTC(+m[3], +m[2] - 1, +m[1]));
        return Number.isNaN(d.getTime()) ? null : d;
    },

    fmtDate(date) {
        const p = n => String(n).padStart(2, '0');
        return `${p(date.getUTCDate())}/${p(date.getUTCMonth() + 1)}/${date.getUTCFullYear()}`;
    },

    addDays(date, n) {
        const d = new Date(date.getTime());
        d.setUTCDate(d.getUTCDate() + n);
        return d;
    },

    timeMinutes(time) {
        const m = String(time || '').match(/^(\d{1,2}):(\d{2})$/);
        return m ? (+m[1]) * 60 + (+m[2]) : 0;
    },

    // Chronological key: date + time-of-day, as a single comparable number.
    stamp(date, time) {
        return date.getTime() / 60000 + this.timeMinutes(time);
    },

    groupFor(date) {
        const day = date.getUTCDay();
        return this.GROUPS.find(g => g.includes(day)) || null;
    },

    cleanName(name) {
        return String(name || '').replace(/\(حصة مزدوجة تابعة\)\s*/g, '').trim();
    },

    /**
     * Days covered by uploaded reports but with no session at all recorded
     * (official holidays appear empty). A Free Slots date covered for at
     * least one instructor with zero occupied records across every
     * instructor that date is treated as a holiday and skipped.
     */
    emptyCoveredDates(dayPlanData, freeSlotsData) {
        const empty = new Set();
        const covered = new Set();
        ((freeSlotsData && freeSlotsData.instructors) || []).forEach(inst =>
            (inst.dates || []).forEach(d => covered.add(d)));
        if (covered.size) {
            const occupiedDates = new Set(((freeSlotsData && freeSlotsData.records) || [])
                .map(r => r.date).filter(Boolean));
            covered.forEach(d => { if (!occupiedDates.has(d)) empty.add(d); });
        }
        return empty;
    },

    // Every known session of every student, from Day Plan + Free Slots,
    // de-duplicated across the two reports (same instructor+date+slot).
    collectSessions(dayPlanData, freeSlotsData) {
        const byStudent = new Map();
        const seen = new Set();
        const add = (s) => {
            if (!s.studentId || !s.dateObj) return;
            const key = `${s.studentId}|${s.instructorId}|${s.date}|${s.slot}`;
            if (seen.has(key)) return;
            seen.add(key);
            if (!byStudent.has(s.studentId)) byStudent.set(s.studentId, []);
            byStudent.get(s.studentId).push(s);
        };
        ((dayPlanData && dayPlanData.instructors) || []).forEach(plan => {
            const date = plan.date || (dayPlanData && dayPlanData.date) || '';
            const dateObj = this.parseDate(date);
            (plan.sessions || []).forEach(s => {
                const base = {
                    instructorId: String(plan.instructorId ?? ''),
                    instructorName: plan.instructorName || plan.shortName || '',
                    date, dateObj, slot: s.slot, time: s.time || '',
                    course: s.course || '', location: s.location || '',
                    source: 'DAY_PLAN'
                };
                add({
                    ...base,
                    studentId: String(s.studentId || '').trim(),
                    studentName: this.cleanName(s.studentName),
                    // Blank balance is not recorded anywhere: only a numeric
                    // remainingBalance parsed from the report is carried.
                    remainingBalance: (typeof s.remainingBalance === 'number' &&
                        Number.isFinite(s.remainingBalance)) ? s.remainingBalance : undefined,
                    balanceMustPay: s.balanceMustPay === true
                });
                if (s.student2Id) {
                    add({
                        ...base,
                        studentId: String(s.student2Id).trim(),
                        studentName: this.cleanName(s.student2Name),
                        remainingBalance: undefined,
                        balanceMustPay: false
                    });
                }
            });
        });
        ((freeSlotsData && freeSlotsData.records) || []).forEach(r => {
            add({
                instructorId: String(r.instructorId ?? ''),
                instructorName: r.instructorName || '',
                date: r.date || '', dateObj: this.parseDate(r.date),
                slot: r.slot, time: r.time || '', course: '', location: '',
                source: 'FREE_SLOTS',
                studentId: String(r.studentId || '').trim(),
                studentName: this.cleanName(r.studentName),
                remainingBalance: undefined,
                balanceMustPay: false
            });
        });
        byStudent.forEach(list => list.sort((a, b) =>
            this.stamp(a.dateObj, a.time) - this.stamp(b.dateObj, b.time) || a.slot - b.slot));
        return byStudent;
    },

    latestDayPlanDate(dayPlanData) {
        let latest = null;
        ((dayPlanData && dayPlanData.instructors) || []).forEach(plan => {
            const d = this.parseDate(plan.date || (dayPlanData && dayPlanData.date));
            if (d && (!latest || d > latest)) latest = d;
        });
        if (!latest && dayPlanData && dayPlanData.date) latest = this.parseDate(dayPlanData.date);
        return latest;
    },

    /**
     * Predict freeing slots. Returns { baseDate, windowEnd, predictions }
     * where each prediction is one recurring slot:
     * { instructorId, instructorName, slot, time, studentId, studentName,
     *   balance, balanceDate, lastSessionDate, freeDate, freeDay }
     * Only predictions freeing within WINDOW_DAYS of the latest Day Plan
     * date are returned (opts.windowDays / opts.includeOutsideWindow to
     * inspect beyond the window, e.g. in tests).
     */
    predict(dayPlanData, freeSlotsData, opts = {}) {
        const windowDays = typeof opts.windowDays === 'number' ? opts.windowDays : this.WINDOW_DAYS;
        const baseDate = this.latestDayPlanDate(dayPlanData);
        if (!baseDate) return { baseDate: '', windowEnd: '', predictions: [] };
        const windowEnd = this.addDays(baseDate, windowDays);
        const holidays = new Set([
            ...this.emptyCoveredDates(dayPlanData, freeSlotsData),
            ...(opts.holidayDates || [])
        ]);
        const byStudent = this.collectSessions(dayPlanData, freeSlotsData);

        // Known occupancy of every instructor+date+slot (any student), so a
        // prediction never claims a slot newer data shows booked.
        const occupancy = new Map();
        byStudent.forEach((list, studentId) => list.forEach(s => {
            occupancy.set(`${s.instructorId}|${s.date}|${s.slot}`, studentId);
        }));

        const predictions = [];
        byStudent.forEach((sessions, studentId) => {
            const withBalance = sessions.filter(s => typeof s.remainingBalance === 'number');
            if (!withBalance.length) return; // blank balance: nothing recorded/shown
            // Latest balance observation wins (newer report overrides older).
            const obs = withBalance[withBalance.length - 1];
            const group = this.groupFor(obs.dateObj);
            if (!group) return; // balance seen on a non-training day: cannot project
            const obsStamp = this.stamp(obs.dateObj, obs.time);

            // Recurring slots: the observation slot itself, plus any
            // instructor+slot the student is known to occupy on/after the
            // observation in the same day-group (e.g. a second daily slot,
            // or the slot after a trainer change). Older patterns with no
            // occurrence on/after the observation are history, not recurring.
            const recurring = new Map();
            const addRecurring = (s) => {
                const key = `${s.instructorId}|${s.slot}`;
                const prev = recurring.get(key);
                if (!prev || this.stamp(s.dateObj, s.time) >= this.stamp(prev.dateObj, prev.time)) {
                    recurring.set(key, s);
                }
            };
            addRecurring(obs);
            sessions.forEach(s => {
                if (this.stamp(s.dateObj, s.time) < obsStamp) return;
                if (!group.includes(s.dateObj.getUTCDay())) return;
                // A recurring slot repeats: require the same
                // instructor+slot on at least two distinct known dates.
                // A one-off extra session (manual fix) never qualifies,
                // even on the observation date.
                const sameSlotDates = new Set(sessions
                    .filter(x => x.instructorId === s.instructorId && x.slot === s.slot)
                    .map(x => x.date));
                if (sameSlotDates.size >= 2) addRecurring(s);
            });
            const recurringKeys = new Set(recurring.keys());

            // Every known future session consumes balance in chronological
            // order — including a second session later the same day and
            // manual "fix" sessions at other times. Known recurring
            // bookings coincide with generated occurrences (de-duplicated
            // below, never double-counted).
            const knownFuture = sessions.filter(s =>
                this.stamp(s.dateObj, s.time) > obsStamp);
            const knownKeys = new Set(knownFuture.map(s =>
                `${s.instructorId}|${s.slot}|${s.date}`));

            // Generate recurring occurrences after the observation, skipping
            // Fridays (not in any group) and empty/holiday days.
            const occurrences = [];
            // "-1 Must Pay" is exactly balance 0 for the countdown.
            const effectiveBalance = Math.max(0, obs.remainingBalance);
            const horizonDays = Math.max(370, (effectiveBalance + 2) * 7);
            for (let i = 1; i <= horizonDays; i++) {
                const date = this.addDays(obs.dateObj, i);
                if (!group.includes(date.getUTCDay())) continue;
                if (holidays.has(this.fmtDate(date))) continue;
                recurring.forEach((proto, key) => {
                    occurrences.push({
                        key, instructorId: proto.instructorId,
                        instructorName: proto.instructorName,
                        slot: proto.slot, time: proto.time,
                        date: this.fmtDate(date), dateObj: date, fix: false
                    });
                });
            }
            occurrences.sort((a, b) =>
                this.stamp(a.dateObj, a.time) - this.stamp(b.dateObj, b.time) || a.slot - b.slot);

            // Chronological consumption: fix sessions interleaved with
            // recurring occurrences, one balance decrement per session.
            // Known recurring bookings are the same occurrences (no double
            // count); the first `balance` future sessions are the remaining
            // ones, the last of them reaching 0.
            const timeline = [
                ...occurrences.filter(o =>
                    !knownKeys.has(`${o.instructorId}|${o.slot}|${o.date}`)),
                ...knownFuture.map(s => ({
                    ...s,
                    key: recurringKeys.has(`${s.instructorId}|${s.slot}`) &&
                        group.includes(s.dateObj.getUTCDay())
                        ? `${s.instructorId}|${s.slot}` : null,
                    fix: !(recurringKeys.has(`${s.instructorId}|${s.slot}`) &&
                        group.includes(s.dateObj.getUTCDay()))
                }))
            ].sort((a, b) =>
                this.stamp(a.dateObj, a.time) - this.stamp(b.dateObj, b.time) || a.slot - b.slot);

            let lastConsumed = { dateObj: obs.dateObj, time: obs.time, date: obs.date };
            let remaining = effectiveBalance;
            for (const item of timeline) {
                if (remaining <= 0) break;
                remaining -= 1;
                lastConsumed = item;
            }
            if (remaining > 0) return; // balance never exhausts in horizon: no prediction
            const lastStamp = this.stamp(lastConsumed.dateObj, lastConsumed.time);

            recurring.forEach((proto, key) => {
                // First occurrence of this slot strictly after the last
                // consumed session is its first free date. The 0 session
                // itself stays occupied; freeing is the next occurrence.
                const free = occurrences.find(o => o.key === key &&
                    this.stamp(o.dateObj, o.time) > lastStamp);
                if (!free) return;
                if (!opts.includeOutsideWindow && free.dateObj > windowEnd) return;
                if (free.dateObj <= baseDate) return;
                // Newer data overrides: same student still booked in this
                // slot on/after the predicted free date, or another student
                // booked there that date — the slot is not freeing.
                const stillBooked = sessions.some(s =>
                    s.instructorId === proto.instructorId && s.slot === proto.slot &&
                    this.stamp(s.dateObj, s.time) >= this.stamp(free.dateObj, free.time));
                if (stillBooked) return;
                const occupant = occupancy.get(`${proto.instructorId}|${free.date}|${proto.slot}`);
                if (occupant && occupant !== studentId) return;
                predictions.push({
                    instructorId: proto.instructorId,
                    instructorName: proto.instructorName,
                    slot: proto.slot,
                    time: proto.time,
                    studentId,
                    studentName: obs.studentName || proto.studentName || '',
                    balance: obs.remainingBalance,
                    balanceMustPay: obs.balanceMustPay === true,
                    balanceDate: obs.date,
                    lastSessionDate: lastConsumed.date,
                    trainingGroup: [...group],
                    freeDate: free.date,
                    freeDateObj: free.dateObj
                });
            });
        });

        const deduped = this.dedupePredictions(predictions);
        deduped.sort((a, b) => this.compareByTrainer(a, b));
        deduped.forEach(p => { delete p.freeDateObj; });
        return {
            baseDate: this.fmtDate(baseDate),
            windowEnd: this.fmtDate(windowEnd),
            predictions: deduped
        };
    },

    // Same trainer + slot + student is one freeing slot, never repeated:
    // keep the earliest predicted free date (latest balance observation
    // on a tie).
    dedupePredictions(rows) {
        const byKey = new Map();
        (rows || []).forEach(p => {
            const key = `${p.instructorId}|${p.slot}|${p.studentId}`;
            const prev = byKey.get(key);
            if (!prev) { byKey.set(key, p); return; }
            const freeA = p.freeDateObj || this.parseDate(p.freeDate);
            const freeB = prev.freeDateObj || this.parseDate(prev.freeDate);
            const balA = this.parseDate(p.balanceDate);
            const balB = this.parseDate(prev.balanceDate);
            if ((freeA && freeB && freeA < freeB) ||
                (freeA && freeB && freeA.getTime() === freeB.getTime() &&
                 balA && balB && balA > balB)) {
                byKey.set(key, p);
            }
        });
        return [...byKey.values()];
    },

    // Grouped by trainer (name, then ID), slots by time within a trainer.
    compareByTrainer(a, b) {
        return String(a.instructorName || '').localeCompare(String(b.instructorName || '')) ||
            String(a.instructorId || '').localeCompare(String(b.instructorId || ''), undefined, { numeric: true }) ||
            this.timeMinutes(a.time) - this.timeMinutes(b.time) ||
            a.slot - b.slot ||
            ((a.freeDateObj || this.parseDate(a.freeDate) || 0) -
             (b.freeDateObj || this.parseDate(b.freeDate) || 0));
    },

    // Approved training days of the slot's group, e.g.
    // «الأحد - الثلاثاء - الخميس» / «السبت - الاثنين - الأربعاء».
    trainingDaysLabel(p, isAr) {
        let group = Array.isArray(p.trainingGroup) ? p.trainingGroup : null;
        if (!group) {
            const d = this.parseDate(p.freeDate) || this.parseDate(p.balanceDate);
            group = d ? this.groupFor(d) : null;
        }
        if (!group) return '';
        const ar = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
        const en = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
        return group.map(day => (isAr ? ar : en)[day]).join(' - ');
    },

    esc(value) {
        return String(value ?? '').replace(/[&<>"']/g, c => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[c]));
    },

    dayName(dateStr, isAr) {
        const d = this.parseDate(dateStr);
        if (!d) return '';
        const ar = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
        const en = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
        return (isAr ? ar : en)[d.getUTCDay()];
    },

    renderHtml(result, opts = {}) {
        const isAr = opts.lang !== 'en';
        const t = (ar, en) => (isAr ? ar : en);
        const rows = this.dedupePredictions((result && result.predictions) || [])
            .sort((a, b) => this.compareByTrainer(a, b));
        let html = `<div class="predicted-free" dir="${isAr ? 'rtl' : 'ltr'}">
            <div class="predicted-free-head">
                <h2>🔮 ${t('حصص ستتحرر خلال 7 أيام', 'Slots Freeing Within 7 Days')}</h2>
            </div>`;
        if (!rows.length) {
            html += `<p class="predicted-free-none">${t(
                'لا مواعيد متوقع تحررها خلال 7 أيام من البيانات الحالية. إن كانت خطة اليوم مرفوعة من قبل إضافة قراءة الرصيد، أعد رفع Day Plan حتى يلتقط البرنامج عمود الرصيد.',
                'No slots are predicted to free within 7 days from the current data. If Day Plan was uploaded before balance reading existed, re-upload it so the balance column is captured.')}</p>`;
        } else {
            html += `<div class="predicted-free-table-wrap"><table class="predicted-free-table">
                <thead><tr>
                    <th>${t('الوقت', 'Time')}</th>
                    <th>${t('أيام التدريب', 'Training days')}</th>
                    <th>${t('يوم التحرر المتوقع', 'Predicted free date')}</th>
                    <th>${t('الطالب', 'Student')}</th>
                    <th>${t('الرصيد', 'Balance')}</th>
                    <th>${t('آخر حصة مسجلة', 'Last registered session')}</th>
                </tr></thead><tbody>`;
            // One heading per trainer with his slot count; his slots follow
            // sorted by time, each slot shown once.
            const counts = new Map();
            rows.forEach(p => counts.set(String(p.instructorId),
                (counts.get(String(p.instructorId)) || 0) + 1));
            let lastTrainer = null;
            rows.forEach(p => {
                if (String(p.instructorId) !== lastTrainer) {
                    lastTrainer = String(p.instructorId);
                    const count = counts.get(lastTrainer);
                    html += `<tr class="predicted-free-trainer"><td colspan="6">👨‍🏫 ${this.esc(p.instructorName)} <span class="predicted-free-id">(${this.esc(p.instructorId)})</span> — ${count} ${t(count === 1 ? 'حصة' : 'حصص', count === 1 ? 'slot' : 'slots')}</td></tr>`;
                }
                html += `<tr>
                    <td>${this.esc(p.time || ('#' + p.slot))}</td>
                    <td>${this.esc(this.trainingDaysLabel(p, isAr))}</td>
                    <td><strong>${this.esc(this.dayName(p.freeDate, isAr))} ${this.esc(p.freeDate)}</strong></td>
                    <td>${this.esc(p.studentName)} <span class="predicted-free-id">(#${this.esc(p.studentId)})</span></td>
                    <td>${p.balanceMustPay ? '<span dir="ltr">-1 Must Pay</span>' : this.esc(p.balance)} <span class="predicted-free-id">(${this.esc(p.balanceDate)})</span></td>
                    <td>${this.esc(this.dayName(p.lastSessionDate, isAr))} ${this.esc(p.lastSessionDate)}</td>
                </tr>`;
            });
            html += `</tbody></table></div>`;
        }
        html += `</div>`;
        return html;
    }
};

if (typeof window !== 'undefined') {
    window.SDIBalancePrediction = SDIBalancePrediction;
}
if (typeof module !== 'undefined' && module.exports) {
    module.exports = { SDIBalancePrediction };
}
