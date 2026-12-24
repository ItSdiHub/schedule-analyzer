/**
 * SDI Instructor Availability - Free Slots PDF parser.
 * Grey/occupied cells contain the student ID; white cells are free and
 * therefore have no student ID in the PDF text layer.
 *
 * Coordinate bounds below are fixed points on the proven report layout
 * (A3 landscape, 1191x842pt; FREE.pdf original extracts 660 cells /
 * 404 occupied). Measured on that file: student-ID centres sit within
 * 1.65pt (x) / 1.02pt (y) of their slot/date anchors, minimum column
 * spacing is 35.16pt and minimum date-row spacing is 14.88pt. The snap
 * tolerances are therefore capped at half the actual column/row spacing
 * (never above the historical 30/15pt), so a shifted ID cannot silently
 * snap into a neighbouring cell; anything outside tolerance is dropped
 * AND reported in result.warnings instead of vanishing silently.
 */
const SDIFreeSlotsParser = {
    async parsePdfFile(file) {
        const lib = (typeof window !== 'undefined' && window.pdfjsLib)
            ? window.pdfjsLib
            : (typeof pdfjsLib !== 'undefined' ? pdfjsLib : null);
        if (!lib) throw new Error('مكتبة قراءة الـ PDF غير محملة.');

        try {
            if (typeof window !== 'undefined' && lib.GlobalWorkerOptions) {
                lib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.mjs';
            }
        } catch (e) { console.warn('PDF worker note:', e); }

        const data = file.arrayBuffer ? await file.arrayBuffer() : file;
        const pdfDoc = await lib.getDocument({ data, cMapUrl: 'vendor/', cMapPacked: true }).promise;
        const instructors = [];
        const records = [];
        const parseWarnings = [];
        const metadata = { fileName: file.name || 'Free Slots.pdf', pages: pdfDoc.numPages };

        for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
            const page = await pdfDoc.getPage(pageNum);
            const viewport = page.getViewport({ scale: 1 });
            const content = await page.getTextContent();
            const words = content.items
                .filter(it => it.str && it.str.trim())
                .map(it => {
                    const tx = (lib.Util && lib.Util.transform)
                        ? lib.Util.transform(viewport.transform, it.transform)
                        : it.transform;
                    const x = tx[4];
                    const y = tx[5];
                    const width = Math.abs(it.width || 0);
                    const height = Math.abs(it.height || 0);
                    return {
                        text: it.str.trim(), x, y,
                        cx: x + width / 2,
                        cy: y - height / 2,
                        width, height
                    };
                });

            const pageText = words.map(w => w.text).join(' ');
            if (!metadata.branch) {
                const branch = pageText.match(/([A-Z ]+Branch)/i);
                if (branch) metadata.branch = branch[1].trim();
            }
            if (!metadata.dateFrom) {
                const range = pageText.match(/Date From.*?((?:\d{2}\/){2}\d{4}).*?Date To\s*:\s*((?:\d{2}\/){2}\d{4})/i);
                if (range) { metadata.dateFrom = range[1]; metadata.dateTo = range[2]; }
            }

            const starts = [];
            words.forEach(w => {
                if (!/^Inst\./.test(w.text) || w.x >= 45) return;
                const sameLine = words.filter(x => Math.abs(x.cy - w.cy) < 4).sort((a, b) => a.x - b.x);
                const idWord = sameLine.find(x => /^\d{6}$/.test(x.text));
                if (!idWord) return;
                const nameWords = [];
                for (const x of sameLine) {
                    if (x.x <= idWord.x) continue;
                    if (x.text === 'Location' || x.x > 370) break;
                    nameWords.push(x.text);
                }
                starts.push({ y: w.y, instructorId: idWord.text, instructorName: nameWords.join(' ').trim() });
            });
            starts.sort((a, b) => a.y - b.y);

            starts.forEach((start, idx) => {
                const endY = idx + 1 < starts.length ? starts[idx + 1].y : viewport.height + 10;
                const block = words.filter(w => w.y >= start.y - 3 && w.y < endY - 3);

                const slotMap = new Map();
                block.forEach(w => {
                    if (!/^\d{1,2}$/.test(w.text) || w.x <= 100) return;
                    const slot = parseInt(w.text, 10);
                    if (slot < 1 || slot > 30) return;
                    const times = block.filter(t =>
                        /^\d{1,2}:\d{2}$/.test(t.text) &&
                        Math.abs(t.cx - w.cx) < 10 &&
                        t.y - w.y > 0 && t.y - w.y < 24
                    ).sort((a, b) => Math.abs(a.cx - w.cx) - Math.abs(b.cx - w.cx));
                    if (times.length && !slotMap.has(slot)) {
                        slotMap.set(slot, { slot, time: times[0].text, cx: w.cx });
                    }
                });
                const slots = [...slotMap.values()].sort((a, b) => a.slot - b.slot);

                const dateMap = new Map();
                block.forEach(w => {
                    if (!/^\d{2}\/\d{2}\/\d{4}$/.test(w.text) || w.x >= 95) return;
                    const day = block.find(d =>
                        Math.abs(d.cy - w.cy) < 4 &&
                        /^(SAT|SUN|MON|TUE|WED|THU|FRI)$/.test(d.text)
                    );
                    if (!dateMap.has(w.text)) {
                        dateMap.set(w.text, { date: w.text, day: day ? day.text : '', cy: w.cy });
                    }
                });
                const dates = [...dateMap.values()].sort((a, b) => a.cy - b.cy);
                if (!slots.length || !dates.length) return;

                // Snap tolerance: half the real spacing (see header note),
                // floored so sparse layouts keep working, capped at the
                // historical 30/15pt so extraction never gets looser.
                const colSpacing = slots.length > 1
                    ? Math.min(...slots.slice(1).map((s, i) => Math.abs(s.cx - slots[i].cx)))
                    : 60;
                const rowSpacing = dates.length > 1
                    ? Math.min(...dates.slice(1).map((d, i) => Math.abs(d.cy - dates[i].cy)))
                    : 30;
                const tolX = Math.min(30, Math.max(6, colSpacing / 2));
                const tolY = Math.min(15, Math.max(4, rowSpacing / 2));

                const occupiedRecords = [];
                const seenCells = new Set();
                block.forEach(w => {
                    if (!/^\d{8}$/.test(w.text) || w.x <= 100) return;
                    const slot = slots.reduce((best, s) =>
                        Math.abs(s.cx - w.cx) < Math.abs(best.cx - w.cx) ? s : best, slots[0]);
                    const date = dates.reduce((best, d) =>
                        Math.abs(d.cy - w.cy) < Math.abs(best.cy - w.cy) ? d : best, dates[0]);
                    if (Math.abs(slot.cx - w.cx) > tolX || Math.abs(date.cy - w.cy) > tolY) {
                        parseWarnings.push({
                            type: 'FREE_SLOTS_ID_DROPPED',
                            instructorId: start.instructorId,
                            instructorName: start.instructorName,
                            studentId: w.text,
                            page: pageNum,
                            messageAr: `⚠️ تنبيه تحليل Free Slots: رقم طالب (${w.text}) لدى المدرب (${start.instructorName || start.instructorId}) لم يطابق أي خلية ضمن التسامح الإحداثي فلم يُسجَّل؛ راجع موضعه في الملف الأصلي.`,
                            messageEn: `⚠️ Free Slots parse warning: student ID (${w.text}) for instructor (${start.instructorName || start.instructorId}) matched no cell within coordinate tolerance and was not recorded; check its position in the source file.`
                        });
                        return;
                    }
                    const cellKey = `${date.date}|${slot.slot}`;
                    if (seenCells.has(cellKey)) {
                        parseWarnings.push({
                            type: 'FREE_SLOTS_DUPLICATE_CELL',
                            instructorId: start.instructorId,
                            instructorName: start.instructorName,
                            studentId: w.text,
                            date: date.date,
                            slot: slot.slot,
                            page: pageNum,
                            messageAr: `⚠️ تنبيه تحليل Free Slots: أكثر من رقم طالب في نفس الخلية لدى المدرب (${start.instructorName || start.instructorId}) بتاريخ ${date.date} حصة ${slot.slot}؛ سُجّلت كلها كما هي وراجع الخلية.`,
                            messageEn: `⚠️ Free Slots parse warning: multiple student IDs in one cell for instructor (${start.instructorName || start.instructorId}) on ${date.date} slot ${slot.slot}; all kept as-is, review the cell.`
                        });
                    }
                    seenCells.add(cellKey);
                    occupiedRecords.push({
                        instructorId: start.instructorId,
                        instructorName: start.instructorName,
                        date: date.date,
                        day: date.day,
                        slot: slot.slot,
                        time: slot.time,
                        studentId: w.text
                    });
                });

                const totalCells = slots.length * dates.length;
                instructors.push({
                    instructorId: start.instructorId,
                    instructorName: start.instructorName,
                    page: pageNum,
                    slots: slots.map(s => s.slot),
                    times: Object.fromEntries(slots.map(s => [s.slot, s.time])),
                    dates: dates.map(d => d.date),
                    days: Object.fromEntries(dates.map(d => [d.date, d.day])),
                    totalCells,
                    occupied: occupiedRecords.length,
                    free: totalCells - occupiedRecords.length
                });
                records.push(...occupiedRecords);
            });
        }

        if (!instructors.length) {
            throw new Error('لم يتم العثور على جداول Free Slots في ملف الـ PDF. تأكد من اختيار تقرير Instructor availability - Free Slots.');
        }
        return this.finalize({ ...metadata, instructors, records, warnings: parseWarnings });
    },

    async parseMultipleFiles(files) {
        const parsed = [];
        for (const file of Array.from(files || [])) {
            if (!file.name.toLowerCase().endsWith('.pdf')) continue;
            parsed.push(await this.parsePdfFile(file));
        }
        if (!parsed.length) throw new Error('يرجى اختيار ملف Free Slots بصيغة PDF.');
        if (parsed.length === 1) return parsed[0];

        const recordMap = new Map();
        const instructorMap = new Map();
        parsed.forEach(result => {
            result.records.forEach(r => recordMap.set(`${r.instructorId}|${r.date}|${r.slot}`, r));
            result.instructors.forEach(inst => {
                const existing = instructorMap.get(inst.instructorId);
                if (!existing) {
                    instructorMap.set(inst.instructorId, JSON.parse(JSON.stringify(inst)));
                } else {
                    existing.slots = [...new Set([...existing.slots, ...inst.slots])].sort((a, b) => a - b);
                    existing.dates = [...new Set([...existing.dates, ...inst.dates])];
                    Object.assign(existing.times, inst.times);
                    Object.assign(existing.days, inst.days);
                }
            });
        });
        return this.finalize({
            fileName: `${parsed.length} ملفات: ${parsed.map(p => p.fileName).join(' + ')}`,
            pages: parsed.reduce((sum, p) => sum + (p.pages || 0), 0),
            instructors: [...instructorMap.values()],
            records: [...recordMap.values()],
            warnings: parsed.flatMap(p => p.warnings || [])
        });
    },

    /**
     * Merge a newly uploaded Free Slots report into the saved one.
     * Free cells have no record, so records alone cannot be unioned: for
     * every instructor+date covered by the new report, its cells replace
     * the old ones (a cell that became free must disappear). Instructor
     * dates outside the new report are kept.
     */
    mergeParsed(existing, incoming) {
        if (!existing?.instructors?.length) return incoming;
        if (!incoming?.instructors?.length) return existing;
        const covered = new Set();
        incoming.instructors.forEach(inst =>
            (inst.dates || []).forEach(date => covered.add(`${inst.instructorId}|${date}`)));
        const records = [
            ...(existing.records || []).filter(r => !covered.has(`${r.instructorId}|${r.date}`)),
            ...(incoming.records || [])
        ];
        const instructorMap = new Map();
        [...existing.instructors, ...incoming.instructors].forEach(inst => {
            const copy = JSON.parse(JSON.stringify(inst));
            const prev = instructorMap.get(copy.instructorId);
            if (!prev) { instructorMap.set(copy.instructorId, copy); return; }
            prev.instructorName = copy.instructorName || prev.instructorName;
            prev.slots = [...new Set([...(prev.slots || []), ...(copy.slots || [])])].sort((a, b) => a - b);
            prev.dates = [...new Set([...(prev.dates || []), ...(copy.dates || [])])];
            prev.times = { ...(prev.times || {}), ...(copy.times || {}) };
            prev.days = { ...(prev.days || {}), ...(copy.days || {}) };
        });
        return this.finalize({
            fileName: [existing.fileName, incoming.fileName].filter(Boolean).join(' + '),
            pages: (existing.pages || 0) + (incoming.pages || 0),
            instructors: [...instructorMap.values()],
            records,
            warnings: incoming.warnings || []
        });
    },

    finalize(data) {
        const records = data.records || [];
        (data.instructors || []).forEach(inst => {
            inst.totalCells = inst.slots.length * inst.dates.length;
            inst.occupied = records.filter(r => r.instructorId === inst.instructorId).length;
            inst.free = inst.totalCells - inst.occupied;
        });
        const dates = [...new Set((data.instructors || []).flatMap(i => i.dates || []))];
        const totalCells = (data.instructors || []).reduce((sum, i) => sum + i.totalCells, 0);
        return {
            ...data,
            dates,
            stats: {
                totalInstructors: (data.instructors || []).length,
                totalCells,
                occupied: records.length,
                free: totalCells - records.length,
                uniqueStudents: new Set(records.map(r => r.studentId)).size
            }
        };
    }
};

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { SDIFreeSlotsParser };
}
