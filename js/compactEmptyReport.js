/**
 * Compact empty-slots print report.
 * Input rows come from SDIThreeWayComparison.compare().overlapRows so only
 * ALL_EMPTY_FREE cells are finally free; review errors are listed apart and
 * manual/stopped (FREE_ONLY) cells never appear as free.
 */
const SDICompactEmptyReport = {
    esc(value) {
        return String(value ?? '').replace(/[&<>"']/g, c => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[c]));
    },

    // Consecutive slot numbers collapse into one time range chip.
    groupRanges(slots) {
        const sorted = [...slots].sort((a, b) => a.slot - b.slot);
        const ranges = [];
        sorted.forEach(s => {
            const last = ranges[ranges.length - 1];
            if (last && s.slot === last.endSlot + 1) {
                last.endSlot = s.slot;
                last.endTime = s.time || '';
                last.count += 1;
            } else {
                ranges.push({
                    startSlot: s.slot, endSlot: s.slot,
                    startTime: s.time || '', endTime: s.time || '', count: 1
                });
            }
        });
        return ranges;
    },

    rangeLabel(range) {
        const start = range.startTime || ('#' + range.startSlot);
        if (range.count === 1) return start;
        const end = range.endTime || ('#' + range.endSlot);
        return `${start}–${end} (${range.count})`;
    },

    buildModel(rows, instructorsMeta) {
        const meta = new Map((instructorsMeta || []).map(i => [String(i.id), i]));
        const byDate = new Map();
        const errors = [];
        let totalFree = 0;
        (rows || []).forEach(r => {
            if (!byDate.has(r.date)) byDate.set(r.date, { date: r.date, day: r.day || '', byInstructor: new Map(), freeCount: 0 });
            const day = byDate.get(r.date);
            if (r.day && !day.day) day.day = r.day;
            if (r.classification === 'ALL_EMPTY_FREE') {
                totalFree += 1;
                day.freeCount += 1;
                if (!day.byInstructor.has(r.instructorId)) {
                    const m = meta.get(String(r.instructorId)) || {};
                    day.byInstructor.set(r.instructorId, {
                        id: String(r.instructorId),
                        name: r.instructorName || m.name || '',
                        shiftCode: m.shiftCode || '',
                        vehicleType: m.category || (String(m.vehicleType || '').match(/\(([A-Z]+)\)/) || [])[1] || '',
                        slots: []
                    });
                }
                day.byInstructor.get(r.instructorId).slots.push({ slot: r.slot, time: r.time || '' });
            } else if (r.isError) {
                errors.push(r);
            }
        });
        const dates = [...byDate.values()]
            .sort((a, b) => this.dateKey(a.date) - this.dateKey(b.date))
            .map(day => ({
                date: day.date, day: day.day, freeCount: day.freeCount,
                instructors: [...day.byInstructor.values()]
                    .map(i => ({ ...i, count: i.slots.length, ranges: this.groupRanges(i.slots) }))
                    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
            }));
        const allInstructorIds = new Set((rows || []).map(r => String(r.instructorId)));
        const withFree = new Set();
        dates.forEach(d => d.instructors.forEach(i => withFree.add(i.id)));
        return {
            dates, errors, totalFree,
            instructorsTotal: allInstructorIds.size,
            instructorsWithFree: withFree.size,
            instructorsWithoutFree: allInstructorIds.size - withFree.size
        };
    },

    dateKey(dateStr) {
        const m = String(dateStr || '').match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/);
        return m ? (+m[3]) * 10000 + (+m[2]) * 100 + (+m[1]) : 0;
    },

    renderHtml(model, opts = {}) {
        const isAr = opts.lang !== 'en';
        const t = (ar, en) => (isAr ? ar : en);
        const issued = opts.issuedAt || '';
        let html = `<div class="compact-report" dir="${isAr ? 'rtl' : 'ltr'}">
            <div class="compact-head">
                <img src="assets/sdi-logo.png" alt="SDI" class="compact-logo">
                <div class="compact-head-text">
                    <h1>${t('الحصص الفارغة النهائية — تقرير مضغوط', 'Finally Free Slots — Compact Report')}</h1>
                    <p>${t('معهد الشارقة للسياقة | بعد مطابقة Availability وDay Plan وFree Slots؛ المشغولة يدويًا وأخطاء المراجعة ليست ضمن الفارغة',
                           'Sharjah Driving Institute | After Availability + Day Plan + Free Slots matching; manual/stopped and review errors are not counted as free')}</p>
                </div>
                <div class="compact-head-meta">
                    <div><strong>${model.totalFree}</strong> ${t('حصة فارغة نهائية', 'finally free slots')}</div>
                    <div>${model.dates.length} ${t('يوم', 'days')} · ${model.instructorsWithFree}/${model.instructorsTotal} ${t('مدرب لديه فارغة', 'instructors with free slots')}</div>
                    ${issued ? `<div>${t('أُصدر', 'Issued')}: ${this.esc(issued)}</div>` : ''}
                </div>
            </div>`;

        if (!model.dates.length || model.totalFree === 0) {
            html += `<p class="compact-none">${t('لا توجد حصص فارغة نهائية في البيانات الحالية.', 'No finally free slots in the current data.')}</p>`;
        }

        model.dates.forEach(day => {
            if (!day.instructors.length) {
                html += `<div class="compact-day-empty"><strong>${this.esc(day.date)}${day.day ? ' — ' + this.esc(day.day) : ''}</strong>: ${t('لا حصص فارغة نهائية', 'no finally free slots')}</div>`;
                return;
            }
            html += `<table class="compact-table">
                <caption><span class="compact-date">${this.esc(day.date)}${day.day ? ' — ' + this.esc(day.day) : ''}</span>
                <span class="compact-day-total">${day.freeCount} ${t('حصة فارغة', 'free')} · ${day.instructors.length} ${t('مدرب', 'instructors')}</span></caption>
                <thead><tr>
                    <th class="c-inst">${t('المدرب', 'Instructor')}</th>
                    <th class="c-count">${t('العدد', 'Count')}</th>
                    <th>${t('أوقات الحصص الفارغة النهائية (المتتالية مجمعة كنطاق)', 'Finally free slot times (consecutive grouped as ranges)')}</th>
                </tr></thead><tbody>`;
            day.instructors.forEach(inst => {
                const chips = inst.ranges.map(r => `<span class="compact-chip">${this.esc(this.rangeLabel(r))}</span>`).join(' ');
                const metaBits = inst.shiftCode || inst.vehicleType || '';
                html += `<tr>
                    <td class="c-inst"><strong>${this.esc(inst.name)}</strong> <span class="compact-id">(${this.esc(inst.id)})</span>${metaBits ? `<span class="compact-meta">${this.esc(metaBits)}</span>` : ''}</td>
                    <td class="c-count"><span class="compact-count">${inst.count}</span></td>
                    <td class="c-times">${chips}</td>
                </tr>`;
            });
            html += `</tbody></table>`;
        });

        if (model.instructorsWithoutFree > 0) {
            html += `<p class="compact-summary">${t(
                `مدربون بلا أي حصة فارغة نهائية في هذه الفترة: ${model.instructorsWithoutFree} (حُذفوا من الجداول توفيرًا للورق).`,
                `Instructors with no finally free slot in this period: ${model.instructorsWithoutFree} (omitted from tables to save paper).`)}</p>`;
        }

        if (model.errors.length) {
            // تجميع الأخطاء بالمدرب والتاريخ والسبب حتى لا تستهلك صفحات
            const groups = new Map();
            model.errors.forEach(r => {
                const key = `${r.date}|${r.instructorId}|${r.classification}`;
                if (!groups.has(key)) groups.set(key, { ...r, slots: [] });
                groups.get(key).slots.push({ slot: r.slot, time: r.time || '' });
            });
            html += `<div class="compact-errors"><h2>⚠️ ${t('أخطاء تحتاج مراجعة — ليست حصصًا فارغة', 'Review errors — not free slots')} (${model.errors.length})</h2>
            <table class="compact-table compact-errors-table"><thead><tr>
                <th>${t('التاريخ', 'Date')}</th><th>${t('المدرب', 'Instructor')}</th><th>${t('الأوقات', 'Times')}</th><th>${t('السبب', 'Reason')}</th>
            </tr></thead><tbody>`;
            [...groups.values()]
                .sort((a, b) => this.dateKey(a.date) - this.dateKey(b.date) || a.instructorName.localeCompare(b.instructorName))
                .forEach(g => {
                    const chips = this.groupRanges(g.slots).map(r => `<span class="compact-chip compact-chip-error">${this.esc(this.rangeLabel(r))}</span>`).join(' ');
                    html += `<tr><td>${this.esc(g.date)}</td>
                        <td>${this.esc(g.instructorName)} (${this.esc(g.instructorId)})</td>
                        <td>${chips}</td>
                        <td>${this.esc(isAr ? g.classificationAr : g.classificationEn)}</td></tr>`;
                });
            html += `</tbody></table></div>`;
        }

        html += `<div class="compact-foot"><span>${t('تقرير الحصص الفارغة النهائية — معهد الشارقة للسياقة', 'Finally free slots report — Sharjah Driving Institute')}</span></div></div>`;
        return html;
    }
};

if (typeof module !== 'undefined' && module.exports) module.exports = SDICompactEmptyReport;
