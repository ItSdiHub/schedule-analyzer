/**
 * معالج ملفات خطة اليوم للمدربين (Instructor Day Plan Parser)
 * معهد الشارقة للسياقة (Sharjah Driving Institute - SDI)
 * 
 * يدعم كلاً من:
 * 1. ملفات PDF الرسمية المعتمدة
 * 2. ملفات Excel (.xlsx, .xls, .csv)
 * 
 * الميزات:
 * - استخراج بيانات المدرب، التاريخ، والحصص اليومية.
 * - دعم مكان التدريب: Y (Yard / ساحة الباركنج) و R (Road / الشارع).
 * - دعم الحصص المزدوجة: كورس ينتهي بـ D (Double) يعطى الطالب حصتين متتاليتين تلقائياً (Slot S و Slot S+1).
 * - استخراج أرقام القيود وأسماء الطلاب وتوقيت الحصص.
 * - رصيد الحصص المتبقية (قاعدة محمود 2026-12-26): الرقم بعد Y/R وقبل رقم
 *   الطالب هو رصيد الطالب المتناقص؛ 0 = آخر حصة مسجلة ومشغولة، ويتحرر
 *   الموعد يوم التدريب القادم. الخانة الفارغة = رصيد كبير: لا تُسجَّل أصلاً
 *   (لا حقل remainingBalance) ولا تُعرض. «-1 Must Pay» تُعامل كالصفر
 *   تماماً (آخر حصة مشغولة، والتحرر يوم التدريب القادم) وتُحفظ
 *   remainingBalance=-1 مع balanceMustPay=true حتى تظهر كما هي في العرض.
 *   انظر js/balancePrediction.js.
 * - قاعدة محمود (2026-12-22): طالب له 3 حصص أو أكثر في اليوم الواحد = خطأ
 *   يُحذَّر منه كمخالفة، لكن الحصص تبقى كما هي ولا تُحذف أبداً. الحصتان مسموحتان.
 * - خطة مصححة خالية لمدرب+تاريخ محددين تُحمل كعلامة استبدال خالية
 *   (emptyReplacements) تمسح الشريحة القديمة عند الدمج، ولا تظهر كمدرب وهمي.
 * 
 * تطوير: م/ محمود محمد
 */

const SDIDayPlanParser = {
    /**
     * تحويل نص خانة الرصيد إلى قيمة: رقم 0..99 كما هو، و«-1 Must Pay»
     * (بأي صيغة كتابة معقولة) إلى remainingBalance=-1 مع balanceMustPay،
     * وتُعامل في التنبؤ كالصفر. الفارغ أو غير المفهوم = null (لا حقل).
     */
    parseBalanceText(raw) {
        if (raw === undefined || raw === null) return null;
        const text = String(raw).replace(/[−–—]/g, '-').replace(/\s+/g, ' ').trim();
        if (!text) return null;
        const mustPay = /must\s*pay/i.test(text);
        if (mustPay && (/-\s*1(?!\d)/.test(text) || /^must\s*pay$/i.test(text))) {
            return { remainingBalance: -1, balanceMustPay: true };
        }
        if (/^-1$/.test(text)) return { remainingBalance: -1 };
        if (/^\d{1,2}$/.test(text)) return { remainingBalance: parseInt(text, 10) };
        return null;
    },

    // نسخ حقول الرصيد إلى جلسة قائمة (مع مسح علامة Must Pay إن لم تعد موجودة)
    applyBalance(target, balance) {
        if (!balance) return;
        target.remainingBalance = balance.remainingBalance;
        if (balance.balanceMustPay) target.balanceMustPay = true;
        else delete target.balanceMustPay;
    },

    // حقول الرصيد الجاهزة للنشر داخل كائن جلسة جديدة
    balanceFields(balance) {
        if (!balance) return {};
        return {
            remainingBalance: balance.remainingBalance,
            ...(balance.balanceMustPay ? { balanceMustPay: true } : {})
        };
    },

    /**
     * معالجة ملف خطة اليوم بصيغة PDF
     */
    async parsePdfFile(file) {
        const lib = (typeof window !== 'undefined' && window.pdfjsLib) ? window.pdfjsLib : (typeof pdfjsLib !== 'undefined' ? pdfjsLib : null);
        if (!lib) {
            throw new Error("مكتبة قراءة الـ PDF غير محملة.");
        }

        try {
            if (typeof window !== 'undefined' && lib.GlobalWorkerOptions) {
                lib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.mjs';
            }
        } catch (e) {
            console.warn("PDF worker note:", e);
        }

        const arrayBuffer = await file.arrayBuffer();
        const loadingTask = lib.getDocument({
            data: arrayBuffer,
            cMapUrl: 'vendor/',
            cMapPacked: true
        });
        const pdfDoc = await loadingTask.promise;

        const instructorsPlans = [];
        const parsedWarnings = [];
        let currentInstructor = null;

        for (let p = 1; p <= pdfDoc.numPages; p++) {
            const page = await pdfDoc.getPage(p);
            const content = await page.getTextContent();
            const items = content.items.filter(it => it.str && it.str.trim().length > 0);

            if (items.length === 0) continue;

            // 1. استخراج التاريخ
            const dateItem = items.find(it => /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(it.str.trim()));
            const planDate = dateItem ? dateItem.str.trim() : '';

            // 2. استخراج بيانات المشرف / Staff
            const staffIdItem = items.find(it => it.transform[4] < 120 && /^[A-Z]{4,8}$/.test(it.str.trim()) && it.str.trim() !== 'ALL');
            const supervisorId = staffIdItem ? staffIdItem.str.trim() : '';

            // 3. استخراج بيانات المدرب (الرقم والاسم)
            const headerItems = items.filter(it => it.transform[4] < 140);
            let instId = '';
            let instName = '';

            const idItem = headerItems.find(it => /^\d{5,7}$/.test(it.str.trim()));
            if (idItem) {
                instId = idItem.str.trim();
                const nameItem = headerItems.find(it => 
                    Math.abs(it.transform[4] - idItem.transform[4]) < 5 && 
                    it.transform[5] > idItem.transform[5] && 
                    !/^\d+$/.test(it.str.trim()) && 
                    !/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(it.str.trim())
                );
                if (nameItem) {
                    instName = nameItem.str.trim();
                } else {
                    const words = headerItems
                        .filter(it => !/^\d+$/.test(it.str.trim()) && !/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(it.str.trim()) && it.str.trim() !== 'ALL' && it.str.trim().length > 2)
                        .map(it => it.str.trim());
                    if (words.length > 0) instName = words.join(' ');
                }
            }

            // 4. تجميع صفوف الحصص (مصفوفة عمودية حسب الإحداثي X)
            const rowItems = items.filter(it => it.transform[4] >= 145);
            const rowClusters = [];
            rowItems.sort((a, b) => a.transform[4] - b.transform[4]);

            rowItems.forEach(it => {
                let cluster = rowClusters.find(c => Math.abs(c.x - it.transform[4]) < 5.5);
                if (!cluster) {
                    cluster = { x: it.transform[4], items: [] };
                    rowClusters.push(cluster);
                }
                cluster.items.push(it);
            });

            const parsedSessions = [];

            rowClusters.forEach(cluster => {
                cluster.items.sort((a, b) => a.transform[5] - b.transform[5]);

                // رقم الحصة
                const rowSlot = cluster.items.find(it => /^\d{1,2}$/.test(it.str.trim()) && it.transform[5] < 185);
                // توقيت الحصة
                const rowTime = cluster.items.find(it => /^\d{2}:\d{2}$/.test(it.str.trim()));
                // كود الدورة
                const rowCourse = cluster.items.find(it => /^(LM[A-Z]{1,3}\d+[RD]|MC[A-Z]*\d*[RD]|HT[A-Z]*\d*[RD]|HB[A-Z]*\d*[RD]|LB[A-Z]*\d*[RD])/i.test(it.str.trim()));
                // مكان التدريب: Y (Yard / ساحة) أو R (Road / شارع)
                const rowLocation = cluster.items.find(it => /^[YR]$/i.test(it.str.trim()) && it.transform[5] > 480 && it.transform[5] < 540);
                // رصيد الحصص المتبقية: بين مكان التدريب (Y/R عند ~514) ورقم
                // الطالب (~729)؛ الرقم في DP4 عند ~561، و«-1 Must Pay» تبدأ
                // عند ~539 وتمتد إلى ~589 وقد تصل مقسمة إلى عناصر نصية
                // منفصلة، لذا نجمع كل نص المنطقة ونحلله مرة واحدة. الفارغ
                // يعني رصيداً كبيراً فلا يُسجَّل أي حقل له.
                const balanceText = cluster.items
                    .filter(it => it.transform[5] > 530 && it.transform[5] < 660)
                    .sort((a, b) => a.transform[5] - b.transform[5])
                    .map(it => it.str.trim())
                    .join(' ');
                const balance = SDIDayPlanParser.parseBalanceText(balanceText);
                // رقم قيد / ملف الطالب
                const rowStudentId = cluster.items.find(it => /^\d{7,9}$/.test(it.str.trim()));

                // اسم الطالب (الواقع بين التوقيت وكود الدورة)
                const nameParts = cluster.items.filter(it => it.transform[5] > 220 && it.transform[5] < 415).map(it => it.str.trim());
                const studentName = nameParts.join(' ');

                if (rowSlot || rowTime) {
                    const slotNum = rowSlot ? parseInt(rowSlot.str.trim(), 10) : null;
                    const courseCode = rowCourse ? rowCourse.str.trim().toUpperCase() : 'LMFA30R';
                    
                    // فحص الحصة المزدوجة: إذا انتهى كود الدورة بحرف D
                    const isDouble = /D$/i.test(courseCode);
                    const loc = rowLocation ? rowLocation.str.trim().toUpperCase() : 'R';

                    if (slotNum) {
                        const isMc = /^MC/i.test(courseCode);
                        const cleanStudentName = studentName || 'طالب مسجل';
                        const cleanStudentId = rowStudentId ? rowStudentId.str.trim() : '';

                        const existing = parsedSessions.find(s => s.slot === slotNum);
                        if (existing) {
                            // إذا كانت هذه الحصة قد أُنشئت كحصة تابعة (Part 2) لنفس المتدرب، نحدث بياناتها دون تكرار أو تدبيل إضافي
                            if (existing.isDoublePart2 && (existing.studentId === cleanStudentId || existing.studentName.includes(cleanStudentName))) {
                                existing.time = rowTime ? rowTime.str.trim() : existing.time;
                                existing.course = courseCode;
                                existing.location = loc;
                                SDIDayPlanParser.applyBalance(existing, balance);
                                return;
                            }

                            // قاعدة الدراجة النارية: مسموح بدمج طالبين في نفس الحصة أثناء تدريب الساحة (Yard - Y) فقط
                            if (isMc && existing.location === 'Y' && loc === 'Y') {
                                existing.hasDualStudents = true;
                                existing.student2Name = cleanStudentName;
                                existing.student2Id = cleanStudentId;
                                existing.student2Course = courseCode;
                                return;
                            } else if (isMc && (existing.location === 'R' || loc === 'R')) {
                                existing.hasRoadDualConflict = true;
                            }
                        }

                        // قاعدة 2026-12-22: لا حذف لأي حصة مهما بلغ عدد حصص الطالب
                        // في اليوم؛ 3 حصص أو أكثر مخالفة تُحذَّر لاحقاً في finalizeDayPlan
                        // وتبقى الحصص كلها كما هي. الحصتان مسموحتان دون تحذير.
                        parsedSessions.push({
                            slot: slotNum,
                            time: rowTime ? rowTime.str.trim() : '',
                            studentName: cleanStudentName,
                            studentId: cleanStudentId,
                            course: courseCode,
                            location: loc, // 'Y' (Yard) or 'R' (Road)
                            ...SDIDayPlanParser.balanceFields(balance),
                            isDouble: isDouble,
                            classType: isDouble ? 'D' : 'R',
                            isDoublePart1: isDouble,
                            isDoublePart2: false,
                            hasDualStudents: false
                        });

                        // الحصة المزدوجة (D) تشغل الحصة التالية أيضاً دائماً؛
                        // إن جعل ذلك الطالب فوق حصتين فهي مخالفة تُحذَّر ولا تُحذف.
                        if (isDouble) {
                            const nextSlot = slotNum + 1;
                            const existingNext = parsedSessions.find(s => s.slot === nextSlot);
                            if (!existingNext) {
                                parsedSessions.push({
                                    slot: nextSlot,
                                    time: SDIDayPlanParser.getTimeForSlot(nextSlot, courseCode),
                                    studentName: `(حصة مزدوجة تابعة) ${cleanStudentName}`,
                                    studentId: cleanStudentId,
                                    course: courseCode,
                                    location: loc,
                                    isDouble: true,
                                    classType: 'D',
                                    isDoublePart1: false,
                                    isDoublePart2: true,
                                    parentSlot: slotNum,
                                    hasDualStudents: false
                                });
                            } else if (existingNext.studentId === cleanStudentId || existingNext.studentName.includes(cleanStudentName)) {
                                existingNext.isDouble = true;
                                existingNext.classType = 'D';
                                existingNext.isDoublePart1 = false;
                                existingNext.isDoublePart2 = true;
                                existingNext.parentSlot = slotNum;
                            } else {
                                parsedWarnings.push({
                                    type: 'DOUBLE_NEXT_SLOT_OCCUPIED',
                                    studentName: cleanStudentName,
                                    studentId: cleanStudentId,
                                    slot: slotNum,
                                    instructorId: instId,
                                    instructorName: instName,
                                    course: courseCode,
                                    messageAr: `⚠️ تنبيه: الحصة ${slotNum} مزدوجة (D) للمتدرب (${cleanStudentName}) لكن الحصة التالية ${nextSlot} مشغولة بمتدرب آخر لدى نفس المدرب؛ بقيت الحصص كما هي ويجب مراجعة التعارض.`,
                                    messageEn: `⚠️ Warning: Slot ${slotNum} is Double (D) for student (${cleanStudentName}) but next slot ${nextSlot} is occupied by another student with the same instructor; sessions kept as-is, review the conflict.`
                                });
                            }
                        }
                    }
                }
            });

            // التعامل الذكي مع الصفحات:
            // 1. إذا وجد رقم مدرب معتمد (instId): ننشئ أو ندمج مع المدرب
            if (instId) {
                let existingPlan = instructorsPlans.find(i => i.instructorId === instId && (i.date || '') === (planDate || ''));
                if (existingPlan) {
                    // دمج الحصص مع نفس المدرب في الصفحة السابقة
                    parsedSessions.forEach(newS => {
                        const sIdx = existingPlan.sessions.findIndex(s => s.slot === newS.slot);
                        if (sIdx !== -1) {
                            if (newS.hasDualStudents || newS.student2Name) {
                                if (typeof newS.remainingBalance === 'number') SDIDayPlanParser.applyBalance(existingPlan.sessions[sIdx], newS);
                                existingPlan.sessions[sIdx].hasDualStudents = true;
                                existingPlan.sessions[sIdx].student2Name = newS.student2Name;
                                existingPlan.sessions[sIdx].student2Id = newS.student2Id;
                            }
                        } else {
                            existingPlan.sessions.push(newS);
                        }
                    });
                    existingPlan.sessions.sort((a, b) => a.slot - b.slot);
                    currentInstructor = existingPlan;
                } else {
                    const newPlan = {
                        instructorId: instId,
                        instructorName: instName || `مدرب ${instId}`,
                        shortName: (instName || `مدرب ${instId}`).split(' ').slice(0, 2).join(' '),
                        supervisorId: supervisorId,
                        date: planDate,
                        page: p,
                        sessions: parsedSessions
                    };
                    instructorsPlans.push(newPlan);
                    currentInstructor = newPlan;
                }
            } else if (parsedSessions.length > 0 && currentInstructor) {
                // 2. صفحة استكمال بدون ترويسة مدرب (مثل استكمال حصص المدرب روح الله نور كالحصة 23 و 24):
                // يتم إلحاق هذه الحصص تلقائياً بالمدرب في الصفحة السابقة كما وجه المستخدم بدقة
                parsedSessions.forEach(newS => {
                    const sIdx = currentInstructor.sessions.findIndex(s => s.slot === newS.slot);
                    if (sIdx !== -1) {
                        if (newS.hasDualStudents || newS.student2Name) {
                            if (typeof newS.remainingBalance === 'number') SDIDayPlanParser.applyBalance(currentInstructor.sessions[sIdx], newS);
                            currentInstructor.sessions[sIdx].hasDualStudents = true;
                            currentInstructor.sessions[sIdx].student2Name = newS.student2Name;
                            currentInstructor.sessions[sIdx].student2Id = newS.student2Id;
                        }
                    } else {
                        currentInstructor.sessions.push(newS);
                    }
                });
                currentInstructor.sessions.sort((a, b) => a.slot - b.slot);
            } else {
                // 3. صفحة فارغة أو بدون ترويسة مدرب ولا حصص: يتم تجاهلها تماماً وتفادي اختراع أي مدرب شبح
                // لا ننشئ أي مدرب بدون اسم أو رقم معتمد نهائياً
            }
        }

        return SDIDayPlanParser.finalizeDayPlan(instructorsPlans, file.name, parsedWarnings);
    },

    /**
     * معالجة ملف خطة اليوم بصيغة Excel أو CSV
     */
    async parseExcelFile(file) {
        if (typeof XLSX === 'undefined') {
            throw new Error("مكتبة قراءة الإكسل (SheetJS) غير محملة.");
        }

        return new Promise((resolve, reject) => {
            const reader = new FileReader();

            reader.onload = (e) => {
                try {
                    const data = new Uint8Array(e.target.result);
                    const workbook = XLSX.read(data, { type: 'array' });
                    const sheetName = workbook.SheetNames[0];
                    const sheet = workbook.Sheets[sheetName];
                    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1 });

                    if (!rows || rows.length < 2) {
                        throw new Error("ملف الإكسل فارغ أو لا يحتوي على صفوف كافية.");
                    }

                    const instructorsMap = {};
                    const parsedWarnings = [];
                    const header = rows[0].map(h => String(h || '').trim());

                    // تحديد الفهارس
                    let idIdx = header.findIndex(h => /رقم.*المدرب|instructor.*id|inst.*id|code/i.test(h));
                    let nameIdx = header.findIndex(h => /اسم.*المدرب|instructor.*name|instructor/i.test(h));
                    let slotIdx = header.findIndex(h => /رقم.*الحصة|حصة|slot/i.test(h));
                    let timeIdx = header.findIndex(h => /توقيت|وقت|time/i.test(h));
                    let studentIdx = header.findIndex(h => /اسم.*الطالب|طالب|student.*name|student/i.test(h));
                    let regIdx = header.findIndex(h => /رقم.*القيد|رقم.*الملف|student.*id|reg.*no|file.*no/i.test(h));
                    let courseIdx = header.findIndex(h => /دورة|كورس|course|category/i.test(h));
                    let locIdx = header.findIndex(h => /مكان|نوع.*التدريب|location|stage|yard|road|y\/r/i.test(h));
                    let dateIdx = header.findIndex(h => /تاريخ|date/i.test(h));
                    let balanceIdx = header.findIndex(h => /رصيد|متبقية|remaining|balance/i.test(h));

                    for (let i = 1; i < rows.length; i++) {
                        const row = rows[i];
                        if (!row || row.length === 0) continue;

                        const instId = String(row[idIdx !== -1 ? idIdx : 0] || '').trim();
                        if (!instId) continue;

                        const instName = String(row[nameIdx !== -1 ? nameIdx : 1] || `مدرب ${instId}`).trim();
                        const slotNum = parseInt(row[slotIdx !== -1 ? slotIdx : 2], 10);

                        const timeVal = String(row[timeIdx !== -1 ? timeIdx : 3] || '').trim();
                        const studentName = String(row[studentIdx !== -1 ? studentIdx : 4] || 'طالب').trim();
                        const courseVal = String(row[courseIdx !== -1 ? courseIdx : 5] || 'LMFA30R').trim().toUpperCase();
                        let locVal = String(row[locIdx !== -1 ? locIdx : 6] || 'R').trim().toUpperCase();
                        if (/ساحة|باركنج|yard/i.test(locVal)) locVal = 'Y';
                        else if (/شارع|طريق|road/i.test(locVal)) locVal = 'R';
                        else if (locVal !== 'Y' && locVal !== 'R') locVal = 'R';

                        const regVal = String(row[regIdx !== -1 ? regIdx : 7] || '').trim();
                        // رصيد فارغ = كبير: لا حقل إطلاقاً (لا تسجيل ولا عرض).
                        // «-1 Must Pay» تُحفظ -1 مع علامتها وتُعامل كالصفر.
                        const balance = SDIDayPlanParser.parseBalanceText(
                            balanceIdx !== -1 ? row[balanceIdx] : undefined);
                        const dateVal = String(row[dateIdx !== -1 ? dateIdx : 8] || '').trim();

                        const isDouble = /D$/i.test(courseVal);

                        // صف بمدرب+تاريخ دون حصة = خطة مصححة خالية (علامة استبدال
                        // تمسح الشريحة القديمة عند الدمج). صف بلا حصة وبلا تاريخ يُتجاهل.
                        if (isNaN(slotNum) && !/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(dateVal)) continue;

                        const planKey = `${instId}|${dateVal}`;
                        if (!instructorsMap[planKey]) {
                            instructorsMap[planKey] = {
                                instructorId: instId,
                                instructorName: instName,
                                shortName: instName.split(' ').slice(0, 2).join(' '),
                                date: dateVal,
                                sessions: []
                            };
                        }
                        if (isNaN(slotNum)) continue;

                        const isMc = /^MC/i.test(courseVal);
                        const cleanStudentName = studentName || 'طالب';
                        const cleanStudentId = regVal || '';

                        const existing = instructorsMap[planKey].sessions.find(s => s.slot === slotNum);
                        if (existing) {
                            if (existing.isDoublePart2 && (existing.studentId === cleanStudentId || existing.studentName.includes(cleanStudentName))) {
                                existing.time = timeVal || existing.time;
                                existing.course = courseVal;
                                existing.location = locVal;
                                SDIDayPlanParser.applyBalance(existing, balance);
                                continue;
                            }

                            if (isMc && existing.location === 'Y' && locVal === 'Y') {
                                existing.hasDualStudents = true;
                                existing.student2Name = cleanStudentName;
                                existing.student2Id = cleanStudentId;
                                existing.student2Course = courseVal;
                                continue;
                            } else if (isMc && (existing.location === 'R' || locVal === 'R')) {
                                existing.hasRoadDualConflict = true;
                            }
                        }

                        // قاعدة 2026-12-22: لا حذف لأي حصة؛ 3+ حصص للطالب في اليوم
                        // مخالفة تُحذَّر في finalizeDayPlan وتبقى الحصص كلها.
                        instructorsMap[planKey].sessions.push({
                            slot: slotNum,
                            time: timeVal,
                            studentName: cleanStudentName,
                            studentId: cleanStudentId,
                            course: courseVal,
                            location: locVal,
                            ...SDIDayPlanParser.balanceFields(balance),
                            isDouble: isDouble,
                            classType: isDouble ? 'D' : 'R',
                            isDoublePart1: isDouble,
                            isDoublePart2: false,
                            hasDualStudents: false
                        });

                        // الحصة المزدوجة (D) تشغل الحصة التالية أيضاً دائماً.
                        if (isDouble) {
                            const nextSlot = slotNum + 1;
                            const existingNext = instructorsMap[planKey].sessions.find(s => s.slot === nextSlot);
                            if (!existingNext) {
                                instructorsMap[planKey].sessions.push({
                                    slot: nextSlot,
                                    time: SDIDayPlanParser.getTimeForSlot(nextSlot, courseVal),
                                    studentName: `(حصة مزدوجة تابعة) ${cleanStudentName}`,
                                    studentId: cleanStudentId,
                                    course: courseVal,
                                    location: locVal,
                                    isDouble: true,
                                    classType: 'D',
                                    isDoublePart1: false,
                                    isDoublePart2: true,
                                    parentSlot: slotNum,
                                    hasDualStudents: false
                                });
                            } else if (existingNext.studentId === cleanStudentId || existingNext.studentName.includes(cleanStudentName)) {
                                existingNext.isDouble = true;
                                existingNext.classType = 'D';
                                existingNext.isDoublePart1 = false;
                                existingNext.isDoublePart2 = true;
                                existingNext.parentSlot = slotNum;
                            } else {
                                parsedWarnings.push({
                                    type: 'DOUBLE_NEXT_SLOT_OCCUPIED',
                                    studentName: cleanStudentName,
                                    studentId: cleanStudentId,
                                    slot: slotNum,
                                    instructorId: instId,
                                    course: courseVal,
                                    messageAr: `⚠️ تنبيه: الحصة ${slotNum} مزدوجة (D) للمتدرب (${cleanStudentName}) لكن الحصة التالية ${nextSlot} مشغولة بمتدرب آخر لدى نفس المدرب؛ بقيت الحصص كما هي ويجب مراجعة التعارض.`,
                                    messageEn: `⚠️ Warning: Slot ${slotNum} is Double (D) for student (${cleanStudentName}) but next slot ${nextSlot} is occupied by another student with the same instructor; sessions kept as-is, review the conflict.`
                                });
                            }
                        }
                    }

                    const list = Object.values(instructorsMap);
                    resolve(SDIDayPlanParser.finalizeDayPlan(list, file.name, parsedWarnings));
                } catch (err) {
                    reject(err);
                }
            };

            reader.onerror = () => reject(new Error("فشل في قراءة ملف الإكسل."));
            reader.readAsArrayBuffer(file);
        });
    },

    /**
     * إكمال وحساب الإحصائيات العامة لخطة اليوم
     */
    finalizeDayPlan(instructorsPlans, fileName, initialWarnings = []) {
        // خطط خالية لمدرب+تاريخ محددين = علامات استبدال خالية (خطة مصححة بلا
        // حصص): تُحمل منفصلة في emptyReplacements لتمسح الشريحة القديمة عند
        // الدمج، ولا تدخل instructors فلا تظهر كمدرب وهمي في العرض/المقارنة.
        const emptyReplacements = [];
        const seenEmptyKeys = new Set();
        (instructorsPlans || []).forEach(plan => {
            if (!plan || !plan.instructorId || String(plan.instructorId).startsWith('INST_')) return;
            const isEmpty = !Array.isArray(plan.sessions) || plan.sessions.length === 0;
            if (!isEmpty || !plan.date) return;
            const key = `${String(plan.instructorId).trim()}|${plan.date}`;
            if (seenEmptyKeys.has(key)) return;
            seenEmptyKeys.add(key);
            emptyReplacements.push({
                instructorId: String(plan.instructorId).trim(),
                instructorName: plan.instructorName || plan.shortName || '',
                date: plan.date,
                sessions: [],
                isEmptyReplacement: true
            });
        });

        // تصفية أي مدربين أشباح أو بدون اسم أو بدون رقم وظيفي معتمد
        const validPlans = (instructorsPlans || []).filter(plan => {
            if (!plan) return false;
            if (!plan.instructorId || String(plan.instructorId).startsWith('INST_')) return false;
            if (!plan.instructorName || plan.instructorName.includes('undefined')) return false;
            if (!Array.isArray(plan.sessions) || plan.sessions.length === 0) return false;
            return true;
        });

        // علامة خالية لنفس مدرب+تاريخ له خطة فعلية في نفس الملف: الخطة الفعلية تكسب
        const validKeys = new Set(validPlans.map(p => `${String(p.instructorId).trim()}|${p.date || ''}`));
        const finalEmptyReplacements = emptyReplacements.filter(m => !validKeys.has(`${m.instructorId}|${m.date}`));

        if (validPlans.length === 0 && finalEmptyReplacements.length === 0) {
            throw new Error("لم يتم العثور على أي حصص أو مدربين معتمدين في ملف خطة اليوم المرفوع.");
        }
        instructorsPlans = validPlans;

        const globalWarnings = [...(initialWarnings || [])];

        // قاعدة 2026-12-22: الحصص تبقى كلها؛ 3+ حصص للطالب في اليوم مخالفة
        // تُحذَّر فقط (انظر findDailyLimitViolations). لا حذف هنا إطلاقاً.
        instructorsPlans.forEach(plan => {
            plan.sessions = SDIDayPlanParser.enforceStudentDailyLimit(plan.sessions, globalWarnings, plan);

            // استيراد بيانات الملاك التدريبي المعتمد وقواعد المشرف ومساعد المدرب
            if (typeof SDIMasterRoster !== 'undefined') {
                const isSup = SDIMasterRoster.isSupervisor(plan);
                const isAst = SDIMasterRoster.isAssistant ? SDIMasterRoster.isAssistant(plan) : false;
                const isFlex = isSup || isAst;
                const rosterEntry = SDIMasterRoster.find(plan.instructorId || plan.instructorName);
                if (rosterEntry) {
                    plan.gender = rosterEntry.gender;
                    plan.role = rosterEntry.role;
                    plan.isSupervisor = (rosterEntry.role === 'supervisor' || rosterEntry.shift === 'SUP' || isSup);
                    plan.isAssistant = (rosterEntry.role === 'assistant' || rosterEntry.shift === 'AST' || isAst);
                    plan.shift = rosterEntry.shift;
                    plan.shiftCode = rosterEntry.shiftCode;
                } else if (isFlex) {
                    plan.isSupervisor = isSup;
                    plan.isAssistant = isAst;
                    plan.role = isAst ? 'assistant' : 'supervisor';
                    plan.shift = isAst ? 'AST' : 'SUP';
                    const firstCourse = plan.sessions[0]?.course || '';
                    const cat = firstCourse.startsWith('LMFA') ? 'LMFA' : (firstCourse.startsWith('MC') ? 'MC' : (firstCourse.startsWith('HT') ? 'HT' : ((firstCourse.startsWith('HB') || firstCourse.startsWith('LB')) ? 'HB' : 'LMFM')));
                    plan.shiftCode = `${plan.shift}-${cat}`;
                }
            }

            // ترتيب الحصص
            plan.sessions.sort((a, b) => a.slot - b.slot);

            // فئات المدرب من أكواد دورات حصصه كلها (قد يدرب HTFM وHBFM معاً)
            plan.categories = [...new Set(plan.sessions.map(s => {
                const c = String(s.course || '').trim().toUpperCase();
                if (/^(HB|LB)/.test(c)) return 'HB';
                if (/^HT/.test(c)) return 'HT';
                if (/^MC/.test(c)) return 'MC';
                if (/^LMFA/.test(c)) return 'LMFA';
                if (/^LMFM/.test(c)) return 'LMFM';
                return null;
            }).filter(Boolean))];

            // إحصائيات المدرب
            plan.yardCount = plan.sessions.filter(s => s.location === 'Y').length;
            plan.roadCount = plan.sessions.filter(s => s.location === 'R').length;
            plan.doubleCount = plan.sessions.filter(s => s.isDouble).length;
            plan.totalCount = plan.sessions.length;
        });

        let totalSessions = 0;
        let totalYardSessions = 0;
        let totalRoadSessions = 0;
        let totalDoubleSessions = 0;
        let totalRegularSessions = 0;

        instructorsPlans.forEach(plan => {
            plan.sessions.forEach(s => {
                totalSessions++;
                if (s.location === 'Y') totalYardSessions++;
                else totalRoadSessions++;

                if (s.isDouble) totalDoubleSessions++;
                else totalRegularSessions++;
            });
        });

        const defaultDate = instructorsPlans[0]?.date || finalEmptyReplacements[0]?.date || new Date().toLocaleDateString('ar-AE');

        // مخالفات 3+ حصص في اليوم (Day Plan) كتحذيرات صريحة، والحصص باقية
        const dailyLimitViolations = SDIDayPlanParser.findDailyLimitViolations(
            { instructors: instructorsPlans, date: defaultDate }, null);
        dailyLimitViolations.forEach(v => globalWarnings.push({
            type: 'STUDENT_DAILY_LIMIT_EXCEEDED',
            source: v.source,
            studentName: v.studentName,
            studentId: v.studentId,
            date: v.date,
            count: v.count,
            sessions: v.sessions,
            messageAr: v.messageAr,
            messageEn: v.messageEn
        }));

        // إزالة أي تحذيرات مكررة
        const uniqueWarnings = [];
        const seenWarnKeys = new Set();
        globalWarnings.forEach(w => {
            const key = `${w.type}_${w.source || ''}_${w.studentId || w.studentName}_${w.date || w.slot || ''}_${w.instructorId || ''}`;
            if (!seenWarnKeys.has(key)) {
                seenWarnKeys.add(key);
                uniqueWarnings.push(w);
            }
        });

        const planDates = [...new Set(instructorsPlans.map(p => p.date).filter(Boolean))];
        return {
            success: true,
            fileName: fileName,
            date: defaultDate,
            dates: planDates.length ? planDates : [...new Set(finalEmptyReplacements.map(m => m.date))],
            instructors: instructorsPlans,
            emptyReplacements: finalEmptyReplacements,
            warnings: uniqueWarnings,
            hasWarnings: uniqueWarnings.length > 0,
            dailyLimitViolations,
            stats: {
                totalInstructors: instructorsPlans.length,
                totalSessions: totalSessions,
                yardSessions: totalYardSessions,
                roadSessions: totalRoadSessions,
                doubleSessions: totalDoubleSessions,
                regularSessions: totalRegularSessions,
                yardPercentage: totalSessions > 0 ? ((totalYardSessions / totalSessions) * 100).toFixed(1) : "0.0",
                roadPercentage: totalSessions > 0 ? ((totalRoadSessions / totalSessions) * 100).toFixed(1) : "0.0"
            }
        };
    },
    /**
     * Merge a newly uploaded Day Plan into the Day Plan already saved.
     * Day Plan is printed daily, so uploading tomorrow's report alone must
     * not erase earlier dates. A newer report for the same instructor+date
     * replaces that instructor's plan for that date; every other
     * instructor/date is kept.
     */
    mergeParsed(existing, incoming) {
        const incomingMarkers = incoming?.emptyReplacements || [];
        if (!existing?.instructors?.length) return incoming;
        if (!incoming?.instructors?.length && !incomingMarkers.length) return existing;
        const byInstructorDate = new Map();
        const put = (plan, fallbackDate) => {
            const copy = JSON.parse(JSON.stringify(plan));
            if (!copy.date) copy.date = fallbackDate || '';
            byInstructorDate.set(`${String(copy.instructorId).trim()}|${copy.date}`, copy);
        };
        existing.instructors.forEach(plan => put(plan, existing.date));
        // خطة مصححة خالية تمسح شريحة المدرب+التاريخ القديمة صراحة
        const clearedSlices = [];
        incomingMarkers.forEach(marker => {
            const key = `${String(marker.instructorId).trim()}|${marker.date}`;
            if (byInstructorDate.delete(key)) clearedSlices.push(marker);
        });
        (incoming.instructors || []).forEach(plan => put(plan, incoming.date));
        const plans = [...byInstructorDate.values()];
        // إن مُسحت كل الشرائح، مرّر العلامات حتى لا يرفض finalize النتيجة الخالية
        const merged = this.finalizeDayPlan(
            plans.length ? plans : incomingMarkers,
            [existing.fileName, incoming.fileName].filter(Boolean).join(' + ')
        );
        merged.date = incoming.date || merged.date;
        merged.emptyReplacements = []; // العلامات استُهلكت في هذا الدمج
        merged.clearedSlices = clearedSlices;
        return merged;
    },

    /**
     * معالجة مجموعة من ملفات خطة اليوم ودمجها معاً في خطة موحدة
     * تتيح رفع عدة ملفات PDF أو Excel في نفس الوقت وتوحيد الحصص
     * @param {Array<File>|FileList} files
     */
    async parseMultipleFiles(files) {
        const fileList = Array.from(files || []);
        if (fileList.length === 0) {
            throw new Error("لم يتم تحديد أي ملفات للمعالجة.");
        }

        if (fileList.length === 1) {
            const f = fileList[0];
            const lower = f.name.toLowerCase();
            if (lower.endsWith('.pdf')) return await this.parsePdfFile(f);
            return await this.parseExcelFile(f);
        }

        const parsedResults = [];
        const fileNames = [];

        for (const f of fileList) {
            const lower = f.name.toLowerCase();
            try {
                let res;
                if (lower.endsWith('.pdf')) {
                    res = await this.parsePdfFile(f);
                } else if (lower.endsWith('.xlsx') || lower.endsWith('.xls') || lower.endsWith('.csv')) {
                    res = await this.parseExcelFile(f);
                } else {
                    continue; // تخطي الملفات غير المدعومة
                }
                if (res && ((res.instructors && res.instructors.length > 0) || (res.emptyReplacements && res.emptyReplacements.length > 0))) {
                    parsedResults.push(res);
                    fileNames.push(f.name);
                }
            } catch (err) {
                console.warn(`[SDIDayPlanParser] تعذر تحليل الملف "${f.name}":`, err);
            }
        }

        if (parsedResults.length === 0) {
            throw new Error("فشل استخراج أي بيانات صالحة من الملفات المرفوعة.");
        }

        // دمج المدربين من كافة الملفات المرفوعة بالترتيب: علامة خطة خالية
        // تمسح ما قبلها لنفس مدرب+تاريخ، وخطة فعلية بعدها تلغي العلامة.
        const mergedInstructorsMap = {};
        const pendingEmptyMarkers = {};
        const combinedWarnings = [];
        let defaultDate = parsedResults[0]?.date || '';

        parsedResults.forEach(res => {
            if (res.date && !defaultDate) defaultDate = res.date;
            (res.warnings || [])
                .filter(w => w.type !== 'STUDENT_DAILY_LIMIT_EXCEEDED') // تُعاد حسابها في finalize
                .forEach(w => combinedWarnings.push(w));
            (res.emptyReplacements || []).forEach(marker => {
                const key = `${String(marker.instructorId).trim()}|${marker.date}`;
                delete mergedInstructorsMap[key];
                pendingEmptyMarkers[key] = marker;
            });
            (res.instructors || []).forEach(inst => {
                const key = `${String(inst.instructorId).trim()}|${inst.date || res.date || ''}`;
                delete pendingEmptyMarkers[key];
                if (!mergedInstructorsMap[key]) {
                    mergedInstructorsMap[key] = {
                        ...inst,
                        sessions: [...inst.sessions]
                    };
                } else {
                    const existing = mergedInstructorsMap[key];
                    if (!existing.instructorName && inst.instructorName) existing.instructorName = inst.instructorName;
                    if (!existing.supervisorId && inst.supervisorId) existing.supervisorId = inst.supervisorId;
                    if (!existing.category && inst.category) existing.category = inst.category;
                    if (!existing.trainingCategory && inst.trainingCategory) existing.trainingCategory = inst.trainingCategory;
                    // دمج الحصص بدون تكرار
                    inst.sessions.forEach(newS => {
                        const sIdx = existing.sessions.findIndex(s => s.slot === newS.slot);
                        if (sIdx !== -1) {
                            if (newS.hasDualStudents || newS.student2Name) {
                                if (typeof newS.remainingBalance === 'number') SDIDayPlanParser.applyBalance(existing.sessions[sIdx], newS);
                            existing.sessions[sIdx].hasDualStudents = true;
                                existing.sessions[sIdx].student2Name = newS.student2Name;
                                existing.sessions[sIdx].student2Id = newS.student2Id;
                                existing.sessions[sIdx].student2Course = newS.student2Course;
                            }
                        } else {
                            existing.sessions.push(newS);
                        }
                    });
                    existing.sessions.sort((a, b) => a.slot - b.slot);
                }
            });
        });

        const mergedList = [...Object.values(mergedInstructorsMap), ...Object.values(pendingEmptyMarkers)];
        mergedList.forEach(inst => {
            if (!inst.date && defaultDate) inst.date = defaultDate;
        });
        const combinedTitle = `${fileNames.length} ملفات: ${fileNames.join(' + ')}`;
        const finalPlan = this.finalizeDayPlan(mergedList, combinedTitle, combinedWarnings);
        if (defaultDate) finalPlan.date = defaultDate;
        return finalPlan;
    },

    /**
     * إزالة تكرار نفس رقم الحصة داخل خطة مدرب واحد فقط (مع دمج الطالب الثاني
     * في حصص الدراجة بالساحة). لا حذف لأي حصة بسبب عدد حصص الطالب في اليوم:
     * قاعدة 2026-12-22 أن 3+ حصص مخالفة تُحذَّر وتبقى الحصص (الحصتان مسموحتان).
     * الاسم القديم enforceStudentDailyLimit محفوظ للتوافق.
     */
    enforceStudentDailyLimit(sessions, warningsOut = null, planContext = null) {
        if (!Array.isArray(sessions) || sessions.length === 0) return [];

        const slotMap = new Map();
        sessions.forEach(s => {
            if (!slotMap.has(s.slot)) {
                slotMap.set(s.slot, { ...s });
            } else {
                const existing = slotMap.get(s.slot);
                if (s.hasDualStudents || s.student2Name) {
                    existing.hasDualStudents = true;
                    existing.student2Name = s.student2Name;
                    existing.student2Id = s.student2Id;
                    existing.student2Course = s.student2Course;
                }
            }
        });

        return Array.from(slotMap.values()).sort((a, b) => a.slot - b.slot);
    },

    /**
     * مخالفات الحد اليومي: طالب له 3 حصص أو أكثر في اليوم الواحد = خطأ يجب
     * التحذير منه، والحصص تبقى ولا تُحذف. الحصتان مسموحتان بلا تحذير.
     * يحسب من Day Plan (عبر كل المدربين) ومن Free Slots records حيثما ينطبق.
     * طالبان في حصة واحدة (motorcycle dual) يُحسب كلٌّ منهما مرة واحدة لتلك
     * الحصة، ولا يُحسب الطالب نفسه مرتين لنفس الحصة. الحصة المزدوجة D بحصتيها
     * (Part1+Part2) تُحسب حصتين.
     * @returns {Array<{source,studentId,studentName,date,count,sessions,instructors,slots,messageAr,messageEn}>}
     */
    findDailyLimitViolations(dayPlanData, freeSlotsData) {
        const cleanName = n => String(n || '').replace(/\(حصة مزدوجة تابعة\)\s*/g, '').trim();
        const groups = new Map();
        const add = (source, studentId, studentName, date, entry) => {
            const id = String(studentId || '').trim();
            const name = cleanName(studentName);
            const who = id || name;
            if (!who || !date) return;
            const key = `${source}|${date}|${who}`;
            if (!groups.has(key)) {
                groups.set(key, { source, studentId: id, studentName: name, date, sessions: [] });
            }
            const group = groups.get(key);
            if (!group.studentName && name) group.studentName = name;
            group.sessions.push(entry);
        };

        (dayPlanData?.instructors || []).forEach(plan => {
            const date = plan.date || dayPlanData.date || '';
            (plan.sessions || []).forEach(s => {
                const seenInSession = new Set();
                [
                    { id: s.studentId, name: s.studentName },
                    { id: s.student2Id, name: s.student2Name }
                ].forEach(st => {
                    const who = String(st.id || '').trim() || cleanName(st.name);
                    if (!who || seenInSession.has(who)) return;
                    seenInSession.add(who);
                    add('DAY_PLAN', st.id, st.name, date, {
                        instructorId: String(plan.instructorId || ''),
                        instructorName: plan.shortName || plan.instructorName || '',
                        slot: s.slot
                    });
                });
            });
        });

        const seenCells = new Set();
        (freeSlotsData?.records || []).forEach(r => {
            const id = String(r.studentId || '').trim();
            if (!id) return;
            // نفس الخلية مكررة في السجلات تُحسب مرة واحدة
            const cell = `${r.instructorId}|${r.date}|${r.slot}|${id}`;
            if (seenCells.has(cell)) return;
            seenCells.add(cell);
            add('FREE_SLOTS', id, r.studentName || '', r.date || '', {
                instructorId: String(r.instructorId || ''),
                instructorName: r.instructorName || '',
                slot: r.slot
            });
        });

        return [...groups.values()]
            .filter(g => g.sessions.length >= 3)
            .map(g => {
                g.sessions.sort((a, b) => a.slot - b.slot);
                const count = g.sessions.length;
                const instructors = [...new Set(g.sessions.map(s => s.instructorName || `#${s.instructorId}`))];
                const slots = g.sessions.map(s => s.slot);
                const detailAr = g.sessions.map(s => `${s.instructorName || '#' + s.instructorId} (حصة ${s.slot})`).join('، ');
                const detailEn = g.sessions.map(s => `${s.instructorName || '#' + s.instructorId} (slot ${s.slot})`).join(', ');
                const sourceAr = g.source === 'DAY_PLAN' ? 'خطة اليوم Day Plan' : 'Free Slots';
                const sourceEn = g.source === 'DAY_PLAN' ? 'Day Plan' : 'Free Slots';
                const whoAr = `${g.studentName || 'طالب'}${g.studentId ? ` (#${g.studentId})` : ''}`;
                return {
                    ...g,
                    count,
                    instructors,
                    slots,
                    messageAr: `⚠️ مخالفة حد الحصتين: الطالب ${whoAr} له ${count} حصص بتاريخ ${g.date} في ${sourceAr}: ${detailAr}. الحصص باقية كما هي ويجب مراجعة المخالفة (المسموح حصتان فقط في اليوم).`,
                    messageEn: `⚠️ Daily-limit violation: student ${whoAr} has ${count} sessions on ${g.date} in ${sourceEn}: ${detailEn}. Sessions are kept as-is; review required (maximum 2 per day).`
                };
            })
            .sort((a, b) => `${a.date}|${a.studentId}`.localeCompare(`${b.date}|${b.studentId}`));
    },

    /**
     * حساب التوقيت التقديري للحصة عند التكرار المزدوج
     */
    getTimeForSlot(slotNum, courseCode) {
        if (/^MC/i.test(courseCode) && typeof MC_TIME_SLOTS !== 'undefined') {
            const found = MC_TIME_SLOTS.find(t => t.id === slotNum);
            return found ? found.time : "";
        }
        if (/^(HT|HB|LB)/i.test(courseCode) && typeof HT_TIME_SLOTS !== 'undefined') {
            const found = HT_TIME_SLOTS.find(t => t.id === slotNum);
            return found ? found.time : "";
        }
        if (typeof LM_TIME_SLOTS !== 'undefined') {
            const found = LM_TIME_SLOTS.find(t => t.id === slotNum);
            return found ? found.time : "";
        }
        return "";
    }
};

if (typeof window !== 'undefined') {
    window.SDIDayPlanParser = SDIDayPlanParser;
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { SDIDayPlanParser };
}
