/**
 * تطبيق نظام تقارير الحصص الرسمية - معهد الشارقة للسياقة (SDI)
 * Sharjah Driving Institute LLC
 * 
 * المخرجات الأساسية المعتمدة:
 * 1. تقرير لوحة المؤشرات الإحصائية (صفحتان A4)
 * 2. التقرير التفصيلي للحصص الفارغة (5 صفحات A4)
 * 
 * ميزات المحرر التفاعلي:
 * - فترتا عمل للمركبة الخفيفة: الأولى (1-10) والثانية (11-20) مع إخفاء الفترة الأخرى تلقائياً.
 * - فترتا عمل للشاحنة الثقيلة HTFM: الأولى (1-12) والثانية (13-24) ووقت الحصة 30 دقيقة.
 * - فترة ثابتة للدراجة النارية: (6-17) ووقت الحصة 30 دقيقة.
 * - نظام تكويد ذكي لكل مدرب (مثال: LMFM-S1, LMFA-S2, MCFM-FIX, HTFM-S1).
 * 
 * تطوير: م/ محمود محمد
 */

/* ================= دوال نقية: تهريب، بحث طالب، فحص ملفات (قابلة للاختبار) ================= */
// تهريب موحد لكل بيانات تُدرج في innerHTML (أسماء/ملفات/نصوص PDF/حالة)
function escapeHtmlValue(value) {
    return String(value ?? '').replace(/[&<>"']/g, c => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
}

// تطبيع رقم القيد: أرقام عربية مشرقية -> لاتينية، وحذف المسافات والشرطات
function normalizeStudentId(value) {
    return String(value ?? '')
        .replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
        .replace(/[\s\-_]/g, '')
        .trim();
}

// سعة المدرب الثقيل مشتركة واحدة: 24 حصة إجمالية عبر مجموعتي الأيام
// (السبت-الاثنين-الأربعاء، والأحد-الثلاثاء-الخميس؛ الجمعة إجازة بلا سعة)،
// أي 12 حصة لكل مجموعة. عند اجتماع الشاحنة والباص مع نفس المدرب تُخصم
// حصص الباص المشغولة من سعة الشاحنة المعتمدة (5 باص => 7 شاحنة في
// المجموعة)، والفارغة المشتركة تُحسب مرة واحدة تحت الشاحنة. مدرب الباص
// فقط سعته كالشاحنة تماماً (24) وفارغته تحت الباص.
function allocateHeavyCapacity(cap, emp, occHT, occHB) {
    const totalCap = Math.max(0, cap || 0);
    const busOcc = Math.max(0, Math.min(occHB || 0, totalCap));
    if (busOcc > 0 && !(occHT > 0)) {
        // باص ثقيل فقط: السعة كاملة للباص
        return { HT: { cap: 0, emp: 0 }, HB: { cap: totalCap, emp: Math.max(0, emp || 0) } };
    }
    return {
        HT: { cap: totalCap - busOcc, emp: Math.max(0, emp || 0) },
        HB: { cap: busOcc, emp: 0 }
    };
}

// سطر يوضح سعة بطاقة ثقيلة وكيف حُسبت بعد خصم الباص المشترك، حتى يرى
// المستخدم الخصم نفسه لا النسبة فقط. cat: 'HT' أو 'HB'، وstats تحمل
// cap النهائية وgrossCap قبل الخصم وdeducted/sharedBus/fullCap.
function heavyCapacityNote(cat, stats, isAr) {
    const s = stats || {};
    const cap = s.cap || 0;
    const fullNote = (s.grossCap > 0 && s.grossCap % 24 === 0)
        ? (isAr ? 'كاملة، 24 لكل مدرب' : 'full, 24 per trainer') : '';
    if (cat === 'HT') {
        if (s.deducted > 0) {
            return isAr
                ? `السعة ${cap} (${s.grossCap} − ${s.deducted} باص مشترك)`
                : `Capacity ${cap} (${s.grossCap} − ${s.deducted} shared bus)`;
        }
        return fullNote
            ? (isAr ? `السعة ${cap} (${fullNote})` : `Capacity ${cap} (${fullNote})`)
            : (isAr ? `السعة ${cap}` : `Capacity ${cap}`);
    }
    const shared = s.sharedBus || 0;
    const full = s.fullCap || 0;
    if (shared > 0 && full > 0) {
        return isAr
            ? `السعة ${cap} (${full} كاملة + ${shared} باص مشترك خُصمت من الشاحنة)`
            : `Capacity ${cap} (${full} full + ${shared} shared bus deducted from truck)`;
    }
    if (shared > 0) {
        return isAr
            ? `السعة ${cap} (باص مدرب مشترك، خُصمت من سعة الشاحنة)`
            : `Capacity ${cap} (shared-trainer bus, deducted from truck capacity)`;
    }
    return fullNote
        ? (isAr ? `السعة ${cap} (${fullNote})` : `Capacity ${cap} (${fullNote})`)
        : (isAr ? `السعة ${cap}` : `Capacity ${cap}`);
}

const SDI_MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB لكل ملف مرفوع

// فحص حجم وتوقيع ملف مرفوع قبل التحليل. bytes: أول بايتات الملف (Uint8Array/مصفوفة)
function checkUploadSignature(fileName, sizeBytes, bytes) {
    const name = String(fileName || '');
    const ext = (name.toLowerCase().match(/\.[^.]+$/) || [''])[0];
    if (typeof sizeBytes === 'number' && sizeBytes > SDI_MAX_UPLOAD_BYTES) {
        return { ok: false, reason: 'too-large', ext, maxMb: SDI_MAX_UPLOAD_BYTES / (1024 * 1024) };
    }
    const b = bytes ? Array.from(bytes.slice ? bytes.slice(0, 8) : bytes) : [];
    const startsWith = sig => sig.every((v, i) => b[i] === v);
    if (ext === '.pdf') {
        // %PDF-
        return startsWith([0x25, 0x50, 0x44, 0x46, 0x2D])
            ? { ok: true, ext } : { ok: false, reason: 'signature', ext };
    }
    if (ext === '.xlsx') {
        // ZIP local file header PK\x03\x04
        return startsWith([0x50, 0x4B, 0x03, 0x04])
            ? { ok: true, ext } : { ok: false, reason: 'signature', ext };
    }
    if (ext === '.xls') {
        // OLE2 compound file D0 CF 11 E0
        return startsWith([0xD0, 0xCF, 0x11, 0xE0])
            ? { ok: true, ext } : { ok: false, reason: 'signature', ext };
    }
    if (ext === '.csv') {
        // نصي: لا بايتات صفرية في المقدمة
        return b.length && !b.includes(0)
            ? { ok: true, ext } : { ok: false, reason: 'signature', ext };
    }
    return { ok: false, reason: 'unsupported', ext };
}

/**
 * بحث طالب برقم القيد (كامل/جزئي) عبر Availability وDay Plan وFree Slots.
 * يعيد كل الحصص المطابقة دون حذف أي حصة، مع تمييز 3+ في يوم/نمط واحد.
 * threeWayRows (اختياري): صفوف SDIThreeWayComparison.compare لحالة المطابقة.
 */
function searchStudentSessions(query, data = {}) {
    const q = normalizeStudentId(query);
    if (q.length < 3) return { query: q, tooShort: true, rows: [], total: 0 };
    const matches = id => {
        const n = normalizeStudentId(id);
        return n.length > 0 && n.includes(q);
    };
    const rows = [];
    const threeWay = Array.isArray(data.threeWayRows) ? data.threeWayRows : [];
    const matchByKey = new Map();
    threeWay.forEach(r => matchByKey.set(`${r.instructorId}|${r.date}|${r.slot}`, r));
    const availMatch = (instId, slot, studentId) => {
        const hit = threeWay.find(r => String(r.instructorId) === String(instId) && r.slot === slot &&
            String(r.availability || '').split(',').map(s => s.trim()).includes(String(studentId).trim()));
        return hit || null;
    };

    // 1) Availability: قائمة الطلاب المستخرجة، أو تفاصيل الجدول عند غيابها
    (data.instructors || []).forEach(inst => {
        const base = { source: 'Availability', instructorId: String(inst.id ?? ''), instructorName: inst.name || inst.shortName || '' };
        if (Array.isArray(inst.students) && inst.students.length) {
            inst.students.forEach(st => {
                const entries = [
                    { id: st.id || st.studentId, name: st.name || st.studentName || '' },
                    { id: st.student2Id, name: st.student2Name || '' }
                ];
                entries.forEach(e => {
                    if (!matches(e.id)) return;
                    const m = availMatch(inst.id, st.slot, e.id);
                    rows.push({
                        ...base, studentId: String(e.id).trim(), studentName: e.name,
                        date: st.startDate || '', day: st.days || '', slot: st.slot,
                        time: st.time || '', course: st.course || '',
                        classification: m ? m.classification : '',
                        classificationAr: m ? m.classificationAr : '',
                        classificationEn: m ? m.classificationEn : ''
                    });
                    // الحصة المزدوجة D تشغل الحصة التالية أيضًا داخل الوردية
                    if (/D$/i.test(st.course || '') &&
                        (typeof inst.maxSlot !== 'number' || st.slot + 1 <= inst.maxSlot)) {
                        const m2 = availMatch(inst.id, st.slot + 1, e.id);
                        rows.push({
                            ...base, studentId: String(e.id).trim(), studentName: e.name,
                            date: st.startDate || '', day: st.days || '', slot: st.slot + 1,
                            time: '', course: st.course || '', isDoublePart2: true,
                            classification: m2 ? m2.classification : '',
                            classificationAr: m2 ? m2.classificationAr : '',
                            classificationEn: m2 ? m2.classificationEn : ''
                        });
                    }
                });
            });
        } else {
            (inst.fullSchedule || []).forEach(s => {
                [['sat', 'SAT-MON-WED'], ['sun', 'SUN-TUE-THU']].forEach(([group, label]) => {
                    const det = s[group + 'Details'] || {};
                    [{ id: det.studentId, name: det.studentName }, { id: det.student2Id, name: det.student2Name }]
                        .forEach(e => {
                            if (!matches(e.id)) return;
                            rows.push({
                                ...base, studentId: String(e.id).trim(), studentName: e.name || '',
                                date: det.startDate || '', day: label, slot: s.slot,
                                time: det.time || '', course: det.course || '',
                                classification: '', classificationAr: '', classificationEn: ''
                            });
                        });
                });
            });
        }
    });

    // 2) Day Plan
    ((data.dayPlanData && data.dayPlanData.instructors) || []).forEach(plan => {
        const date = plan.date || (data.dayPlanData && data.dayPlanData.date) || '';
        (plan.sessions || []).forEach(s => {
            [{ id: s.studentId, name: s.studentName }, { id: s.student2Id, name: s.student2Name }]
                .forEach(e => {
                    if (!matches(e.id)) return;
                    const m = matchByKey.get(`${plan.instructorId}|${date}|${s.slot}`);
                    rows.push({
                        source: 'Day Plan', instructorId: String(plan.instructorId ?? ''),
                        instructorName: plan.instructorName || plan.shortName || '',
                        studentId: String(e.id).trim(), studentName: e.name || '',
                        date, day: m ? (m.day || '') : '', slot: s.slot, time: s.time || '',
                        course: s.course || '',
                        classification: m ? m.classification : '',
                        classificationAr: m ? m.classificationAr : '',
                        classificationEn: m ? m.classificationEn : ''
                    });
                });
        });
    });

    // 3) Free Slots
    ((data.freeSlotsData && data.freeSlotsData.records) || []).forEach(r => {
        if (!matches(r.studentId)) return;
        const m = matchByKey.get(`${r.instructorId}|${r.date}|${r.slot}`);
        rows.push({
            source: 'Free Slots', instructorId: String(r.instructorId ?? ''),
            instructorName: r.instructorName || '',
            studentId: String(r.studentId).trim(), studentName: '',
            date: r.date || '', day: r.day || (m ? (m.day || '') : ''), slot: r.slot,
            time: r.time || (m ? (m.time || '') : ''), course: '',
            classification: m ? m.classification : '',
            classificationAr: m ? m.classificationAr : '',
            classificationEn: m ? m.classificationEn : ''
        });
    });

    // تمييز 3+ حصص لنفس الطالب في يوم واحد (Day Plan/Free Slots بالتاريخ،
    // وAvailability بنمط الأيام) — تحذير فقط، الحصص باقية كلها
    const counts = new Map();
    const countKey = r => r.source === 'Availability'
        ? `${r.source}|${normalizeStudentId(r.studentId)}|${r.day}`
        : `${r.source}|${normalizeStudentId(r.studentId)}|${r.date}`;
    const seenCells = new Set();
    rows.forEach(r => {
        const cell = `${countKey(r)}|${r.instructorId}|${r.slot}`;
        if (seenCells.has(cell)) return;
        seenCells.add(cell);
        counts.set(countKey(r), (counts.get(countKey(r)) || 0) + 1);
    });
    rows.forEach(r => {
        r.dayCount = counts.get(countKey(r)) || 1;
        r.isThreePlusDay = r.dayCount >= 3;
    });

    const sourceOrder = { 'Availability': 0, 'Day Plan': 1, 'Free Slots': 2 };
    rows.sort((a, b) =>
        (sourceOrder[a.source] - sourceOrder[b.source]) ||
        String(a.date).localeCompare(String(b.date)) ||
        (a.slot - b.slot) ||
        String(a.instructorId).localeCompare(String(b.instructorId)));
    return { query: q, tooShort: false, rows, total: rows.length };
}


class SDIReportApp {
    safeJsonParse(str, fallback) {
        if (!str) return fallback;
        try {
            const parsed = JSON.parse(str);
            return parsed !== null && parsed !== undefined ? parsed : fallback;
        } catch (e) {
            console.warn('[SDI SafeParse] Failed to parse JSON, using fallback:', e);
            return fallback;
        }
    }

    isSupervisor(inst) {
        if (!inst) return false;
        if (inst.isSupervisor === true || inst.role === 'supervisor' || inst.shift === 'SUP') return true;
        if (typeof SDIMasterRoster !== 'undefined') {
            return SDIMasterRoster.isSupervisor(inst);
        }
        return false;
    }

    isAssistant(inst) {
        if (!inst) return false;
        if (inst.isAssistant === true || inst.role === 'assistant' || inst.shift === 'AST') return true;
        if (typeof SDIMasterRoster !== 'undefined') {
            return SDIMasterRoster.isAssistant(inst);
        }
        return false;
    }

    isFlexibleRole(inst) {
        if (!inst) return false;
        return this.isSupervisor(inst) || this.isAssistant(inst);
    }

    constructor() {
        // بعد «مسح جميع البيانات وتصفير القاعدة» لا تعود البيانات الافتراضية عند إعادة التحميل
        this.dataWiped = localStorage.getItem('sdi_data_wiped') === '1';
        this.serverVersion = null;
        this.currentUser = null;
        // طابور المزامنة: لا تُرسل مزامنة ثانية بنسخة قديمة قبل إقرار الأولى
        this.syncInFlight = false;
        this.pendingSync = null;
        this.syncAckTimer = null;
        const saved = localStorage.getItem('sdi_instructors_custom');
        // لا تعود بيانات العيّنة (OFFICIAL_INSTRUCTORS) كملف رسمي معتمد عند غياب
        // localStorage: نبدأ فارغين بانتظار INIT_STATE من الخادم (الإنتاج يرسلها
        // دائماً)، ومحلياً دون خادم تظهر حالة فارغة تطلب رفع ملف.
        this.instructors = this.safeJsonParse(saved, []);
        // تطهير فوري واستبعاد أي مدربين أشباح أو بدون أسماء معتمدة
        if (Array.isArray(this.instructors)) {
            this.instructors = this.instructors.filter(i => 
                i && i.id && !String(i.id).startsWith('INST_') && 
                i.name && !String(i.name).includes('undefined')
            );

            // تعزيز ومزامنة بيانات الملاك التدريبي المعتمد (النوع، الصفة، السعة المعتمدة)
            if (typeof SDIMasterRoster !== 'undefined') {
                this.instructors.forEach(inst => {
                    const rosterMeta = SDIMasterRoster.lookup(inst.id, inst.name);
                    if (rosterMeta) {
                        if (!inst.gender) inst.gender = rosterMeta.gender;
                        if (!inst.role) inst.role = rosterMeta.role;
                        if (rosterMeta.role === 'supervisor') inst.isSupervisor = true;
                        if (rosterMeta.role === 'assistant') inst.isAssistant = true;
                    } else {
                        // إعدادات افتراضية
                        if (!inst.gender) inst.gender = 'male';
                        if (!inst.role) inst.role = inst.isSupervisor ? 'supervisor' : (inst.isAssistant ? 'assistant' : 'instructor');
                    }

                    if (this.isFlexibleRole(inst)) {
                        SDIMasterRoster.pruneSupervisorSchedule(inst);
                    } else {
                        const rules = SDIMasterRoster.getShiftRules(inst.category, inst.shift, inst.gender, inst.role);
                        inst.minSlot = rules.minSlot;
                        inst.maxSlot = rules.maxSlot;
                        inst.capacity = rules.capacity;
                    }
                });
            }
        }

        this.activeView = 'report1'; // 'report1' | 'report2' | 'interactive' | 'coding'
        this.theme = localStorage.getItem('sdi_theme') || 'light';
        this.lang = localStorage.getItem('sdi_lang') || 'ar'; // 'ar' | 'en'
        this.filterCategory = 'ALL';
        this.selectedInstId = this.instructors[0]?.id || null; // المدرب المختار افتراضياً
        this.activePeriodFilter = 'all'; // 'all' | 'morning' | 'evening'
        this.isCodingFormExpanded = true;

        // نظام التزامن اللحظي متعدد المستخدمين (Multi-User Real-Time Sync)
        this.clientId = 'client_' + Math.random().toString(36).substring(2, 9);
        this.ws = null;
        this.isWsConnected = false;
        this.onlineUsersCount = 1;
        this.reconnectTimer = null;
        this.activeFileName = this.dataWiped
            ? "لا يوجد ملف نشط (تم مسح جميع البيانات وتصفير القاعدة)"
            : (this.instructors.length > 0
                ? "بيانات محفوظة محلياً (بانتظار حالة الخادم)"
                : "لم يتم الرفع بعد — ارفع ملف Availability أو انتظر حالة الخادم");
        this.activeFileTime = "";

        // بيانات خطة اليوم الرسمية (Instructor Day Plan) والمقارنة
        const savedDayPlan = localStorage.getItem('sdi_day_plan_data');
        // عيّنة خطة اليوم لا تُعرض كملف رسمي عند غياب localStorage (انظر أعلاه)
        this.dayPlanData = this.safeJsonParse(savedDayPlan, null);
        if (this.dayPlanData && Array.isArray(this.dayPlanData.instructors)) {
            this.dayPlanData.instructors = this.dayPlanData.instructors.filter(i => 
                i && i.instructorId && !String(i.instructorId).startsWith('INST_') && 
                i.instructorName && !String(i.instructorName).includes('undefined')
            );
        }
        this.dayPlanFileName = localStorage.getItem('sdi_day_plan_filename') || (this.dayPlanData?.fileName || "لم يتم الرفع بعد");
        this.dayPlanFileTime = localStorage.getItem('sdi_day_plan_filetime') || "";

        this.freeSlotsData = this.safeJsonParse(localStorage.getItem('sdi_free_slots_data'), null);
        this.freeSlotsFileName = localStorage.getItem('sdi_free_slots_filename') || 'لم يتم الرفع بعد';
        this.freeSlotsFileTime = localStorage.getItem('sdi_free_slots_filetime') || '';
        this.threeWayFilter = 'exceptions'; // 'exceptions' | 'errors' | 'all'
        this.threeWayDate = 'all';

        // قائمة تحذيرات دائمة + بحث طالب (واجهة فقط، لا تُزامَن)
        this.sessionWarnings = [];
        this.dismissedWarningKeys = new Set();
        this.warningsPanelOpen = true;
        this.studentSearchQuery = '';
        this.studentSearchSubmitted = false;
        this._vendorPromises = {};
        this._lastFocusedBeforeModal = null;

        this.comparisonFilterStatus = 'all'; // 'all' | 'conflicts' | 'extra' | 'matching'
        this.comparisonDayKey = 'auto'; // 'auto' | 'sun' | 'sat'
        this.comparisonInstId = 'all';

        this.serverLocalIps = [];
        this.serverPort = 5173;

        // دعم قنوات البث المحلية الفورية بين التبويبات المفتوحة في نفس المتصفح
        if (typeof BroadcastChannel !== 'undefined') {
            this.broadcastChannel = new BroadcastChannel('sdi_realtime_channel');
            this.broadcastChannel.onmessage = (event) => {
                if (event.data && event.data.clientId !== this.clientId) {
                    this.handleRemoteStateUpdate(event.data.payload, event.data.action, true);
                }
            };
        }

        this.init();
    }

    init() {
        try { this.applyTheme(this.theme); } catch (e) { console.warn('applyTheme note:', e); }
        try { this.applyLanguage(); } catch (e) { console.warn('applyLanguage note:', e); }
        try { this.refresh(); } catch (e) { console.error('refresh error:', e); }
        try { this.setupEventListeners(); } catch (e) { console.error('setupEventListeners error:', e); }
        try { this.initRealtimeConnection(); } catch (e) { console.warn('initRealtimeConnection note:', e); }
        try { this.loadCurrentUser(); } catch (e) { console.warn('loadCurrentUser note:', e); }
        try { this.listenToStorageEvents(); } catch (e) { console.warn('listenToStorageEvents note:', e); }
        // إظهار فشل حفظ قاعدة البيانات بدل مروره صامتًا
        this._dbErrorShown = null;
        try {
            this.checkDatabaseHealth();
            setInterval(() => this.checkDatabaseHealth(), 60000);
        } catch (e) { console.warn('checkDatabaseHealth note:', e); }
    }

    async checkDatabaseHealth() {
        try {
            const res = await fetch('/api/info');
            if (!res.ok) return;
            const info = await res.json();
            const db = info.database || {};
            if (db.configured && db.lastError) {
                const key = `${db.lastError}|${db.lastErrorAt || ''}`;
                if (this._dbErrorShown !== key) {
                    this._dbErrorShown = key;
                    this.showToast(this.lang === 'ar'
                        ? `⚠️ تحذير: فشل الحفظ في قاعدة البيانات (Neon): ${db.lastError}. البيانات محفوظة محليًا على الخادم وستُعاد المحاولة، لكن لا تعتمد على النسخة السحابية حتى يختفي هذا التحذير.`
                        : `⚠️ Warning: database (Neon) save failed: ${db.lastError}. Data is kept in the server local fallback and saving is retried.`);
                }
            } else if (this._dbErrorShown) {
                this._dbErrorShown = null;
                this.showToast(this.lang === 'ar' ? '✅ عاد الحفظ في قاعدة البيانات للعمل.' : '✅ Database saving is healthy again.');
            }
        } catch (e) { /* الخادم غير متاح: شارة الاتصال تُظهر ذلك */ }
    }

    /* ================= 🌐 محرك اللغات والترجمة الثنائية (Bilingual Engine) ================= */
    t(key, replacements = {}) {
        const dict = (typeof SDI_TRANSLATIONS !== 'undefined' && SDI_TRANSLATIONS[this.lang])
            ? SDI_TRANSLATIONS[this.lang]
            : (typeof SDI_TRANSLATIONS !== 'undefined' && SDI_TRANSLATIONS['ar'] ? SDI_TRANSLATIONS['ar'] : {});
        let text = dict[key] !== undefined ? dict[key] : key;
        if (replacements && typeof replacements === 'object') {
            Object.keys(replacements).forEach(k => {
                text = text.replace(new RegExp(`\\{${k}\\}`, 'g'), replacements[k]);
            });
        }
        return text;
    }

    toggleLanguage() {
        this.lang = (this.lang === 'ar') ? 'en' : 'ar';
        localStorage.setItem('sdi_lang', this.lang);
        this.applyLanguage();
        this.refresh();
        this.showToast(this.lang === 'ar' ? '✅ تم تحويل واجهة النظام إلى اللغة العربية' : '✅ System interface switched to English');
    }

    applyLanguage() {
        document.documentElement.lang = this.lang;
        document.documentElement.dir = (this.lang === 'ar') ? 'rtl' : 'ltr';
        document.title = (this.lang === 'ar')
            ? 'نظام تقارير الحصص الرسمية - معهد الشارقة للسياقة (SDI)'
            : 'Official Schedule Reports System - Sharjah Driving Institute (SDI)';

        const langBtn = document.getElementById('lang-btn');
        if (langBtn) {
            langBtn.innerHTML = (this.lang === 'ar') ? '<span>🌐 English</span>' : '<span>🌐 عربي</span>';
        }

        document.querySelectorAll('[data-i18n]').forEach(el => {
            const k = el.getAttribute('data-i18n');
            const val = this.t(k);
            if (val && val !== k) {
                el.textContent = val;
            }
        });

        document.querySelectorAll('[data-i18n-html]').forEach(el => {
            const k = el.getAttribute('data-i18n-html');
            const val = this.t(k);
            if (val && val !== k) {
                el.innerHTML = val;
            }
        });

        document.querySelectorAll('[data-i18n-aria-label]').forEach(el => {
            const val = this.t(el.getAttribute('data-i18n-aria-label'));
            if (val) el.setAttribute('aria-label', val);
        });

        document.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
            const k = el.getAttribute('data-i18n-placeholder');
            const val = this.t(k);
            if (val && val !== k) {
                el.placeholder = val;
            }
        });

        this.updateRealtimeBadge(this.isWsConnected, this.onlineUsersCount);
        this.updateModalCodePreview();
    }

    /* ================= ⚡ محرك التزامن اللحظي متعدد المستخدمين (WebSocket Engine) ================= */
    initRealtimeConnection() {
        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const host = window.location.host || 'localhost:5173';
        const wsUrl = `${protocol}//${host}/ws`;

        try {
            this.ws = new WebSocket(wsUrl);

            this.ws.onopen = () => {
                this.isWsConnected = true;
                this.updateRealtimeBadge(true, this.onlineUsersCount);
                console.log('[SDI Realtime] Connected to realtime sync server.');
            };

            this.ws.onmessage = (event) => {
                try {
                    const data = JSON.parse(event.data);
                    if (data.type === 'INIT_STATE') {
                        this.clientId = data.clientId || this.clientId;
                        this.onlineUsersCount = data.onlineUsers || 1;
                        this.serverLocalIps = data.localIps || [];
                        this.serverPort = data.port || 5173;
                        this.updateRealtimeBadge(true, this.onlineUsersCount);
                        this.updateNetworkModalUrls();

                        // حالة الخادم هي المرجع عند الاتصال حتى لو فارغة:
                        // لا تبقى بيانات محلية/عيّنة مكانها
                        if (data.payload && Array.isArray(data.payload.instructors)) {
                            this.handleRemoteStateUpdate(data.payload, 'الاتصال بالخادم المركزي', false, true);
                        }
                    } else if (data.type === 'STATE_UPDATED') {
                        if (data.senderId !== this.clientId && data.payload) {
                            this.handleRemoteStateUpdate(data.payload, data.action || 'تحديث البيانات من مستخدم متصل', true);
                        }
                    } else if (data.type === 'STATE_SAVED') {
                        // إقرار الخادم بالحفظ: حدّث النسخة ثم أرسل أحدث مزامنة معلّقة
                        const ackVersion = (typeof data.version === 'number') ? data.version
                            : (typeof data.payload?.version === 'number' ? data.payload.version : null);
                        if (ackVersion !== null && (this.serverVersion === null || ackVersion > this.serverVersion)) {
                            this.serverVersion = ackVersion;
                        }
                        this.finishSyncInFlight();
                    } else if (data.type === 'STATE_SAVE_FAILED') {
                        // حُفظت الحالة بذاكرة الخادم ولم تُكتب في القاعدة بعد:
                        // حدّث النسخة حتى لا تُرفض المزامنة التالية، ونبّه المستخدم
                        const ackVersion = (typeof data.version === 'number') ? data.version : null;
                        if (ackVersion !== null && (this.serverVersion === null || ackVersion > this.serverVersion)) {
                            this.serverVersion = ackVersion;
                        }
                        this.finishSyncInFlight();
                        this.showToast(this.lang === 'ar'
                            ? '⚠️ حُفظت البيانات في ذاكرة الخادم ولم تُكتب في قاعدة البيانات بعد؛ ستُعاد المحاولة تلقائيًا عند عودة الاتصال.'
                            : '⚠️ Saved in server memory but not yet written to the database; it will retry automatically when the connection returns.');
                    } else if (data.type === 'STATE_REJECTED') {
                        // نسختنا كانت قديمة: طبّق حالة الخادم المرسلة ونبّه المستخدم
                        this.pendingSync = null;
                        this.finishSyncInFlight();
                        if (data.payload && Array.isArray(data.payload.instructors)) {
                            this.handleRemoteStateUpdate(data.payload, 'رفض الخادم لنسخة قديمة', false, true);
                        }
                        this.showToast(this.lang === 'ar'
                            ? '⚠️ كانت نسختك قديمة فرفض الخادم الحفظ؛ تمت إعادة تحميل أحدث حالة من الخادم. أعد تطبيق تغييرك إن لزم.'
                            : '⚠️ Your copy was stale and the server rejected the save; the latest server state was reloaded. Re-apply your change if needed.');
                    } else if (data.type === 'ONLINE_USERS_COUNT') {
                        this.onlineUsersCount = data.count || 1;
                        this.updateRealtimeBadge(this.isWsConnected, this.onlineUsersCount);
                    }
                } catch (err) {
                    console.error('[SDI Realtime] Parse error:', err);
                }
            };

            this.ws.onclose = () => {
                this.isWsConnected = false;
                // لا يبقى طابور المزامنة معلّقاً بانتظار إقرار لن يصل
                this.finishSyncInFlight();
                this.updateRealtimeBadge(false, 1);
                console.warn('[SDI Realtime] Disconnected. Reconnecting in 3s...');
                clearTimeout(this.reconnectTimer);
                this.reconnectTimer = setTimeout(() => this.initRealtimeConnection(), 3000);
            };

            this.ws.onerror = () => {
                this.isWsConnected = false;
                this.updateRealtimeBadge(false, 1);
            };
        } catch (e) {
            console.error('[SDI Realtime] Connection failed:', e);
            this.updateRealtimeBadge(false, 1);
        }
    }

    updateRealtimeBadge(isOnline, usersCount) {
        const pill = document.getElementById('realtime-pill');
        const dot = document.getElementById('realtime-dot');
        const text = document.getElementById('realtime-text');
        const badge = document.getElementById('online-users-badge');

        if (dot) {
            dot.className = `pulse-dot ${isOnline ? 'online' : 'offline'}`;
        }
        if (text) {
            text.innerText = isOnline ? this.t('statusOnline') : this.t('statusOffline');
        }
        if (badge) {
            const userWord = usersCount > 1 ? this.t('usersConnected') : this.t('userConnected');
            badge.innerText = `👥 ${usersCount} ${userWord}`;
        }
        if (pill) {
            pill.className = `realtime-status-pill ${isOnline ? '' : 'offline'}`;
            pill.title = isOnline 
                ? (this.lang === 'ar' ? `النظام متصل بالخادم | عدد المستخدمين المتصلين حالياً: ${usersCount} | التزامن اللحظي نشط فورياً` : `System connected to server | Active users: ${usersCount} | Real-Time Sync active`) 
                : (this.lang === 'ar' ? 'الخادم غير متصل حالياً، يتم الحفظ في المتصفح المحلي' : 'Server disconnected, saving to local browser storage');
        }
    }

    // مسح كل بيانات العميل المحلية (مع الاحتفاظ بالسمة واللغة فقط)
    clearLocalData() {
        this.instructors = [];
        this.dayPlanData = null;
        this.freeSlotsData = null;
        this.selectedInstId = null;
        this.comparisonInstId = 'all';
        this.activeFileName = "لا يوجد ملف نشط (تم مسح جميع البيانات وتصفير القاعدة)";
        this.activeFileTime = "";
        this.dayPlanFileName = "لم يتم الرفع بعد";
        this.dayPlanFileTime = "";
        this.freeSlotsFileName = "لم يتم الرفع بعد";
        this.freeSlotsFileTime = "";
        this.dataWiped = true;
        ['sdi_instructors_custom', 'sdi_day_plan_data', 'sdi_day_plan_filename', 'sdi_day_plan_filetime',
         'sdi_free_slots_data', 'sdi_free_slots_filename', 'sdi_free_slots_filetime', 'sdi_master_roster']
            .forEach(k => localStorage.removeItem(k));
        localStorage.setItem('sdi_data_wiped', '1');
        this.updateActiveFileBar();
    }

    handleRemoteStateUpdate(newPayload, actionDescription = '', notifyUser = true, authoritative = false) {
        if (!newPayload || !Array.isArray(newPayload.instructors)) return;
        // بث قديم (BroadcastChannel/STATE_UPDATED برقم أصغر) يُتجاهل تماماً:
        // serverVersion لا يتراجع أبداً. INIT_STATE/STATE_REJECTED مرجعيان.
        if (!authoritative && typeof newPayload.version === 'number' &&
            typeof this.serverVersion === 'number' && newPayload.version < this.serverVersion) {
            return;
        }
        if (typeof newPayload.version === 'number' &&
            (authoritative || this.serverVersion === null || newPayload.version > this.serverVersion)) {
            this.serverVersion = newPayload.version;
        }

        // بث المسح الكامل: كل عميل متصل يمسح بياناته المحلية أيضاً
        if (newPayload.wiped) {
            this.clearLocalData();
            this.refresh();
            if (notifyUser) this.showToast("🗑️ تم مسح جميع البيانات وتصفير القاعدة لدى جميع المستخدمين المتصلين.");
            return;
        }
        if (newPayload.instructors.length > 0) {
            this.dataWiped = false;
            localStorage.removeItem('sdi_data_wiped');
        }

        this.instructors = newPayload.instructors;
        if (typeof SDIMasterRoster !== 'undefined' && Array.isArray(this.instructors)) {
            this.instructors.forEach(inst => {
                const rosterMeta = SDIMasterRoster.lookup(inst.id, inst.name);
                if (rosterMeta) {
                    if (!inst.gender) inst.gender = rosterMeta.gender;
                    if (!inst.role) inst.role = rosterMeta.role;
                    if (rosterMeta.role === 'supervisor') inst.isSupervisor = true;
                    if (rosterMeta.role === 'assistant') inst.isAssistant = true;
                }
                if (this.isFlexibleRole(inst)) {
                    SDIMasterRoster.pruneSupervisorSchedule(inst);
                } else {
                    const rules = SDIMasterRoster.getShiftRules(inst.category, inst.shift, inst.gender, inst.role);
                    inst.minSlot = rules.minSlot;
                    inst.maxSlot = rules.maxSlot;
                    inst.capacity = rules.capacity;
                }
            });
        }
        if (newPayload.activeFileName) this.activeFileName = newPayload.activeFileName;
        if (newPayload.activeFileTime) this.activeFileTime = newPayload.activeFileTime;

        if (newPayload.dayPlan !== undefined) {
            this.dayPlanData = newPayload.dayPlan;
            if (this.dayPlanData) localStorage.setItem('sdi_day_plan_data', JSON.stringify(this.dayPlanData));
            else localStorage.removeItem('sdi_day_plan_data');
        }
        if (newPayload.dayPlanFileName) {
            this.dayPlanFileName = newPayload.dayPlanFileName;
            localStorage.setItem('sdi_day_plan_filename', this.dayPlanFileName);
        }
        if (newPayload.dayPlanFileTime) {
            this.dayPlanFileTime = newPayload.dayPlanFileTime;
            localStorage.setItem('sdi_day_plan_filetime', this.dayPlanFileTime);
        }
        if (newPayload.freeSlots !== undefined) {
            this.freeSlotsData = newPayload.freeSlots;
            if (this.freeSlotsData) localStorage.setItem('sdi_free_slots_data', JSON.stringify(this.freeSlotsData));
            else localStorage.removeItem('sdi_free_slots_data');
        }
        if (newPayload.freeSlotsFileName) {
            this.freeSlotsFileName = newPayload.freeSlotsFileName;
            localStorage.setItem('sdi_free_slots_filename', this.freeSlotsFileName);
        }
        if (newPayload.freeSlotsFileTime) {
            this.freeSlotsFileTime = newPayload.freeSlotsFileTime;
            localStorage.setItem('sdi_free_slots_filetime', this.freeSlotsFileTime);
        }

        localStorage.setItem('sdi_instructors_custom', JSON.stringify(this.instructors));

        if (this.selectedInstId !== 'all') {
            const exists = this.instructors.some(i => i.id === this.selectedInstId);
            if (!exists) {
                this.selectedInstId = this.instructors.length > 0 ? this.instructors[0].id : null;
            }
        }

        this.updateActiveFileBar();
        this.refresh();

        if (notifyUser) {
            this.showToast(`⚡ تزامن لحظي: تم استلام تحديث جديد (${actionDescription}) وتطبيقه تلقائياً!`);
            // تأثير وميض بصري على العنصر النشط
            const target = document.querySelector('.focused-inst-card, .prominent-coding-card');
            if (target) {
                target.classList.add('remote-updated');
                setTimeout(() => target.classList.remove('remote-updated'), 1500);
            }
        }
    }

    syncStateWithServer(actionDescription) {
        if (this.currentUser && this.currentUser.role === 'viewer') {
            this.showToast(this.lang === 'ar'
                ? '👁️ حسابك بصلاحية مشاهد: العرض والبحث والطباعة فقط، ولا يُحفظ أي تعديل.'
                : '👁️ Your account is view-only: changes are not saved.');
            return;
        }
        if (this.instructors.length > 0) {
            this.dataWiped = false;
            localStorage.removeItem('sdi_data_wiped');
            localStorage.setItem('sdi_instructors_custom', JSON.stringify(this.instructors));
        }

        // لقطة ثابتة حتى لا تتغير الحمولة المعلّقة بتعديلات لاحقة
        const payload = JSON.parse(JSON.stringify({
            instructors: this.instructors,
            activeFileName: this.activeFileName,
            activeFileTime: this.activeFileTime,
            dayPlan: this.dayPlanData,
            dayPlanFileName: this.dayPlanFileName,
            dayPlanFileTime: this.dayPlanFileTime,
            freeSlots: this.freeSlotsData,
            freeSlotsFileName: this.freeSlotsFileName,
            freeSlotsFileTime: this.freeSlotsFileTime,
            wiped: this.dataWiped === true && this.instructors.length === 0,
            version: this.serverVersion,
            action: actionDescription
        }));

        if (this.broadcastChannel) {
            this.broadcastChannel.postMessage({
                clientId: this.clientId,
                payload: payload,
                action: actionDescription
            });
        }

        // تسلسل المزامنات: أثناء انتظار إقرار الأولى نحتفظ بأحدث payload فقط،
        // فلا تُرسل مزامنة ثانية بنسخة قديمة وتُرفض أو تكتب فوق الأحدث.
        if (this.syncInFlight) {
            this.pendingSync = { payload, action: actionDescription };
            return;
        }
        this.sendSyncPayload(payload, actionDescription);
    }

    sendSyncPayload(payload, actionDescription) {
        payload.version = this.serverVersion;
        this.syncInFlight = true;
        // مهلة أمان: إن لم يصل إقرار (خادم أقدم مثلاً) لا يتجمد الطابور للأبد؛
        // أي رفض لاحق بنسخة قديمة يعالجه مسار STATE_REJECTED/409.
        clearTimeout(this.syncAckTimer);
        this.syncAckTimer = setTimeout(() => this.finishSyncInFlight(), 10000);

        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
            this.ws.send(JSON.stringify({
                type: 'SYNC_STATE',
                payload: payload,
                clientId: this.clientId,
                action: actionDescription
            }));
        } else {
            fetch('/api/state', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-SDI-Request': '1' },
                body: JSON.stringify({ ...payload, clientId: this.clientId, action: actionDescription })
            }).then(async (res) => {
                const body = await res.json().catch(() => ({}));
                if (res.status === 409 && body.state && Array.isArray(body.state.instructors)) {
                    // نسخة قديمة: طبّق حالة الخادم ونبّه المستخدم
                    this.pendingSync = null;
                    this.handleRemoteStateUpdate(body.state, 'رفض الخادم لنسخة قديمة', false, true);
                    this.showToast(this.lang === 'ar'
                        ? '⚠️ كانت نسختك قديمة فرفض الخادم الحفظ؛ تمت إعادة تحميل أحدث حالة من الخادم. أعد تطبيق تغييرك إن لزم.'
                        : '⚠️ Your copy was stale and the server rejected the save; the latest server state was reloaded. Re-apply your change if needed.');
                    return;
                }
                const ackVersion = (typeof body.version === 'number') ? body.version
                    : (typeof body.state?.version === 'number' ? body.state.version : null);
                if (res.status === 503 && body.saved === false) {
                    if (ackVersion !== null && (this.serverVersion === null || ackVersion > this.serverVersion)) {
                        this.serverVersion = ackVersion;
                    }
                    this.showToast(this.lang === 'ar'
                        ? '⚠️ حُفظت البيانات في ذاكرة الخادم ولم تُكتب في قاعدة البيانات بعد؛ ستُعاد المحاولة تلقائيًا عند عودة الاتصال.'
                        : '⚠️ Saved in server memory but not yet written to the database; it will retry automatically when the connection returns.');
                    return;
                }
                if (res.ok && ackVersion !== null &&
                    (this.serverVersion === null || ackVersion > this.serverVersion)) {
                    this.serverVersion = ackVersion;
                }
            }).catch(e => console.warn('[SDI Realtime] REST sync error:', e))
              .finally(() => this.finishSyncInFlight());
        }
    }

    finishSyncInFlight() {
        clearTimeout(this.syncAckTimer);
        this.syncAckTimer = null;
        if (!this.syncInFlight && !this.pendingSync) return;
        this.syncInFlight = false;
        if (this.pendingSync) {
            const next = this.pendingSync;
            this.pendingSync = null;
            this.sendSyncPayload(next.payload, next.action);
        }
    }

    listenToStorageEvents() {
        window.addEventListener('storage', (e) => {
            if (e.key === 'sdi_instructors_custom' && e.newValue) {
                try {
                    const parsed = JSON.parse(e.newValue);
                    if (Array.isArray(parsed)) {
                        this.instructors = parsed;
                        this.refresh();
                    }
                } catch (err) {}
            }
        });
    }

    showNetworkShareModal() {
        this.updateNetworkModalUrls();
        this.showModal(document.getElementById('network-share-modal'));
    }

    closeNetworkShareModal() {
        this.hideModal(document.getElementById('network-share-modal'));
    }

    updateNetworkModalUrls() {
        const localInput = document.getElementById('share-local-url');
        const netInput = document.getElementById('share-network-url');

        const currentPort = window.location.port || '5173';
        if (localInput) {
            localInput.value = `http://localhost:${currentPort}`;
        }
        if (netInput) {
            const ip = (this.serverLocalIps && this.serverLocalIps.length > 0) ? this.serverLocalIps[0] : '192.168.0.121';
            netInput.value = `http://${ip}:${currentPort}`;
        }
    }

    copyToClipboard(elementId) {
        const el = document.getElementById(elementId);
        if (!el) return;
        el.select();
        el.setSelectionRange(0, 99999);
        navigator.clipboard.writeText(el.value).then(() => {
            this.showToast(`✅ تم نسخ الرابط بنجاح: ${el.value}`);
        }).catch(() => {
            document.execCommand('copy');
            this.showToast(`✅ تم نسخ الرابط بنجاح!`);
        });
    }

    /* ================= حساب الإحصائيات الحية المعتمدة ================= */
    computeStats() {
        let totalCap = 0;
        let totalOcc = 0;
        let totalEmp = 0;

        const categories = {
            LMFM: { cap: 0, occ: 0, emp: 0, rate: 0 },
            LMFA: { cap: 0, occ: 0, emp: 0, rate: 0 },
            MC:   { cap: 0, occ: 0, emp: 0, rate: 0 },
            HT:   { cap: 0, occ: 0, emp: 0, rate: 0, grossCap: 0, deducted: 0 },
            HB:   { cap: 0, occ: 0, emp: 0, rate: 0, grossCap: 0, sharedBus: 0, fullCap: 0 },
            LB:   { cap: 0, occ: 0, emp: 0, rate: 0 }
        };

        const instructorStats = this.instructors.map(inst => {
            let occ = 0;
            let emp = 0;
            let cap = 0;
            let rate = "0.0";

            const isFlex = this.isFlexibleRole(inst);
            const isSup = this.isSupervisor(inst);
            const isAst = this.isAssistant(inst);

            if (isFlex) {
                // قاعدة مساعد المدرب والمشرف (Flexible Schedule - Assistant & Supervisor):
                // ليس لديه جدول تدريب نظامي (لا توجد أي حصص خالية تؤثر على الداشبورد أو معدلات الإشغال)
                // الحصص المشغولة = الحصص المسندة إليه فقط (تدريب حصتين -> 2 فقط، 3 حصص -> 3 فقط)
                // الحصص الخالية = 0 تماماً
                // السعة = عدد الحصص المشغولة المسندة
                // معدل الإشغال = 100.0% دائماً عند وجود حصص (أو 0.0% عند عدم وجود حصص)
                (inst.fullSchedule || []).forEach(s => {
                    if (s.sat === 'occupied') occ++;
                    if (s.sun === 'occupied') occ++;
                });
                cap = occ;
                emp = 0; // ممنوع احتساب أي حصص خالية للمساعد والمشرف
                rate = occ > 0 ? "100.0" : "0.0";
                inst.slotsRows = []; // تصفير تقرير الحصص الفارغة للمساعد والمشرف
            } else {
                const shiftSlots = this.getInstructorShiftSlots(inst);
                shiftSlots.forEach(s => {
                    if (s.sat === 'occupied') occ++; else if (s.sat === 'empty') emp++;
                    if (s.sun === 'occupied') occ++; else if (s.sun === 'empty') emp++;
                });
                cap = occ + emp;
                rate = cap > 0 ? ((occ / cap) * 100).toFixed(1) : "0.0";
            }

            inst.occupied = occ;
            inst.empty = emp;
            inst.capacity = cap;
            inst.rate = rate;

            totalCap += cap;
            totalOcc += occ;
            totalEmp += emp;

            // توزيع الحصص المشغولة على فئة كل حصة من كود دورتها، حتى
            // تظهر حصص مدرب مزدوج الفئة (HTFM + HBFM مثلاً) في تحليل
            // كل فئة. السعة والفارغة مشتركة لوردية واحدة فتُحسب مرة
            // واحدة تحت الفئة الأساسية دون مضاعفة.
            const courseCat = (course) => {
                const c = String(course || '').trim().toUpperCase();
                if (/^(HB|LB)/.test(c)) return 'HB';
                if (/^HT/.test(c)) return 'HT';
                if (/^MC/.test(c)) return 'MC';
                if (/^LMFA/.test(c)) return 'LMFA';
                if (/^LMFM/.test(c)) return 'LMFM';
                return null;
            };
            const occByCat = {};
            let occAttributed = 0;
            const scanSlots = isFlex ? (inst.fullSchedule || []) : this.getInstructorShiftSlots(inst);
            scanSlots.forEach(s => {
                [['sat', 'satDetails'], ['sun', 'sunDetails']].forEach(([day, det]) => {
                    if (s[day] === 'occupied') {
                        const cc = courseCat(s[det] && s[det].course);
                        if (cc && categories[cc]) { occByCat[cc] = (occByCat[cc] || 0) + 1; occAttributed++; }
                    }
                });
            });
            const catKey = (inst.category === 'LB') ? 'HB' : inst.category;
            const isHeavy = catKey === 'HT' || catKey === 'HB' || occByCat.HT || occByCat.HB;
            if (isHeavy && (catKey === 'HT' || catKey === 'HB')) {
                // سعة مشتركة 24 عبر مجموعتي الأيام: حصص الباص تُخصم من
                // سعة الشاحنة، والفارغة مرة واحدة، فلا مضاعفة ولا نسبة صفر
                const alloc = allocateHeavyCapacity(cap, emp, occByCat.HT || 0, occByCat.HB || 0);
                categories.HT.cap += alloc.HT.cap;
                categories.HT.emp += alloc.HT.emp;
                categories.HB.cap += alloc.HB.cap;
                categories.HB.emp += alloc.HB.emp;
                // تتبع لعرض سطر السعة: الإجمالية قبل الخصم والمخصوم منها
                const busOcc = Math.min(occByCat.HB || 0, Math.max(0, cap));
                if (busOcc > 0 && !(occByCat.HT > 0)) {
                    categories.HB.grossCap += cap;
                    categories.HB.fullCap += cap;
                } else {
                    categories.HT.grossCap += cap;
                    categories.HT.deducted += busOcc;
                    categories.HB.sharedBus += alloc.HB.cap;
                }
                inst.heavyCapacity = alloc;
                // ما لم يُنسب لفئة من كود دورة يبقى تحت الفئة الأساسية
                categories[catKey].occ += Math.max(0, occ - occAttributed);
            } else if (categories[catKey]) {
                categories[catKey].cap += cap;
                categories[catKey].emp += emp;
                categories[catKey].occ += Math.max(0, occ - occAttributed);
            }
            Object.entries(occByCat).forEach(([cc, n]) => { categories[cc].occ += n; });
            inst.categoryBreakdown = occByCat;
            const instCategories = [...new Set([...(Array.isArray(inst.categories) ? inst.categories : []), ...Object.keys(occByCat), catKey].filter(Boolean))];
            inst.categories = instCategories;

            return {
                id: inst.id,
                name: inst.shortName || inst.name,
                category: inst.category,
                categories: inst.categories,
                categoryBreakdown: inst.categoryBreakdown,
                categoryAr: (inst.categories || [inst.category]).map(c =>
                            c === 'LMFM' ? 'عادي (LMFM)' :
                            c === 'LMFA' ? 'أوتوماتيك (LMFA)' :
                            c === 'MC' ? 'دراجة (MC)' :
                            (c === 'HB' || c === 'LB') ? 'باص ثقيل (HBFM)' : 'شاحنة (HTFM)').join(' + '),
                shiftCode: inst.shiftCode,
                shiftName: inst.shiftName,
                isSupervisor: isSup,
                isAssistant: isAst,
                isFlexible: isFlex,
                cap,
                occ,
                emp,
                rate
            };
        });

        const overallRate = totalCap > 0 ? ((totalOcc / totalCap) * 100).toFixed(1) : "0.0";

        Object.keys(categories).forEach(k => {
            const c = categories[k];
            // فئة حصصها من مدرب مزدوج: سعتها المشتركة تحت فئته الأساسية،
            // فنسبتها على حصصها المشغولة نفسها لا صفراً مضللاً
            const effCap = Math.max(c.cap, c.occ);
            c.rate = effCap > 0 ? ((c.occ / effCap) * 100).toFixed(1) : "0.0";
        });

        const supervisorCount = this.instructors.filter(i => this.isSupervisor(i)).length;
        const assistantCount = this.instructors.filter(i => this.isAssistant(i)).length;
        const femaleCount = this.instructors.filter(i => i.gender === 'female' && !this.isFlexibleRole(i)).length;
        const maleCount = this.instructors.filter(i => !this.isFlexibleRole(i) && (i.gender === 'male' || !i.gender)).length;

        return {
            totalCap,
            totalOcc,
            totalEmp,
            overallRate,
            categories,
            instructorStats,
            supervisorCount,
            assistantCount,
            femaleCount,
            maleCount
        };
    }

    updateActiveFileBar() {
        const nameEl = document.getElementById('active-file-name');
        const timeEl = document.getElementById('active-file-time');
        if (nameEl) nameEl.innerText = this.activeFileName;
        if (timeEl) timeEl.innerText = this.activeFileTime;

        const dayNameEl = document.getElementById('active-dayplan-name');
        const dayTimeEl = document.getElementById('active-dayplan-time');
        if (dayNameEl) {
            dayNameEl.innerText = this.dayPlanFileName + (this.dayPlanData?.date ? ` (${this.dayPlanData.date})` : '');
        }
        if (dayTimeEl) dayTimeEl.innerText = this.dayPlanFileTime;

        const freeNameEl = document.getElementById('active-free-slots-name');
        const freeTimeEl = document.getElementById('active-free-slots-time');
        if (freeNameEl) freeNameEl.innerText = this.freeSlotsFileName;
        if (freeTimeEl) freeTimeEl.innerText = this.freeSlotsFileTime;
    }

    /* ================= تحديث وتصيير كافة التقارير ================= */
    refresh() {
        const stats = this.computeStats();
        this.renderReport1(stats);
        this.renderReport2();
        this.renderInteractiveEditor(stats);
        this.renderCodingManager();
        this.renderComparisonView();
        this.renderPredictedFreeView();
        this.updateActiveFileBar();
    }

    /* ================= 1. تصيير التقرير الأول: لوحة المؤشرات (صفحتان A4) ================= */
    renderReport1(stats) {
        const container = document.getElementById('report-1-container');
        if (!container) return;

        const isAr = this.lang === 'ar';

        // الصفحة 1: المؤشرات العامة وفئات التدريب
        let html = `
            <!-- Report 1 - Page 1 -->
            <div class="page" id="r1-page-1">
                <div class="page-content">
                    <div class="official-header sdi-official-header">
                        <div class="official-header-top-bar">
                            <img src="assets/sdi-logo.png" alt="SDI Logo" class="official-header-logo" width="126" height="42" loading="lazy" decoding="async">
                        </div>
                        <div class="sdi-header-text-wrap">
                            <h1 class="header-main-title">${this.t('r1Title')}</h1>
                            <p class="header-sub-title">${this.t('r1Sub')}</p>
                        </div>
                    </div>

                    <div class="section-title">${this.t('r1KpiSection')}</div>
                    <div class="kpi-row-grid">
                        <div class="kpi-stat-card">
                            <div class="kpi-stat-title">${this.t('r1KpiCap')}</div>
                            <div class="kpi-stat-number text-blue">${this.escapeHtml(stats.totalCap)}</div>
                            <div class="kpi-stat-sub">${this.t('r1KpiCapSub')}</div>
                        </div>
                        <div class="kpi-stat-card">
                            <div class="kpi-stat-title">${this.t('r1KpiOcc')}</div>
                            <div class="kpi-stat-number text-orange">${this.escapeHtml(stats.totalOcc)}</div>
                            <div class="kpi-stat-sub">${this.t('r1KpiOccSub')}</div>
                        </div>
                        <div class="kpi-stat-card">
                            <div class="kpi-stat-title">${this.t('r1KpiEmp')}</div>
                            <div class="kpi-stat-number text-green">${this.escapeHtml(stats.totalEmp)}</div>
                            <div class="kpi-stat-sub">${this.t('r1KpiEmpSub')}</div>
                        </div>
                        <div class="kpi-stat-card">
                            <div class="kpi-stat-title">${this.t('r1KpiRate')}</div>
                            <div class="kpi-stat-number text-navy">${this.escapeHtml(stats.overallRate)}%</div>
                            <div class="kpi-stat-sub">${this.t('r1KpiRateSub')}</div>
                        </div>
                    </div>

                    <!-- شريط توزيع الكادر التدريبي والمساعدين والمشرفين (Staff & Flexible KPI Bar) -->
                    <div style="display:flex; justify-content:space-between; align-items:center; background:var(--bg-muted); border:1px solid var(--border-color); border-radius:8px; padding:10px 16px; margin: 16px 0 20px 0; flex-wrap:wrap; gap:10px;">
                        <div style="font-size:12px; color:var(--text-secondary); font-weight:600;">
                            👥 <strong>${this.escapeHtml(isAr ? 'الكادر التدريبي المعتمد:' : 'Training Staff:')}</strong> ${this.escapeHtml(this.instructors.length)} ${this.escapeHtml(isAr ? 'إجمالي' : 'Total')} | 👨 ${this.escapeHtml(stats.maleCount || 0)} ${this.escapeHtml(isAr ? 'مدربين' : 'Instructors')} | 👩 ${this.escapeHtml(stats.femaleCount || 0)} ${this.escapeHtml(isAr ? 'مدربات' : 'Female Instructors')}
                        </div>
                        <div style="display:flex; gap:8px; flex-wrap:wrap;">
                            ${stats.assistantCount > 0 ? `
                            <div style="font-size:12px; color:#065f46; background:#d1fae5; border:1px solid #a7f3d0; padding:4px 10px; border-radius:6px; font-weight:700;">
                                🤝 <strong>${isAr ? 'مساعد مدرب:' : 'Assistant:'}</strong> ${stats.assistantCount} | ${isAr ? 'جدول مرن (الحصص المسجلة فقط)' : 'Flexible (Recorded only)'}
                            </div>` : ''}
                            <div style="font-size:12px; color:#92400e; background:#fef3c7; border:1px solid #fde68a; padding:4px 10px; border-radius:6px; font-weight:700;">
                                👔 <strong>${this.escapeHtml(isAr ? 'المشرفون:' : 'Supervisors:')}</strong> ${this.escapeHtml(stats.supervisorCount || 0)} ${this.escapeHtml(isAr ? 'مشرف' : 'Supervisors')} | ${this.escapeHtml(isAr ? 'جدول مرن (صفر فارغة)' : 'Flexible (0 empty)')}
                            </div>
                        </div>
                    </div>

                    <div class="section-title" style="margin-top: 25px;">${this.t('r1CatSection')}</div>
                    <div class="cat-kpi-grid">
                        <!-- LMFM -->
                        <div class="cat-kpi-card">
                            <div class="cat-kpi-card-header">${this.t('catLMFM')}</div>
                            <div class="cat-kpi-card-body">
                                <div class="cat-kpi-stat">
                                    <div class="cat-kpi-val text-orange">${this.escapeHtml(stats.categories.LMFM ? stats.categories.LMFM.occ : 0)}</div>
                                    <div class="cat-kpi-lbl">${this.escapeHtml(isAr ? 'مشغولة' : 'Occupied')}</div>
                                </div>
                                <div class="cat-kpi-stat">
                                    <div class="cat-kpi-val text-green">${this.escapeHtml(stats.categories.LMFM ? stats.categories.LMFM.emp : 0)}</div>
                                    <div class="cat-kpi-lbl">${this.escapeHtml(isAr ? 'فارغة' : 'Empty')}</div>
                                </div>
                                <div class="cat-kpi-stat">
                                    <div class="cat-kpi-val text-orange">${this.escapeHtml(stats.categories.LMFM ? stats.categories.LMFM.rate : 0)}%</div>
                                    <div class="cat-kpi-lbl">${this.escapeHtml(isAr ? 'نسبة الإشغال' : 'Occupancy Rate')}</div>
                                </div>
                            </div>
                        </div>

                        <!-- LMFA -->
                        <div class="cat-kpi-card">
                            <div class="cat-kpi-card-header">${this.t('catLMFA')}</div>
                            <div class="cat-kpi-card-body">
                                <div class="cat-kpi-stat">
                                    <div class="cat-kpi-val text-orange">${this.escapeHtml(stats.categories.LMFA ? stats.categories.LMFA.occ : 0)}</div>
                                    <div class="cat-kpi-lbl">${this.escapeHtml(isAr ? 'مشغولة' : 'Occupied')}</div>
                                </div>
                                <div class="cat-kpi-stat">
                                    <div class="cat-kpi-val text-green">${this.escapeHtml(stats.categories.LMFA ? stats.categories.LMFA.emp : 0)}</div>
                                    <div class="cat-kpi-lbl">${this.escapeHtml(isAr ? 'فارغة' : 'Empty')}</div>
                                </div>
                                <div class="cat-kpi-stat">
                                    <div class="cat-kpi-val text-orange">${this.escapeHtml(stats.categories.LMFA ? stats.categories.LMFA.rate : 0)}%</div>
                                    <div class="cat-kpi-lbl">${this.escapeHtml(isAr ? 'نسبة الإشغال' : 'Occupancy Rate')}</div>
                                </div>
                            </div>
                        </div>

                        <!-- MC -->
                        <div class="cat-kpi-card">
                            <div class="cat-kpi-card-header">${this.t('catMC')}</div>
                            <div class="cat-kpi-card-body">
                                <div class="cat-kpi-stat">
                                    <div class="cat-kpi-val text-orange">${this.escapeHtml(stats.categories.MC ? stats.categories.MC.occ : 0)}</div>
                                    <div class="cat-kpi-lbl">${this.escapeHtml(isAr ? 'مشغولة' : 'Occupied')}</div>
                                </div>
                                <div class="cat-kpi-stat">
                                    <div class="cat-kpi-val text-green">${this.escapeHtml(stats.categories.MC ? stats.categories.MC.emp : 0)}</div>
                                    <div class="cat-kpi-lbl">${this.escapeHtml(isAr ? 'فارغة' : 'Empty')}</div>
                                </div>
                                <div class="cat-kpi-stat">
                                    <div class="cat-kpi-val text-orange">${this.escapeHtml(stats.categories.MC ? stats.categories.MC.rate : 0)}%</div>
                                    <div class="cat-kpi-lbl">${this.escapeHtml(isAr ? 'نسبة الإشغال' : 'Occupancy Rate')}</div>
                                </div>
                            </div>
                        </div>

                        <!-- HT -->
                        <div class="cat-kpi-card">
                            <div class="cat-kpi-card-header">${this.t('catHT')}</div>
                            <div class="cat-kpi-card-body">
                                <div class="cat-kpi-stat">
                                    <div class="cat-kpi-val text-orange">${this.escapeHtml(stats.categories.HT ? stats.categories.HT.occ : 0)}</div>
                                    <div class="cat-kpi-lbl">${this.escapeHtml(isAr ? 'مشغولة' : 'Occupied')}</div>
                                </div>
                                <div class="cat-kpi-stat">
                                    <div class="cat-kpi-val text-green">${this.escapeHtml(stats.categories.HT ? stats.categories.HT.emp : 0)}</div>
                                    <div class="cat-kpi-lbl">${this.escapeHtml(isAr ? 'فارغة' : 'Empty')}</div>
                                </div>
                                <div class="cat-kpi-stat">
                                    <div class="cat-kpi-val text-orange">${this.escapeHtml(stats.categories.HT ? stats.categories.HT.rate : 0)}%</div>
                                    <div class="cat-kpi-lbl">${this.escapeHtml(isAr ? 'نسبة الإشغال' : 'Occupancy Rate')}</div>
                                </div>
                            </div>
                            <div class="cat-kpi-capacity-note" data-capacity-note="HT">${this.escapeHtml(heavyCapacityNote('HT', stats.categories.HT, isAr))}</div>
                        </div>

                        <!-- HB / LB (Heavy Bus) -->
                        <div class="cat-kpi-card">
                            <div class="cat-kpi-card-header">${this.t('catHB') || this.t('catLB')}</div>
                            <div class="cat-kpi-card-body">
                                <div class="cat-kpi-stat">
                                    <div class="cat-kpi-val text-orange">${this.escapeHtml(stats.categories.HB ? stats.categories.HB.occ : 0)}</div>
                                    <div class="cat-kpi-lbl">${this.escapeHtml(isAr ? 'مشغولة' : 'Occupied')}</div>
                                </div>
                                <div class="cat-kpi-stat">
                                    <div class="cat-kpi-val text-green">${this.escapeHtml(stats.categories.HB ? stats.categories.HB.emp : 0)}</div>
                                    <div class="cat-kpi-lbl">${this.escapeHtml(isAr ? 'فارغة' : 'Empty')}</div>
                                </div>
                                <div class="cat-kpi-stat">
                                    <div class="cat-kpi-val text-orange">${this.escapeHtml(stats.categories.HB ? stats.categories.HB.rate : 0)}%</div>
                                    <div class="cat-kpi-lbl">${this.escapeHtml(isAr ? 'نسبة الإشغال' : 'Occupancy Rate')}</div>
                                </div>
                            </div>
                            <div class="cat-kpi-capacity-note" data-capacity-note="HB">${this.escapeHtml(heavyCapacityNote('HB', stats.categories.HB, isAr))}</div>
                        </div>
                    </div>
                </div>
                <footer class="page-footer">
                    <span>${this.t('r1Page1Footer')}</span>
                    <span>${this.escapeHtml(isAr ? 'الصفحة 1' : 'Page 1')}</span>
                </footer>
            </div>

            <!-- Report 1 - Page 2 -->
            <div class="page" id="r1-page-2">
                <div class="page-content">
                    <h2 style="text-align: center; font-size: 16pt; font-weight: 800; color: #0c1e42; margin-bottom: 20px;">
                        ${this.t('r1PerfSection')}
                    </h2>
                    <table class="instructors-perf-table">
                        <thead>
                            <tr>
                                <th style="width: 25%;">${this.escapeHtml(isAr ? 'اسم المدرب' : 'Instructor Name')}</th>
                                <th style="width: 20%;">${this.escapeHtml(isAr ? 'الفئة والفترة' : 'Category & Shift')}</th>
                                <th style="width: 12%;">${this.escapeHtml(isAr ? 'السعة الكلية' : 'Total Capacity')}</th>
                                <th style="width: 12%;">${this.escapeHtml(isAr ? 'مشغولة' : 'Occupied')}</th>
                                <th style="width: 12%;">${this.escapeHtml(isAr ? 'فارغة' : 'Empty')}</th>
                                <th style="width: 19%;">${this.escapeHtml(isAr ? 'معدل الإشغال' : 'Occupancy Rate')}</th>
                            </tr>
                        </thead>
                        <tbody>
        `;

        if (stats.instructorStats.length === 0) {
            html += `
                <tr>
                    <td colspan="6" style="text-align: center; padding: 30px 15px; color:var(--text-muted); font-size: 13.5px;">
                        ${this.escapeHtml(isAr 
                            ? '✨ تم تصفير البيانات بنجاح (0 مدربين) - يرجى رفع ملف التدريب أو تسجيل مدرب جديد من التبويب الرابع.' 
                            : '✨ Data zeroed out successfully (0 instructors) - Please upload a schedule file or register an instructor.')}
                    </td>
                </tr>
            `;
        } else {
            stats.instructorStats.forEach(inst => {
                const catText = isAr 
                    ? inst.categoryAr 
                    : (inst.category === 'LMFM' ? 'Manual (LMFM)' : (inst.category === 'LMFA' ? 'Auto (LMFA)' : (inst.category === 'MC' ? 'Motorcycle (MC)' : ((inst.category === 'HB' || inst.category === 'LB') ? 'Heavy Bus (HBFM)' : 'Heavy Truck (HTFM)'))));

                let shiftCodeBadge = '';
                if (inst.isAssistant) {
                    shiftCodeBadge = `<span style="font-size: 10px; background: #d1fae5; color: #065f46; border: 1px solid #a7f3d0; padding: 2px 6px; border-radius: 4px; ${isAr ? 'margin-right: 6px;' : 'margin-left: 6px;'} font-weight: 800;">🤝 ${this.escapeHtml(isAr ? 'مساعد مدرب (مرن)' : 'Assistant')}</span>`;
                } else if (inst.isSupervisor) {
                    shiftCodeBadge = `<span style="font-size: 10px; background: #fef3c7; color:#92400e; border: 1px solid #fde68a; padding: 2px 6px; border-radius: 4px; ${isAr ? 'margin-right: 6px;' : 'margin-left: 6px;'} font-weight: 800;">👔 ${this.escapeHtml(isAr ? 'مشرف (مرن)' : 'Supervisor')}</span>`;
                } else {
                    shiftCodeBadge = `<span style="font-size: 10px; background: #eff3fa; color: #09296b; padding: 2px 6px; border-radius: 4px; ${isAr ? 'margin-right: 6px;' : 'margin-left: 6px;'} font-weight: 800;">${this.escapeHtml(inst.shiftCode)}</span>`;
                }

                html += `
                    <tr>
                        <td style="font-weight: 700; ${isAr ? 'text-align: right; padding-right: 15px;' : 'text-align: left; padding-left: 15px;'}">
                            ${this.escapeHtml(inst.name)}
                            ${shiftCodeBadge}
                        </td>
                        <td>${this.escapeHtml(catText)}</td>
                        <td>${this.escapeHtml(inst.cap)}</td>
                        <td style="font-weight: 700; color:var(--text-orange-accent);">${this.escapeHtml(inst.occ)}</td>
                        <td style="font-weight: 700; color:var(--text-success);">${this.escapeHtml(inst.emp)}</td>
                        <td>
                            <div class="progress-cell-wrapper">
                                <span style="font-weight: 800; min-width: 45px; ${isAr ? 'text-align: left;' : 'text-align: right;'}">${this.escapeHtml(inst.rate)}%</span>
                                <div class="perf-bar-track">
                                    <div class="perf-bar-fill" style="width: ${this.escapeHtml(inst.rate)}%;"></div>
                                </div>
                            </div>
                        </td>
                    </tr>
                `;
            });
        }

        html += `
                        </tbody>
                    </table>
                </div>
                <footer class="page-footer">
                    <span>${this.t('r1Page2Footer')}</span>
                    <span>${this.escapeHtml(isAr ? 'الصفحة 2' : 'Page 2')}</span>
                </footer>
            </div>
        `;

        container.innerHTML = html;
    }

    /* ================= 2. تصيير التقرير الثاني: تفاصيل الحصص الفارغة المعتمدة ================= */
    renderReport2() {
        const container = document.getElementById('report-2-container');
        if (!container) return;

        const totalInsts = this.instructors.length;
        const isAr = this.lang === 'ar';

        // حالة التصفير الشامل: لا يوجد مدربين
        if (totalInsts === 0) {
            const tabR2Btn = document.getElementById('tab-btn-r2');
            if (tabR2Btn) tabR2Btn.innerHTML = `<span>🗓️</span> 2. ${this.t('tabReport2')} (0 ${this.t('pagesText')})`;

            container.innerHTML = `
                <div class="page" id="r2-page-empty">
                    <div class="page-content" style="text-align: center; padding: 80px 20px;">
                        <div style="font-size: 48px; margin-bottom: 14px;">🗓️</div>
                        <h2 style="color: #0c1e42; margin-bottom: 8px; font-size: 18px;">${this.t('r2EmptyStateTitle')}</h2>
                        <p style="color:var(--text-muted); font-size: 13.5px; max-width: 450px; margin: 0 auto 20px auto; line-height: 1.6;">
                            ${this.t('r2EmptyStateDesc')}
                        </p>
                        <button class="btn btn-primary" data-action="upload-availability">
                            <span>📤</span> ${this.t('btnUploadFile')}
                        </button>
                    </div>
                </div>
            `;
            return;
        }

        // حساب عدد الصفحات ديناميكياً بناءً على عدد المدربين (مدربان في كل صفحة كحد أقصى)
        const maxPage = Math.max(1, Math.ceil(totalInsts / 2));

        // ضبط رقم صفحة التقرير لكل مدرب
        this.instructors.forEach((inst, idx) => {
            inst.reportPage = Math.floor(idx / 2) + 1;
        });

        // تحديث نص التبويب الرئيسي
        const tabR2Btn = document.getElementById('tab-btn-r2');
        if (tabR2Btn) {
            const pageTxt = (maxPage === 1) ? this.t('pageOneText') : `${this.escapeHtml(maxPage)} ${this.t('pagesText')}`;
            tabR2Btn.innerHTML = `<span>🗓️</span> 2. ${this.t('tabReport2')} (${this.escapeHtml(pageTxt)})`;
        }

        const pagesMap = {};
        for (let p = 1; p <= maxPage; p++) {
            pagesMap[p] = this.instructors.filter(i => (i.reportPage || 1) === p);
        }

        let html = '';

        for (let pageNum = 1; pageNum <= maxPage; pageNum++) {
            const pageInstructors = pagesMap[pageNum] || [];
            if (pageInstructors.length === 0) continue;

            html += `
                <!-- Report 2 - Page ${this.escapeHtml(pageNum)} -->
                <div class="page" id="r2-page-${this.escapeHtml(pageNum)}">
                    <div class="page-content">
            `;

            // الصفحة الأولى تحتوي على الترويسة الزرقاء الداكنة الرسمية مع الشعار
            if (pageNum === 1) {
                const singleNote = (totalInsts === 1) ? ` (${this.escapeHtml(isAr ? 'جدول تدريبي فردي: ' : 'Single Schedule: ')}${this.escapeHtml(this.instructors[0].name)})` : '';
                html += `
                    <div class="official-header sdi-official-header" style="margin-bottom: 20px;">
                        <div class="official-header-top-bar">
                            <img src="assets/sdi-logo.png" alt="SDI Logo" class="official-header-logo" width="126" height="42" loading="lazy" decoding="async">
                            <div class="official-header-badge">
                                <span class="header-badge-dot"></span>
                                <span>${this.escapeHtml(isAr ? 'تقرير الحصص الفارغة' : 'Empty Slots Report')}</span>
                            </div>
                        </div>
                        <div class="sdi-header-text-wrap">
                            <h1 class="header-main-title">${this.t('r2Title')}</h1>
                            <p class="header-sub-title">${this.t('r2Sub')}${singleNote}</p>
                        </div>
                    </div>
                `;
            }

            pageInstructors.forEach(inst => {
                const noteHtml = inst.note ? ` | <span style="color:var(--text-orange-accent); font-weight: bold;">${this.escapeHtml(inst.note)}</span>` : '';
                const instLabel = isAr ? 'المدرب:' : 'Instructor:';
                const codeLabel = isAr ? 'كود:' : 'Code:';
                const vehicleLabel = isAr ? 'المركبة:' : 'Vehicle:';
                const rangeLabel = isAr ? 'النطاق:' : 'Range:';
                const toLabel = isAr ? 'إلى' : 'to';

                html += `
                    <div class="instructor-slots-card">
                        <div class="inst-card-title-row">
                            <span class="inst-card-title">${this.escapeHtml(instLabel)} ${this.escapeHtml(inst.name)} (${this.escapeHtml(inst.id)})</span>
                            <span style="font-size: 11px; background: #eff3fa; color: #09296b; padding: 2px 8px; border-radius: 4px; font-weight: bold; ${isAr ? 'margin-right: 8px;' : 'margin-left: 8px;'}">
                                ${this.escapeHtml(codeLabel)} ${this.escapeHtml(inst.shiftCode)} (${this.escapeHtml(inst.shiftName)})
                            </span>
                        </div>
                        <div class="inst-card-meta">
                            ${this.escapeHtml(vehicleLabel)} ${this.escapeHtml(inst.vehicleType)} | ${this.escapeHtml(rangeLabel)} ${this.escapeHtml(inst.minSlot)} ${this.escapeHtml(toLabel)} ${this.escapeHtml(inst.maxSlot)}${noteHtml}
                        </div>
                `;

                const isSup = !!(inst.isSupervisor || inst.shift === 'SUP');
                if (isSup || !inst.slotsRows || inst.slotsRows.length === 0) {
                    html += `
                        <div style="text-align: center; padding: 20px 14px; margin-top: 10px; color:var(--text-success); background: var(--bg-muted); border: 1px solid #bbf7d0; border-radius: 6px; font-weight: bold; font-size: 13px;">
                            👔 ${this.escapeHtml(isAr ? 'مشرف / سوبرفايزر (Supervisor) - لا توجد حصص فارغة (جميع الحصص المسندة مشغولة بنسبة إشغال 100%)' : 'Supervisor - No empty slots (Assigned sessions only with 100% occupancy)')}
                        </div>
                    </div>
                    `;
                } else {
                    html += `
                        <table class="slots-table">
                            <thead>
                                <tr>
                                    <th style="width: 25%;">${this.escapeHtml(isAr ? 'رقم الحصة' : 'Slot No.')}</th>
                                    <th style="width: 37.5%;">${this.t('thSatDays')}</th>
                                    <th style="width: 37.5%;">${this.t('thSunDays')}</th>
                                </tr>
                            </thead>
                            <tbody>
                    `;

                    inst.slotsRows.forEach(row => {
                        const slotNum = parseInt(row.slotDisplay.replace(/\D/g, ''), 10);
                        const fullSlot = inst.fullSchedule?.find(s => s.slot === slotNum);
                        const satIsFixed = fullSlot?.satDetails?.isFixed;
                        const sunIsFixed = fullSlot?.sunDetails?.isFixed;

                        let satBadge;
                        if (row.sat === 'مشغولة' || row.sat === 'occupied') {
                            satBadge = satIsFixed 
                                ? `<span class="badge-status occupied" style="background: linear-gradient(135deg, #c2410c, #c2410c); color: white; font-weight:800; border:none;" title="حصة مثبتة يدوياً بالخطة">🔒 ${this.t('badgeOccupied')} - Fixed</span>`
                                : `<span class="badge-status occupied">${this.t('badgeOccupied')}</span>`;
                        } else {
                            satBadge = `<span class="badge-status empty">${this.t('badgeEmpty')}</span>`;
                        }

                        let sunBadge;
                        if (row.sun === 'مشغولة' || row.sun === 'occupied') {
                            sunBadge = sunIsFixed 
                                ? `<span class="badge-status occupied" style="background: linear-gradient(135deg, #c2410c, #c2410c); color: white; font-weight:800; border:none;" title="حصة مثبتة يدوياً بالخطة">🔒 ${this.t('badgeOccupied')} - Fixed</span>`
                                : `<span class="badge-status occupied">${this.t('badgeOccupied')}</span>`;
                        } else {
                            sunBadge = `<span class="badge-status empty">${this.t('badgeEmpty')}</span>`;
                        }

                        const slotTitleText = row.slotDisplay.replace('حصة', this.t('slotTitle'));

                        html += `
                            <tr>
                                <td><strong>${this.escapeHtml(slotTitleText)}</strong></td>
                                <td>${satBadge}</td>
                                <td>${sunBadge}</td>
                            </tr>
                        `;
                    });

                    html += `
                            </tbody>
                        </table>
                    </div>
                    `;
                }
            });

            html += `
                    </div>
                    <footer class="page-footer">
                        <span>${this.t('r2PageFooter')}</span>
                        <span>${isAr ? `الصفحة ${pageNum} من ${maxPage}` : `Page ${pageNum} of ${maxPage}`}</span>
                    </footer>
                </div>
            `;
        }

        container.innerHTML = html;
    }

    /* ================= 3. المحرر التفاعلي لجدول الحصص وفترات العمل (Zero Scrollbars) ================= */
    /* ================= استخراج المدربين المسجلين خلال الفترة المحددة ================= */
    getFilteredInstructors() {
        if (this.activePeriodFilter === 'morning') {
            return this.instructors.filter(i => i.shift === 'S1' || i.shift === 'FIX' || (i.category === 'MC' && i.shift !== 'S2'));
        } else if (this.activePeriodFilter === 'evening') {
            return this.instructors.filter(i => i.shift === 'S2');
        }
        return this.instructors;
    }

    /* ================= استخراج الحصص التابعة للوردية المسجلة للمدرب فقط (منع ظهور الـ 20 حصة) ================= */
    getInstructorShiftSlots(inst) {
        if (this.isFlexibleRole(inst)) {
            // مساعد المدرب والمشرف: ليس لديه جدول تدريب ثابت، بل يتم استخراج الحصص المسندة إليه فقط بدون أي حصص خالية
            return (inst.fullSchedule || []).filter(s => s.sat === 'occupied' || s.sun === 'occupied');
        }

        let min = 1;
        let max = 10;
        const isFem = (inst.gender === 'female');

        if (inst.category === 'MC') {
            if (inst.shift === 'S1') {
                min = 1;
                max = 13;
            } else if (inst.shift === 'S2') {
                min = 14;
                max = 26;
            } else {
                min = inst.minSlot || 6;
                max = inst.maxSlot || 17;
            }
        } else if (inst.category === 'HT' || inst.category === 'HB' || inst.category === 'LB') {
            if (inst.shift === 'S2') {
                min = 13;
                max = 24;
            } else {
                min = 1;
                max = 12;
            }
        } else {
            // المركبات الخفيفة (عادي وأوتوماتيك):
            // السيدات: 9 حصص يومياً (1-9 صباحاً، 11-19 مساءً | سعة 18)
            // الذكور: 10 حصص يومياً (1-10 صباحاً، 11-20 مساءً | سعة 20)
            if (isFem) {
                if (inst.shift === 'S2') {
                    min = 11;
                    max = 19;
                } else {
                    min = 1;
                    max = 9;
                }
            } else {
                if (inst.shift === 'S2') {
                    min = 11;
                    max = 20;
                } else {
                    min = 1;
                    max = 10;
                }
            }
        }

        // إرجاع الحصص المسجلة لفترة عمل المدرب المعتمدة فقط
        const scheduleList = Array.isArray(inst.fullSchedule) ? inst.fullSchedule : [];
        return scheduleList.filter(s => s.slot >= min && s.slot <= max);
    }

    /* ================= 3. المحرر التفاعلي لجدول الحصص وفترات العمل (Zero Scrollbars) ================= */
    renderInteractiveEditor(stats) {
        const container = document.getElementById('interactive-editor-container');
        if (!container) return;

        const totalInsts = this.instructors.length;
        const periodInstructors = this.getFilteredInstructors();
        const isAr = this.lang === 'ar';

        // حساب عدد المدربين في كل فترة لعرضها على أزرار التصفية
        const morningCount = this.instructors.filter(i => i.shift === 'S1' || i.category === 'MC').length;
        const eveningCount = this.instructors.filter(i => i.shift === 'S2').length;

        // 1. شريط اختيار المدرب السريع (Pill Selector) محدد بالمدربين المسجلين في الفترة المختارة
        let pillsHtml = '';
        if (totalInsts === 1) {
            const singleInst = this.instructors[0];
            const icon = singleInst.category === 'MC' ? '🏍️' : (singleInst.category === 'HT' ? '🚛' : '🚗');
            pillsHtml = `
                <div class="inst-selector-bar" style="justify-content: space-between; align-items: center;">
                    <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap;">
                        <span style="font-weight: 800; font-size: 13.5px; color: var(--text-main);">
                            ${this.escapeHtml(icon)} ${this.escapeHtml(isAr ? 'المدرب:' : 'Instructor:')} <strong>${this.escapeHtml(singleInst.name)}</strong> (#${this.escapeHtml(singleInst.id)})
                        </span>
                        <span style="background: #eff3fa; color: #09296b; font-size: 11px; padding: 2px 8px; border-radius: 4px; font-weight: 800;">
                            ${this.escapeHtml(singleInst.shiftCode)} - ${this.escapeHtml(singleInst.vehicleType)}
                        </span>
                        <span class="single-inst-banner">
                            <span>📄</span> ${this.escapeHtml(isAr ? 'جدول تدريبي فردي (تم تحليل ملف لمدرب واحد بنجاح)' : 'Single Instructor Schedule (Successfully parsed)')}
                        </span>
                    </div>
                    <button class="btn btn-outline btn-sm" data-action="open-instructor-edit" data-inst-id="${this.escapeHtml(singleInst.id)}" title="تعديل وتكويد بيانات المدرب">
                        ${this.t('btnEditCoding')}
                    </button>
                </div>
            `;
        } else {
            const periodLabel = this.activePeriodFilter === 'morning' 
                ? (isAr ? 'مدربو الصباحي' : 'Morning') 
                : (this.activePeriodFilter === 'evening' ? (isAr ? 'مدربو المسائي' : 'Evening') : (isAr ? 'جميع المدربين' : 'All'));

            pillsHtml = `
                <div class="inst-selector-bar">
                    <span style="font-weight: 800; font-size: 12.5px; color: var(--text-main); ${isAr ? 'margin-left: 6px;' : 'margin-right: 6px;'} display: flex; align-items: center;">
                        👤 ${this.t('selectInstructorLabel')} (${this.escapeHtml(periodLabel)} - ${this.escapeHtml(periodInstructors.length)}):
                    </span>
            `;

            if (periodInstructors.length === 0) {
                pillsHtml += `<span style="font-size: 12px; color:var(--text-muted); padding: 4px 8px;">${this.t('noInstructorsInPeriod')}</span>`;
            } else {
                periodInstructors.forEach(inst => {
                    const isActive = (this.selectedInstId === inst.id);
                    const icon = inst.category === 'MC' ? '🏍️' : (inst.category === 'HT' ? '🚛' : '🚗');
                    pillsHtml += `
                        <button class="inst-pill ${this.escapeHtml(isActive ? 'active' : '')}" data-action="select-instructor" data-inst-id="${this.escapeHtml(inst.id)}">
                            <span>${this.escapeHtml(icon)}</span>
                            <span>${this.escapeHtml(inst.shortName || inst.name)}</span>
                            ${inst.isAutoAdded ? `<span style="font-size: 10px; color:var(--text-orange-accent);" title="${this.t('badgeAutoAddedTitle')}">⚡</span>` : ''}
                            <span class="inst-pill-code">${this.escapeHtml(inst.shiftCode)}</span>
                        </button>
                    `;
                });
            }

            const isAllActive = (this.selectedInstId === 'all');
            const allBtnText = this.activePeriodFilter === 'morning' 
                ? `👥 ${this.t('allMorningPill')} (${this.escapeHtml(periodInstructors.length)})` 
                : (this.activePeriodFilter === 'evening' ? `👥 ${this.t('allEveningPill')} (${this.escapeHtml(periodInstructors.length)})` : `👥 ${this.t('allInstructorsPill')} (${this.escapeHtml(this.instructors.length)})`);

            pillsHtml += `
                    <button class="inst-pill ${this.escapeHtml(isAllActive ? 'active' : '')}" data-action="select-instructor" data-inst-id="all" style="${isAr ? 'margin-right: auto;' : 'margin-left: auto;'}">
                        <span>👥</span>
                        <span>${this.escapeHtml(allBtnText)}</span>
                    </button>
                </div>
            `;
        }

        // دالة مساعدة لتوليد جدول الحصص مقسم الأعمدة حسب الأيام
        const renderDaysTable = (slotsList, instId, category, instObj = null) => {
            const effectiveCategory = category || instObj?.category || 'LMFM';
            let rowsHtml = '';
            slotsList.forEach(slotItem => {
                let slotTimeStr = "";
                if (effectiveCategory === 'MC') {
                    const tObj = (typeof MC_TIME_SLOTS !== 'undefined' ? MC_TIME_SLOTS : []).find(t => t.id === slotItem.slot);
                    slotTimeStr = tObj ? tObj.time : "";
                } else if (effectiveCategory === 'HT') {
                    const tObj = (typeof HT_TIME_SLOTS !== 'undefined' ? HT_TIME_SLOTS : []).find(t => t.id === slotItem.slot);
                    slotTimeStr = tObj ? tObj.time : "";
                } else {
                    const tObj = (typeof LM_TIME_SLOTS !== 'undefined' ? LM_TIME_SLOTS : []).find(t => t.id === slotItem.slot);
                    slotTimeStr = tObj ? tObj.time : "";
                }

                const isSatOcc = slotItem.sat === 'occupied';
                const isSunOcc = slotItem.sun === 'occupied';

                const renderSlotCell = (dayGroup) => {
                    const isOcc = slotItem[dayGroup] === 'occupied';
                    let details = (dayGroup === 'sat') ? (slotItem.satDetails || {}) : (slotItem.sunDetails || {});

                    // فحص وجود الحصة في خطة اليوم
                    let planSession = null;
                    if (this.dayPlanData && Array.isArray(this.dayPlanData.instructors)) {
                        const pInst = this.dayPlanData.instructors.find(pi => String(pi.instructorId).trim() === String(instId).trim());
                        if (pInst && Array.isArray(pInst.sessions)) {
                            const pDate = pInst.date || this.dayPlanData.date;
                            const pDayKey = (this.comparisonDayKey === 'auto') ? SDIComparisonEngine.detectDayKeyFromDate(pDate) : this.comparisonDayKey;
                            if (dayGroup === pDayKey) {
                                planSession = pInst.sessions.find(ps => ps.slot === slotItem.slot);
                            }
                        }
                    }

                    // استعادة وإثراء بيانات الطالب تلقائياً إذا كانت الحصة مشغولة وتفاصيلها غير مكتملة
                    if (isOcc && (!details.studentName && !details.studentId)) {
                        if (planSession) {
                            details = {
                                studentName: planSession.studentName || '',
                                studentId: planSession.studentId || '',
                                course: planSession.course || effectiveCategory,
                                location: planSession.location || 'R',
                                isDouble: !!planSession.isDouble,
                                classType: planSession.classType || 'R',
                                isDoublePart1: !!planSession.isDoublePart1,
                                isDoublePart2: !!planSession.isDoublePart2,
                                hasDualStudents: !!planSession.hasDualStudents,
                                student2Name: planSession.student2Name || '',
                                student2Id: planSession.student2Id || '',
                                student2Course: planSession.student2Course || '',
                                isFixed: !!planSession.isFixed
                            };
                            if (dayGroup === 'sat') slotItem.satDetails = details;
                            else slotItem.sunDetails = details;
                        } else if (instObj && Array.isArray(instObj.students)) {
                            const matchedSt = instObj.students.find(st => {
                                if (st.slot !== slotItem.slot) return false;
                                if (dayGroup === 'sat') return st.days === 'SAT-MON-WED' || st.days === 'SAT-THU' || st.days === 'DAILY' || st.days === 'SAT-FRI' || st.days === 'FRI-SAT';
                                if (dayGroup === 'sun') return st.days === 'SUN-TUE-THU' || st.days === 'SAT-THU' || st.days === 'DAILY' || st.days === 'SAT-FRI' || st.days === 'FRI-SAT';
                                return false;
                            });
                            if (matchedSt) {
                                details = {
                                    studentName: matchedSt.name || matchedSt.studentName || '',
                                    studentId: matchedSt.id || matchedSt.studentId || '',
                                    course: matchedSt.course || effectiveCategory,
                                    location: matchedSt.location || (/Y/i.test(matchedSt.course || '') ? 'Y' : 'R'),
                                    isDouble: !!matchedSt.isDouble,
                                    classType: matchedSt.classType || 'R',
                                    isDoublePart1: !!matchedSt.isDoublePart1,
                                    isDoublePart2: !!matchedSt.isDoublePart2,
                                    time: matchedSt.time || '',
                                    isFixed: false
                                };
                                if (dayGroup === 'sat') slotItem.satDetails = details;
                                else slotItem.sunDetails = details;
                            }
                        }
                    }

                    const loc = details.location || 'R';
                    const isDouble = !!details.isDouble;
                    const isDoublePart2 = !!details.isDoublePart2;
                    const isFixed = !!details.isFixed;

                    // متوقف محتمل: المعيار الموعد الأساسي وحده. الطالب فعال
                    // في Availability عند مدربه الأساسي، وأحدث Day Plan
                    // للمدرب في مجموعة الطالب لا يحمل حصة في هذا الموعد.
                    // حصص الفيكس (عند الأساسي بوقت آخر أو مدرب آخر) لا
                    // تؤثر، وحصة الفيكس نفسها لا تتلون. بلا هوية لا حكم،
                    // ومدرب غائب من Day Plan أو تاريخ مجموعة أخرى لا يُرصد.
                    let isStoppedBasic = false;
                    if (isOcc && !isFixed && (details.studentName || details.studentId) &&
                        this.dayPlanData && Array.isArray(this.dayPlanData.instructors)) {
                        const origStatus = (dayGroup === 'sat') ? slotItem.origSat : slotItem.origSun;
                        const isBasicAvail = (origStatus === undefined) || (origStatus === 'occupied');
                        if (isBasicAvail) {
                            const groupPlans = this.dayPlanData.instructors.filter(pi =>
                                String(pi.instructorId).trim() === String(instId).trim() &&
                                SDIComparisonEngine.detectDayKeyFromDate(pi.date || this.dayPlanData.date) === dayGroup);
                            if (groupPlans.length > 0) {
                                const latestPlan = groupPlans.reduce((best, pi) =>
                                    SDIComparisonEngine.parsePlanDateValue(pi.date || this.dayPlanData.date) >=
                                    SDIComparisonEngine.parsePlanDateValue(best.date || this.dayPlanData.date) ? pi : best);
                                isStoppedBasic = !(latestPlan.sessions || []).some(ps => Number(ps.slot) === Number(slotItem.slot));
                            }
                        }
                    }

                    if (!isOcc) {
                        if (planSession) {
                            return `
                                <div class="slot-interactive-cell" style="background: var(--bg-muted); border: 1.5px dashed #c2410c; border-radius: 8px; padding: 4px;">
                                    <button class="slot-day-btn-interactive empty" style="background: #ffedd5; color: #9a3412; border-color: #fdba74; font-weight: 800; font-size: 11px; width: 100%;" data-action="apply-single-slot" data-inst-id="${this.escapeHtml(instId)}" data-slot="${this.escapeHtml(slotItem.slot)}" title="${this.escapeHtml(isAr ? 'حصة مدرجة يدوياً بخطة اليوم (خالية بالإتاحة) - انقر لتسجيلها كـ مشغول - Fixed' : 'Manually entered in Day Plan - Click to record as Occupied - Fixed')}">
                                        📌 مسجلة بالخطة (Fixed)
                                    </button>
                                    <div class="slot-quick-meta" style="margin-top: 3px; justify-content: center; gap: 4px;">
                                        <span style="font-size: 10px; color:var(--text-orange-accent); font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 90px;" title="${this.escapeHtml(planSession.studentName || '')}">👤 ${this.escapeHtml(planSession.studentName ? planSession.studentName.split(' ')[0] : 'يدوية')}</span>
                                        <button type="button" class="slot-meta-pill badge-fixed-pill" style="font-size: 9.5px; padding: 1px 5px; cursor: pointer;" data-action="apply-single-slot" data-inst-id="${this.escapeHtml(instId)}" data-slot="${this.escapeHtml(slotItem.slot)}" title="${this.escapeHtml(isAr ? 'اعتماد كـ مشغول - Fixed' : 'Apply as Occupied - Fixed')}">⚡ ${this.escapeHtml(isAr ? 'اعتماد' : 'Apply')}</button>
                                    </div>
                                </div>
                            `;
                        }
                        return `<button class="slot-day-btn-interactive empty" data-action="toggle-slot" data-inst-id="${this.escapeHtml(instId)}" data-slot="${this.escapeHtml(slotItem.slot)}" data-day-group="${this.escapeHtml(dayGroup)}" title="${this.escapeHtml(isAr ? 'الحصة خالية - انقر لحجزها' : 'Slot empty - click to book')}">✨ ${this.t('badgeEmpty')}</button>`;
                    }

                    let btnLabel = `🔒 ${this.t('badgeOccupied')}`;
                    let btnStyle = '';
                    let extraClass = '';

                    if (isStoppedBasic) {
                        btnLabel = isAr ? '🔴 مشغول - متوقف؟ مراجعة' : '🔴 Occupied - Stopped? Review';
                        btnStyle = 'background: linear-gradient(135deg, #dc2626, #b91c1c); border-color: #991b1b; color: white; font-weight: 800; box-shadow: 0 2px 4px rgba(220, 38, 38, 0.4);';
                        extraClass = 'stopped-slot';
                        if (isDoublePart2) {
                            btnLabel = isAr ? '🔴 مشغول - متوقف؟ مراجعة (⚡ دبل)' : '🔴 Occupied - Stopped? Review (⚡ Double)';
                        }
                    } else if (isFixed) {
                        // يسجل في المحرر التفاعلي: مشغول - Fixed
                        btnLabel = isAr ? '🔒 مشغول - Fixed' : '🔒 Occupied - Fixed';
                        btnStyle = 'background: linear-gradient(135deg, #c2410c, #c2410c); border-color: #9a3412; color: white; font-weight: 800; box-shadow: 0 2px 4px rgba(194, 65, 12, 0.3);';
                        extraClass = 'fixed-slot';
                        if (isDoublePart2) {
                            btnLabel = isAr ? '🔒 مشغول - Fixed (⚡ دبل)' : '🔒 Occupied - Fixed (⚡ Double)';
                        }
                    } else if (isDoublePart2) {
                        btnLabel = `🔒 ${this.t('badgeOccupied')} (⚡ دبل)`;
                        btnStyle = 'background: #6d28d9; border-color: #7c3aed; color: white;';
                    }

                    let hoverIndicator = '';
                    if (isOcc) {
                        if (details.hasDualStudents && details.student2Name) {
                            hoverIndicator = isAr
                                ? `👥 دمج طالبين بساحة الدراجة النارية:\n👤 الطالب 1: ${details.studentName || '-'}\n🆔 رقم التسجيل: ${details.studentId || '-'}\n👥 الطالب 2: ${details.student2Name}\n🆔 رقم التسجيل 2: ${details.student2Id || '-'}\n📋 الدورة: ${details.course || effectiveCategory}\n📍 مكان التدريب: 🅿️ ساحة (Yard)\n${isFixed ? '📌 الحالة: مثبتة يدوياً بالخطة (Fixed)\n' : ''}💡 انقر للتفريغ، أو ✏️ للتعديل`
                                : `👥 Dual Students (MC Yard):\n👤 Student 1: ${this.escapeHtml(details.studentName || '-')}\n🆔 Reg No 1: ${this.escapeHtml(details.studentId || '-')}\n👥 Student 2: ${this.escapeHtml(details.student2Name)}\n🆔 Reg No 2: ${this.escapeHtml(details.student2Id || '-')}\n📋 Course: ${this.escapeHtml(details.course || effectiveCategory)}\n📍 Location: 🅿️ Yard\n${this.escapeHtml(isFixed ? '📌 Status: Fixed in Day Plan\n' : '')}💡 Click to free, or ✏️ to edit`;
                        } else if (details.studentName || details.studentId) {
                            hoverIndicator = isAr
                                ? `👤 اسم الطالب: ${details.studentName || 'غير مسجل'}\n🆔 رقم التسجيل / القيد: ${details.studentId || 'غير مسجل'}\n📋 كود الدورة: ${details.course || effectiveCategory}\n📍 مكان التدريب: ${loc === 'Y' ? '🅿️ ساحة (Yard)' : '🛣️ شارع (Road)'}\n${isFixed ? '📌 الحالة: مثبتة يدوياً بالخطة (Fixed)\n' : ''}💡 انقر للتفريغ، أو ✏️ للتعديل`
                                : `👤 Student Name: ${this.escapeHtml(details.studentName || 'N/A')}\n🆔 Registration No: ${this.escapeHtml(details.studentId || 'N/A')}\n📋 Course Code: ${this.escapeHtml(details.course || effectiveCategory)}\n📍 Location: ${this.escapeHtml(loc === 'Y' ? '🅿️ Yard' : '🛣️ Road')}\n${this.escapeHtml(isFixed ? '📌 Status: Fixed in Day Plan\n' : '')}💡 Click to free, or ✏️ to edit`;
                        } else {
                            hoverIndicator = isAr
                                ? `🔒 الحصة مشغولة\n📍 مكان التدريب: ${loc === 'Y' ? '🅿️ ساحة (Yard)' : '🛣️ شارع (Road)'}\n${isFixed ? '📌 حصة مثبتة يدوياً (Fixed)\n' : ''}💡 انقر ✏️ لتسجيل اسم ورقم قيد الطالب`
                                : `🔒 Slot Occupied\n📍 Location: ${loc === 'Y' ? '🅿️ Yard' : '🛣️ Road'}\n${isFixed ? '📌 Status: Fixed\n' : ''}💡 Click ✏️ to add student name and ID`;
                        }
                    }

                    if (isStoppedBasic) {
                        hoverIndicator = (isAr
                            ? '🔴 متوقف محتمل: الطالب فعال في Availability ولا يوجد له سجل في موعده الأساسي بـ Day Plan — يحتاج مراجعة وتفعيل إن كانت له حصص متبقية\n'
                            : '🔴 Possibly stopped: student is active in Availability with no record at his basic Day Plan appointment — review and reactivate if sessions remain\n') + hoverIndicator;
                    }

                    const mainBtn = `<button class="slot-day-btn-interactive occupied ${extraClass}" style="${btnStyle}" 
                        data-action="toggle-slot" data-inst-id="${this.escapeHtml(instId)}" data-slot="${this.escapeHtml(slotItem.slot)}" data-day-group="${this.escapeHtml(dayGroup)}" 
                        data-slot-tooltip="1"
                        data-day="${this.escapeHtml(dayGroup)}"
                        data-student-name="${this.escapeHtml(details.studentName || '')}"
                        data-student-id="${this.escapeHtml(details.studentId || '')}"
                        data-student2-name="${this.escapeHtml(details.student2Name || '')}"
                        data-student2-id="${this.escapeHtml(details.student2Id || '')}"
                        data-course="${this.escapeHtml(details.course || effectiveCategory)}"
                        data-location="${this.escapeHtml(loc)}"
                        data-is-fixed="${this.escapeHtml(isFixed ? '1' : '0')}"
                        data-is-stopped="${this.escapeHtml(isStoppedBasic ? '1' : '0')}"
                        data-has-dual="${this.escapeHtml(details.hasDualStudents ? '1' : '0')}"
                        title="${this.escapeHtml(hoverIndicator)}">${btnLabel}</button>`;

                    const locBtn = (loc === 'Y')
                        ? `<button type="button" class="slot-meta-pill badge-yard" data-action="toggle-slot-location" data-inst-id="${this.escapeHtml(instId)}" data-slot="${this.escapeHtml(slotItem.slot)}" data-day-group="${this.escapeHtml(dayGroup)}" title="${this.escapeHtml(isAr ? 'مكان التدريب: ساحة / باركنج (Y) - انقر للتحويل إلى شارع (R)' : 'Yard / Parking (Y) - Click to switch to Road (R)')}">🅿️ Y</button>`
                        : `<button type="button" class="slot-meta-pill badge-road" data-action="toggle-slot-location" data-inst-id="${this.escapeHtml(instId)}" data-slot="${this.escapeHtml(slotItem.slot)}" data-day-group="${this.escapeHtml(dayGroup)}" title="${this.escapeHtml(isAr ? 'مكان التدريب: تدريب بالشارع (R) - انقر للتحويل إلى ساحة (Y)' : 'Road (R) - Click to switch to Yard (Y)')}">🛣️ R</button>`;

                    let typeBtn = '';
                    if (isDoublePart2) {
                        typeBtn = `<span class="badge-double-part2" title="${this.escapeHtml(isAr ? 'حصة مزدوجة تابعة للحصة السابقة (Double D)' : 'Double Class Part 2')}">⚡ دبل (D)</span>`;
                    } else if (isDouble) {
                        typeBtn = `<button type="button" class="slot-meta-pill badge-double" data-action="toggle-slot-class-type" data-inst-id="${this.escapeHtml(instId)}" data-slot="${this.escapeHtml(slotItem.slot)}" data-day-group="${this.escapeHtml(dayGroup)}" title="${this.escapeHtml(isAr ? 'حصة مزدوجة (Double D) - انقر للتحويل إلى عادية' : 'Double Class (D) - Click to switch to Regular')}">⚡ دبل (D)</button>`;
                    } else {
                        typeBtn = `<button type="button" class="slot-meta-pill" style="font-size: 10px; background: rgba(0,0,0,0.04); color:var(--text-muted); border: 1px solid rgba(0,0,0,0.1); border-radius: 4px; padding: 1px 5px;" data-action="toggle-slot-class-type" data-inst-id="${this.escapeHtml(instId)}" data-slot="${this.escapeHtml(slotItem.slot)}" data-day-group="${this.escapeHtml(dayGroup)}" title="${this.escapeHtml(isAr ? 'حصة عادية (Regular R) - انقر للتحويل إلى مزدوجة (D)' : 'Regular (R) - Click to switch to Double (D)')}">👤 عادي (R)</button>`;
                    }

                    const fixedPill = isFixed
                        ? `<button type="button" class="slot-meta-pill badge-fixed-pill" style="cursor: pointer;" data-action="toggle-slot-fixed" data-inst-id="${this.escapeHtml(instId)}" data-slot="${this.escapeHtml(slotItem.slot)}" data-day-group="${this.escapeHtml(dayGroup)}" title="${this.escapeHtml(isAr ? 'حصة مسجلة يدوياً بالخطة (Fixed) - انقر لإلغاء التثبيت' : 'Manually registered in plan (Fixed) - Click to toggle')}">📌 Fixed</button>`
                        : `<button type="button" class="slot-meta-pill" style="font-size: 9.5px; background: rgba(0,0,0,0.03); color:var(--text-muted); border: 1px dashed rgba(0,0,0,0.18); border-radius: 4px; padding: 1px 4px; cursor: pointer;" data-action="toggle-slot-fixed" data-inst-id="${this.escapeHtml(instId)}" data-slot="${this.escapeHtml(slotItem.slot)}" data-day-group="${this.escapeHtml(dayGroup)}" title="${this.escapeHtml(isAr ? 'تثبيت الحصة يدوياً كـ Fixed' : 'Mark as Fixed')}">+ Fixed</button>`;

                    let dualPill = '';
                    if (details.hasDualStudents && (category === 'MC' || details.student2Name) && loc === 'Y') {
                        dualPill = `<span class="slot-meta-pill badge-dual-students" title="${this.escapeHtml(isAr ? 'دمج طالبين في ساحة الدراجة النارية (مسموح وفق لائحة المعهد)' : '2 Students merged in Motorcycle Yard (Permitted)')}">👥 ${this.escapeHtml(isAr ? 'طالبان' : '2 Students')}</span>`;
                    }

                    const editBtn = `<button type="button" class="slot-meta-pill" style="background: white; border: 1px solid #cbd5e1; font-size: 10px; padding: 1px 5px; border-radius: 4px;" data-action="open-slot-modal" data-inst-id="${this.escapeHtml(instId)}" data-slot="${this.escapeHtml(slotItem.slot)}" data-day-group="${this.escapeHtml(dayGroup)}" aria-label="${this.escapeHtml(this.t('ariaEditSlot'))}" title="${this.escapeHtml(isAr ? 'تعديل تفاصيل الحصة والطالب' : 'Edit details')}">✏️</button>`;

                    let studentChip = '';
                    if (details.hasDualStudents && details.student2Name && loc === 'Y') {
                        studentChip = `
                            <div class="slot-student-mini" style="background: var(--bg-muted); border-color: #86efac; color:var(--text-success); font-size: 10.5px; line-height: 1.3;" 
                                data-slot-tooltip-proxy="1"
                                title="${this.escapeHtml(hoverIndicator)}">
                                <div>👤 1: ${this.escapeHtml(details.studentName || '-')} <span style="font-size:9.5px; opacity:0.8; font-family:monospace;">(#${this.escapeHtml(details.studentId || '-')})</span></div>
                                <div style="font-weight: 700; color:var(--text-success);">👥 2: ${this.escapeHtml(details.student2Name)} <span style="font-size:9.5px; opacity:0.8; font-family:monospace;">(#${this.escapeHtml(details.student2Id || '-')})</span></div>
                            </div>
                        `;
                    } else if (details.studentName || details.studentId) {
                        const sIdPart = details.studentId ? ` <span style="font-size:9.5px; opacity:0.8; font-family:monospace;">(#${this.escapeHtml(details.studentId)})</span>` : '';
                        studentChip = `<div class="slot-student-mini" ${isStoppedBasic ? 'style="background:#fee2e2; border-color:#fca5a5; color:#991b1b; font-weight:800;"' : ''}
                            data-slot-tooltip-proxy="1"
                            title="${this.escapeHtml(hoverIndicator)}">👤 ${this.escapeHtml(details.studentName || 'طالب')}${sIdPart}</div>`;
                    }

                    return `
                        <div class="slot-interactive-cell">
                            ${mainBtn}
                            <div class="slot-quick-meta">
                                ${locBtn}
                                ${typeBtn}
                                ${dualPill}
                                ${fixedPill}
                                ${editBtn}
                            </div>
                            ${studentChip}
                        </div>
                    `;
                };

                const satCell = renderSlotCell('sat');
                const sunCell = renderSlotCell('sun');

                const bothBtn = (isSatOcc && isSunOcc)
                    ? `<button class="slot-both-btn" data-action="toggle-sat-thu" data-inst-id="${this.escapeHtml(instId)}" data-slot="${this.escapeHtml(slotItem.slot)}" data-status="empty" style="background:#fee2e2; color:var(--text-danger); border-color:#fca5a5;" title="${this.escapeHtml(isAr ? 'تفريغ الحصة لكامل الأسبوع' : 'Free for whole week')}">${this.t('btnFree')}</button>`
                    : `<button class="slot-both-btn" data-action="toggle-sat-thu" data-inst-id="${this.escapeHtml(instId)}" data-slot="${this.escapeHtml(slotItem.slot)}" data-status="occupied" title="${this.escapeHtml(isAr ? 'حجز الحصة لكامل الأسبوع (السبت-الخميس)' : 'Book for whole week')}">${this.t('btnBook')}</button>`;

                rowsHtml += `
                    <tr>
                        <td class="td-slot">
                            <div style="display: flex; flex-direction: column; gap: 1px;">
                                <strong style="font-size: 12.5px; color: var(--text-main);">${this.t('slotTitle')} ${this.escapeHtml(slotItem.slot)}</strong>
                                <span style="font-size: 10.5px; color:var(--text-muted); direction: ltr; font-weight: 600;">${this.escapeHtml(slotTimeStr)}</span>
                            </div>
                        </td>
                        <td class="td-sat">${satCell}</td>
                        <td class="td-sun">${sunCell}</td>
                        <td class="td-action">${bothBtn}</td>
                    </tr>
                `;
            });

            return `
                <table class="interactive-days-table">
                    <thead>
                        <tr>
                            <th class="th-slot">${this.t('thSlotAndTime')}</th>
                            <th class="th-sat">${this.t('thSatDays')}<br><span style="font-size: 10px; opacity: 0.85;">${this.t('thSatDaysSub')}</span></th>
                            <th class="th-sun">${this.t('thSunDays')}<br><span style="font-size: 10px; opacity: 0.85;">${this.t('thSunDaysSub')}</span></th>
                            <th class="th-action">${this.t('thWeeklyAction')}<br><span style="font-size: 10px; opacity: 0.85;">${this.t('thWeeklyActionSub')}</span></th>
                        </tr>
                    </thead>
                    <tbody>
                        ${rowsHtml}
                    </tbody>
                </table>
            `;
        };

        let contentHtml = '';

        if (totalInsts === 0) {
            contentHtml = `
                <div style="background: var(--bg-surface); border: 2px dashed var(--border-color); border-radius: 12px; padding: 50px 20px; text-align: center; margin-top: 10px;">
                    <div style="font-size: 48px; margin-bottom: 14px;">✨</div>
                    <h3 style="font-size: 17px; font-weight: 800; color: var(--text-main); margin-bottom: 6px;">${this.escapeHtml(isAr ? 'تم تصفير جداول الحصص بالكامل' : 'All Slots Zeroed Out')}</h3>
                    <p style="font-size: 13.5px; color:var(--text-muted); margin-bottom: 20px;">${this.escapeHtml(isAr ? 'لا يوجد مدربين مسجلين في النظام حالياً (0 مدربين). يمكنك استخدام نموذج التسجيل أعلاه لتسجيل مدرب جديد أو رفع ملف التدريب المعتمد.' : 'No instructors registered currently (0 instructors). Register a new instructor above or upload an institute training schedule.')}</p>
                    <div style="display: flex; gap: 10px; justify-content: center; flex-wrap: wrap;">
                        <button class="btn btn-primary" data-action="upload-availability">
                            <span>📤</span> ${this.t('btnUploadFile')}
                        </button>
                        <button class="btn btn-outline" data-action="reset-choice" data-reset-type="default">
                            <span>↩️</span> ${this.escapeHtml(isAr ? 'استعادة البيانات الافتراضية' : 'Restore Default Data')}
                        </button>
                    </div>
                </div>
            `;
        } else if (this.selectedInstId !== 'all') {
            const inst = this.instructors.find(i => i.id === this.selectedInstId) || periodInstructors[0] || this.instructors[0];

            // خيارات الوردية الرسمية المعتمدة للمدرب
            let shiftOptionsHtml = '';
            const isFlex = this.isFlexibleRole(inst);
            const isSup = this.isSupervisor(inst);
            const isAst = this.isAssistant(inst);

            if (isFlex) {
                shiftOptionsHtml = `
                    <div style="font-size: 12px; background: #fef3c7; color: #92400e; padding: 4px 12px; border-radius: 6px; font-weight: bold; border: 1px solid #fde68a;">
                        ${this.escapeHtml(isAst ? (isAr ? '🤝 مساعد مدرب (جدول مرن بدون حد حصص)' : '🤝 Assistant Trainer (Flexible)') : (isAr ? '👔 مشرف (جدول مرن بدون حد حصص)' : '👔 Supervisor (Flexible)'))}
                    </div>
                `;
            } else if (inst.category === 'MC') {
                shiftOptionsHtml = `
                    <select class="filter-select" style="font-size: 12px; padding: 4px 10px; font-weight: bold;" data-change="instructor-shift" data-inst-id="${this.escapeHtml(inst.id)}">
                        <option value="FIX" ${this.escapeHtml(inst.shift === 'FIX' ? 'selected' : '')}>${this.escapeHtml(isAr ? '🏍️ فترة واحدة بالفرع (13 حصة: 6 إلى 17)' : '🏍️ Fixed Branch Shift (13 slots: 6 to 17)')}</option>
                        <option value="S1" ${this.escapeHtml(inst.shift === 'S1' ? 'selected' : '')}>${this.escapeHtml(isAr ? '🌅 وردية أولى صباحية - المركز الرئيسي (13 حصة: 1 إلى 13)' : '🌅 Morning Shift - HQ (13 slots: 1 to 13)')}</option>
                        <option value="S2" ${this.escapeHtml(inst.shift === 'S2' ? 'selected' : '')}>${this.escapeHtml(isAr ? '🌇 وردية ثانية مسائية - المركز الرئيسي (13 حصة: 14 إلى 26)' : '🌇 Evening Shift - HQ (13 slots: 14 to 26)')}</option>
                    </select>
                `;
            } else if (inst.category === 'HT' || inst.category === 'HB' || inst.category === 'LB') {
                const isHB = (inst.category === 'HB' || inst.category === 'LB');
                const catNameAr = isHB ? 'باص ثقيل (HBFM)' : 'الشاحنة الثقيلة';
                const catNameEn = isHB ? 'Heavy Bus' : 'Heavy Truck';
                shiftOptionsHtml = `
                    <select class="filter-select" style="font-size: 12px; padding: 4px 10px; font-weight: bold;" data-change="instructor-shift" data-inst-id="${this.escapeHtml(inst.id)}">
                        <option value="S1" ${this.escapeHtml(inst.shift === 'S1' ? 'selected' : '')}>${isAr ? `الوردية المعتمدة لـ ${catNameAr}: الفترة الأولى (12 حصة: 1 إلى 12 - صباحي)` : `Shift: Morning (12 slots: 1 to 12 - ${catNameEn})`}</option>
                        <option value="S2" ${this.escapeHtml(inst.shift === 'S2' ? 'selected' : '')}>${isAr ? `الوردية المعتمدة لـ ${catNameAr}: الفترة الثانية (12 حصة: 13 إلى 24 - مسائي)` : `Shift: Evening (12 slots: 13 to 24 - ${catNameEn})`}</option>
                    </select>
                `;
            } else {
                const isFem = (inst.gender === 'female');
                if (isFem) {
                    shiftOptionsHtml = `
                        <select class="filter-select" style="font-size: 12px; padding: 4px 10px; font-weight: bold;" data-change="instructor-shift" data-inst-id="${this.escapeHtml(inst.id)}">
                            <option value="S1" ${this.escapeHtml(inst.shift === 'S1' ? 'selected' : '')}>${this.escapeHtml(isAr ? 'الوردية المعتمدة (سيدات): الفترة الصباحية (9 حصص: 1 إلى 9)' : 'Female Shift: Morning (9 slots: 1 to 9)')}</option>
                            <option value="S2" ${this.escapeHtml(inst.shift === 'S2' ? 'selected' : '')}>${this.escapeHtml(isAr ? 'الوردية المعتمدة (سيدات): الفترة المسائية (9 حصص: 11 إلى 19)' : 'Female Shift: Evening (9 slots: 11 to 19)')}</option>
                        </select>
                    `;
                } else {
                    shiftOptionsHtml = `
                        <select class="filter-select" style="font-size: 12px; padding: 4px 10px; font-weight: bold;" data-change="instructor-shift" data-inst-id="${this.escapeHtml(inst.id)}">
                            <option value="S1" ${this.escapeHtml(inst.shift === 'S1' ? 'selected' : '')}>${this.escapeHtml(isAr ? 'الوردية المعتمدة: الفترة الأولى (10 حصص: 1 إلى 10 - صباحي)' : 'Shift: Morning (10 slots: 1 to 10)')}</option>
                            <option value="S2" ${this.escapeHtml(inst.shift === 'S2' ? 'selected' : '')}>${this.escapeHtml(isAr ? 'الوردية المعتمدة: الفترة الثانية (10 حصص: 11 إلى 20 - مسائي)' : 'Shift: Evening (10 slots: 11 to 20)')}</option>
                        </select>
                    `;
                }
            }

            // استخراج الحصص التابعة للفترة المسجلة للمدرب فقط (10 حصص للمركبة، 12 للشاحنة والباص، 13 للدراجة) لمنع ظهور الـ 20 حصة
            const visibleSlots = this.getInstructorShiftSlots(inst);

            // حساب المؤشرات للحصص المعروضة حالياً
            let curOcc = 0, curEmp = 0;
            if (isFlex) {
                visibleSlots.forEach(s => {
                    if (s.sat === 'occupied') curOcc++;
                    if (s.sun === 'occupied') curOcc++;
                });
                curEmp = 0; // ممنوع احتساب أي حصص خالية للمساعد أو المشرف (جدوله خالي من الحصص الفارغة)
            } else {
                visibleSlots.forEach(s => {
                    if (s.sat === 'occupied') curOcc++; else curEmp++;
                    if (s.sun === 'occupied') curOcc++; else curEmp++;
                });
            }
            const curCap = isFlex ? curOcc : (curOcc + curEmp);
            const curRate = curCap > 0 ? ((curOcc / curCap) * 100).toFixed(1) : "0.0";

            // تقسيم الحصص إلى عمودين متساويين في حال تجاوزت 5 حصص لتلائم الشاشة بالكامل بدون سكرول
            let tableLayoutHtml = '';
            if (isFlex && visibleSlots.length === 0) {
                const roleIcon = isAst ? '🤝' : '👔';
                const roleTitle = isAst 
                    ? (isAr ? 'مساعد المدرب ليس لديه جدول تدريبي ثابت (0 حصص مسجلة | 0 حصص خالية)' : 'Assistant Trainer has no fixed template (0 recorded | 0 empty)')
                    : (isAr ? 'المشرف ليس لديه جدول تدريبي ثابت (0 حصص مسجلة | 0 حصص خالية)' : 'Supervisor has no fixed template (0 recorded | 0 empty)');
                const roleDesc = isAr
                    ? 'وفق اللائحة المعتمدة، جدول مساعد المدرب والمشرف مرن وخالي من خانات الحصص الفارغة، ولا يُسجل له عدد محدد مسبقاً من الحصص، بل الحصص التي يقوم بتدريبها هي العدد الذي يُسجل له فقط (عند تدريب حصتين يُسجل له 2، وعند تدريب ثلاث يُسجل 3 ولا تُسجل له حصص فارغة).'
                    : 'According to regulations, assistants and supervisors have a flexible schedule. Only actually trained sessions are recorded, with zero empty slots.';
                tableLayoutHtml = `
                    <div style="background: var(--bg-muted); border: 1.5px dashed #b45309; border-radius: 10px; padding: 40px 20px; text-align: center; margin-top: 10px;">
                        <div style="font-size: 38px; margin-bottom: 10px;">${this.escapeHtml(roleIcon)}</div>
                        <h4 style="font-size: 15px; font-weight: 800; color: #92400e; margin-bottom: 6px;">${this.escapeHtml(roleTitle)}</h4>
                        <p style="font-size: 13px; color:var(--text-orange-accent); max-width: 600px; margin: 0 auto 16px auto; line-height: 1.6;">${this.escapeHtml(roleDesc)}</p>
                    </div>
                `;
            } else if (visibleSlots.length > 5) {
                const mid = Math.ceil(visibleSlots.length / 2);
                const col1 = visibleSlots.slice(0, mid);
                const col2 = visibleSlots.slice(mid);
                tableLayoutHtml = `
                    <div class="slots-dual-columns">
                        <div class="slots-col">
                            ${renderDaysTable(col1, inst.id, inst.category, inst)}
                        </div>
                        <div class="slots-col">
                            ${renderDaysTable(col2, inst.id, inst.category, inst)}
                        </div>
                    </div>
                `;
            } else {
                tableLayoutHtml = renderDaysTable(visibleSlots, inst.id, inst.category, inst);
            }

            contentHtml = `
                <div class="focused-inst-card">
                    <div class="focused-inst-header">
                        <div class="focused-inst-meta">
                            <div>
                                <h3 style="font-size: 17px; font-weight: 800; color: #0c1e42; margin-bottom: 2px; display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                                    ${this.escapeHtml(inst.name)} <span style="font-size: 13px; color:var(--text-muted);">(#${this.escapeHtml(inst.id)})</span>
                                    ${inst.isAutoAdded ? `<span class="auto-added-badge" title="${this.t('badgeAutoAddedTitle')}">${this.t('badgeAutoAdded')}</span>` : ''}
                                </h3>
                                <div style="display: flex; gap: 8px; align-items: center; margin-top: 4px;">
                                    <span style="background: #eff3fa; color: #09296b; font-size: 11px; padding: 2px 8px; border-radius: 4px; font-weight: 800;">
                                        ${this.escapeHtml(isAr ? 'كود الوردية:' : 'Shift Code:')} ${this.escapeHtml(inst.shiftCode)}
                                    </span>
                                    <span style="font-size: 12px; color:var(--text-secondary);">${this.escapeHtml(inst.vehicleType)}</span>
                                </div>
                            </div>
                        </div>

                        <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap;">
                            <div>${shiftOptionsHtml}</div>
                            <div style="display: flex; gap: 6px;">
                                <button class="btn btn-outline btn-sm" data-action="open-instructor-edit" data-inst-id="${this.escapeHtml(inst.id)}" title="تعديل بيانات وتكويد هذا المدرب">
                                    ${this.t('btnEditCoding')}
                                </button>
                                ${!isFlex ? `
                                <button class="btn btn-outline btn-sm" data-action="set-shift-all" data-inst-id="${this.escapeHtml(inst.id)}" data-status="empty" title="تفريغ كافة حصص هذا النطاق">
                                    ${this.t('btnClearRange')}
                                </button>
                                <button class="btn btn-outline btn-sm" data-action="set-shift-all" data-inst-id="${this.escapeHtml(inst.id)}" data-status="occupied" title="حجز كافة حصص هذا النطاق">
                                    ${this.t('btnBookRange')}
                                </button>
                                ` : ''}
                            </div>
                        </div>
                    </div>

                    <!-- إحصائيات سريعة للحصص المسجلة فقط -->
                    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; background: var(--bg-muted); padding: 8px 14px; border-radius: 6px; border: 1px solid var(--border-color); font-size: 12.5px; flex-wrap: wrap; gap: 8px;">
                        <span>
                            ${isSup 
                                ? (isAr ? `👔 <strong>مشرف / سوبرفايزر</strong> (بدون جدول ثابت | الحصص المسجلة فقط: <strong>${visibleSlots.length} حصة</strong>)` : `👔 <strong>Supervisor</strong> (No fixed schedule | Recorded: <strong>${visibleSlots.length}</strong>)`)
                                : `${this.t('instShiftRegistered')} <strong>${inst.shiftName}</strong> | ${this.t('instSlotsRange')} <strong>${this.t('slotTitle')} ${visibleSlots[0]?.slot || 1} ${isAr ? 'إلى' : 'to'} ${visibleSlots[visibleSlots.length-1]?.slot || 10}</strong> (${visibleSlots.length} ${this.t('instSlotsCount')})`
                            }
                        </span>
                        <div style="display: flex; gap: 14px;">
                            <span>${this.escapeHtml(isAr ? 'مشغولة:' : 'Occupied:')} <strong style="color:var(--text-orange-accent);">${this.escapeHtml(curOcc)}</strong></span>
                            <span>${this.escapeHtml(isAr ? 'فارغة:' : 'Empty:')} <strong style="color:var(--text-success);">${this.escapeHtml(curEmp)}</strong></span>
                            <span>${this.t('instShiftRate')} <strong style="color:var(--text-accent);">${this.escapeHtml(curRate)}%</strong></span>
                        </div>
                    </div>

                    <!-- شبكة الحصص المقسمة حسب أيام التدريب -->
                    ${tableLayoutHtml}
                </div>
            `;
        } else {
            // عرض كافة مدربي الفترة المحددة معاً في شبكة منظمة
            contentHtml = `
                <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(440px, 1fr)); gap: 16px; width: 100%;">
            `;

            periodInstructors.forEach(inst => {
                const visibleSlots = this.getInstructorShiftSlots(inst);

                contentHtml += `
                    <div style="background: var(--bg-surface); border: 1px solid var(--border-color); border-radius: 8px; padding: 14px;">
                        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; border-bottom: 1px solid var(--border-color); padding-bottom: 6px;">
                            <div>
                                <strong style="font-size: 14px;">${this.escapeHtml(inst.shortName || inst.name)}</strong>
                                <span style="font-size: 11px; background: #eff3fa; color: #09296b; padding: 1px 6px; border-radius: 4px; ${isAr ? 'margin-right: 4px;' : 'margin-left: 4px;'} font-weight: 800;">${this.escapeHtml(inst.shiftCode)}</span>
                            </div>
                            <div style="display: flex; align-items: center; gap: 8px;">
                                <span style="font-size: 11.5px; color:var(--text-muted);">${this.escapeHtml(inst.shiftName)}</span>
                                <button class="btn btn-outline btn-sm" style="font-size: 10.5px; padding: 2px 7px;" data-action="open-instructor-edit" data-inst-id="${this.escapeHtml(inst.id)}" title="تعديل التكويد">
                                    ⚙️ ${this.escapeHtml(isAr ? 'تكويد' : 'Code')}
                                </button>
                            </div>
                        </div>
                        <div>
                            ${renderDaysTable(visibleSlots, inst.id, inst.category, inst)}
                        </div>
                    </div>
                `;
            });

            contentHtml += `</div>`;
        }

        // شريط تصفية الفترات الصباحية والمسائية والكل
        const periodFilterToolbar = `
            <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px; margin-bottom: 14px; background: var(--bg-muted); padding: 8px 12px; border-radius: 8px; border: 1px solid var(--border-color);">
                <div class="period-filter-group">
                    <span style="font-size: 12px; font-weight: 800; color: var(--text-secondary); padding: 0 6px;">⏱️ ${this.t('editorPeriodsTitle')}</span>
                    <button class="period-filter-btn ${this.escapeHtml(this.activePeriodFilter === 'morning' ? 'active' : '')}" data-action="set-period-filter" data-value="morning" title="تحميل مدربي الفترة الصباحية الأولى فقط">
                        <span>🌅</span> ${this.t('filterMorning')} (${this.escapeHtml(morningCount)})
                    </button>
                    <button class="period-filter-btn ${this.escapeHtml(this.activePeriodFilter === 'evening' ? 'active' : '')}" data-action="set-period-filter" data-value="evening" title="تحميل مدربي الفترة المسائية الثانية فقط">
                        <span>🌇</span> ${this.t('filterEvening')} (${this.escapeHtml(eveningCount)})
                    </button>
                    <button class="period-filter-btn ${this.escapeHtml(this.activePeriodFilter === 'all' ? 'active' : '')}" data-action="set-period-filter" data-value="all" title="عرض جميع المدربين وكافة الفترات">
                        <span>🌐</span> ${this.t('filterAll')} (${this.escapeHtml(this.instructors.length)})
                    </button>
                </div>

                <div style="display: flex; align-items: center; gap: 10px;">
                    <button class="btn btn-primary btn-sm" data-action="open-instructor-create" title="تسجيل وتكويد مدرب جديد وتحديد فئة التدريب وفترة العمل">
                        <span>➕</span> ${this.escapeHtml(isAr ? 'تسجيل وتكويد مدرب جديد' : 'Register & Code Instructor')}
                    </button>
                </div>
            </div>
        `;

        const prominentCodingCardHtml = `
            <div class="prominent-coding-card">
                <div class="prominent-coding-header" data-action="toggle-coding-collapse">
                    <div style="display: flex; align-items: center; gap: 8px;">
                        <span style="font-size: 20px;">📝</span>
                        <div>
                            <strong style="font-size: 14px; color: var(--text-main);">${this.t('prominentFormTitle')}</strong>
                            <span style="font-size: 11px; color:#0369a1; background: #e0f2fe; padding: 2px 8px; border-radius: 4px; font-weight: bold; ${isAr ? 'margin-right: 8px;' : 'margin-left: 8px;'}">
                                ${this.t('prominentFormBadge')}
                            </span>
                        </div>
                    </div>
                    <button type="button" class="btn btn-outline btn-sm" id="collapse-coding-form-btn" data-action="toggle-coding-collapse">
                        ${this.escapeHtml(this.isCodingFormExpanded ? this.t('btnHideForm') : this.t('btnShowForm'))}
                    </button>
                </div>

                <div id="prominent-coding-body" class="prominent-coding-body" style="${this.escapeHtml(this.isCodingFormExpanded ? 'display: block;' : 'display: none;')}">
                    <form data-form="instructor-inline" style="display: flex; flex-direction: column; gap: 14px;">
                        <div class="coding-form-grid">
                            <div class="form-group">
                                <label for="inline-inst-name">${this.t('lblInstName')} <span style="color:var(--text-danger);">*</span></label>
                                <input type="text" id="inline-inst-name" class="form-control" placeholder="مثال: Maqsood Ali" required data-input="inline-preview">
                            </div>

                            <div class="form-group">
                                <label for="inline-inst-id">${this.t('lblInstId')} <span style="color:var(--text-danger);">*</span></label>
                                <input type="text" id="inline-inst-id" class="form-control" placeholder="مثال: 102671" required>
                            </div>

                            <div class="form-group">
                                <label for="inline-inst-category">${this.t('lblInstCategory')} <span style="color:var(--text-danger);">*</span></label>
                                <select id="inline-inst-category" class="form-control" data-change="inline-preview">
                                    <option value="LMFM">🚗 ${this.escapeHtml(isAr ? 'مركبة خفيفة - جير عادي (LMFM - 40 دقيقة)' : 'Light Motor - Manual (LMFM - 40 mins)')}</option>
                                    <option value="LMFA">🚙 ${this.escapeHtml(isAr ? 'مركبة خفيفة - أوتوماتيك (LMFA - 40 دقيقة)' : 'Light Motor - Automatic (LMFA - 40 mins)')}</option>
                                    <option value="HB">🚌 ${this.escapeHtml(isAr ? 'باص ثقيل (HBFM - 30 دقيقة)' : 'Heavy Bus (HBFM - 30 mins)')}</option>
                                    <option value="HT">🚛 ${this.escapeHtml(isAr ? 'شاحنة ثقيلة (HTFM - 30 دقيقة)' : 'Heavy Truck (HTFM - 30 mins)')}</option>
                                    <option value="MC">🏍️ ${this.escapeHtml(isAr ? 'دراجة نارية (MC - 30 دقيقة)' : 'Motorcycle (MC - 30 mins)')}</option>
                                </select>
                            </div>

                            <div class="form-group">
                                <label for="inline-inst-shift">${this.t('lblInstShift')} <span style="color:var(--text-danger);">*</span></label>
                                <select id="inline-inst-shift" class="form-control" data-change="inline-preview">
                                    <option value="S1">🌅 ${this.escapeHtml(isAr ? 'الفترة الصباحية (الأولى) - خفيف (1-10 ذكور / 1-9 إناث) أو ثقيل/باص (1-12) أو دراجة إدارة (1-13)' : 'Morning Shift (1st)')}</option>
                                    <option value="S2">🌇 ${this.escapeHtml(isAr ? 'الفترة المسائية (الثانية) - خفيف (11-20 ذكور / 11-19 إناث) أو ثقيل/باص (13-24) أو دراجة إدارة (14-26)' : 'Evening Shift (2nd)')}</option>
                                    <option value="FIX">⏱️ ${this.escapeHtml(isAr ? 'فترة الدراجة النارية بالفرع: 12 حصة (6 إلى 17)' : 'Motorcycle Branch Fixed: 12 slots (6 to 17)')}</option>
                                </select>
                            </div>
                        </div>

                        <!-- شريط المعاينة وزر الحفظ المباشر -->
                        <div style="display: flex; justify-content: space-between; align-items: center; background: var(--bg-muted); border: 1px solid #bbf7d0; border-radius: 8px; padding: 10px 14px; flex-wrap: wrap; gap: 10px;">
                            <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap;">
                                <span style="font-size: 12.5px; font-weight: 800; color:var(--text-success);">${this.t('lblShiftCodePreview')}</span>
                                <span id="inline-preview-code" class="smart-code-badge">LMFM-S1</span>
                                <span id="inline-preview-desc" style="font-size: 12px; color:var(--text-success); font-weight: 600;">
                                    ${this.escapeHtml(isAr ? 'الحصص المعتمدة: 10 حصص (1 إلى 10) فقط (السعة الكلية 20 حصة)' : 'Approved slots: 10 slots (1 to 10) (20 capacity)')}
                                </span>
                            </div>
                            <div style="display: flex; gap: 8px;">
                                <button type="button" class="btn btn-outline btn-sm" data-action="clear-inline-form">${this.t('btnClearFields')}</button>
                                <button type="submit" class="btn btn-primary btn-sm">${this.t('btnSaveInstructor')}</button>
                            </div>
                        </div>
                    </form>
                </div>
            </div>
        `;

        container.innerHTML = `
            <div class="interactive-panel">
                <div class="interactive-toolbar">
                    <div>
                        <h3 style="font-size: 17px; font-weight: 800; margin-bottom: 2px;">🎮 ${this.escapeHtml(isAr ? 'المحرر التفاعلي لجدول الحصص وفترات العمل' : 'Interactive Schedule & Shifts Editor')}</h3>
                        <p style="color: var(--text-muted); font-size: 12.5px;">
                            ${this.escapeHtml(isAr ? 'تحميل المدربين حسب فترات العمل (صباحية ومسائية) وتوليد التكويد الذكي وإزالة الحصص خارج فترة العمل.' : 'Filter instructors by morning/evening shifts, auto-code, and remove slots outside approved shifts.')}
                        </p>
                    </div>
                    <div style="display: flex; gap: 8px;">
                        <button class="btn btn-outline btn-sm" data-action="switch-tab" data-tab-target="coding">📝 ${this.escapeHtml(isAr ? 'لوحة إدارة المدربين' : 'Instructors Dashboard')}</button>
                        <button class="btn btn-outline btn-sm" data-action="reset-all-data">🔄 ${this.escapeHtml(isAr ? 'استعادة البيانات الأصلية' : 'Restore Initial Data')}</button>
                    </div>
                </div>
                ${prominentCodingCardHtml}
                ${periodFilterToolbar}
                ${pillsHtml}
                ${contentHtml}
            </div>
        `;
    }

    /* ================= طي وإظهار نموذج التكويد البارز ================= */
    toggleCodingFormCollapse() {
        this.isCodingFormExpanded = !this.isCodingFormExpanded;
        const bodyEl = document.getElementById('prominent-coding-body');
        const btnEl = document.getElementById('collapse-coding-form-btn');
        if (bodyEl) bodyEl.style.display = this.isCodingFormExpanded ? 'block' : 'none';
        if (btnEl) btnEl.innerText = this.isCodingFormExpanded ? '🔼 إخفاء النموذج' : '🔽 إظهار نموذج التسجيل';
    }

    /* ================= تحديث المعاينة الحية لنموذج التكويد البارز ================= */
    updateInlinePreview() {
        const catEl = document.getElementById('inline-inst-category');
        const shiftEl = document.getElementById('inline-inst-shift');
        const codeEl = document.getElementById('inline-preview-code');
        const descEl = document.getElementById('inline-preview-desc');
        if (!catEl || !shiftEl || !codeEl || !descEl) return;

        const isAr = this.lang === 'ar';
        const cat = catEl.value;
        let sh = shiftEl.value;

        if (cat === 'MC') {
            if (sh !== 'S1' && sh !== 'S2' && sh !== 'FIX') {
                shiftEl.value = 'FIX';
                sh = 'FIX';
            }
            if (sh === 'S1') {
                codeEl.innerText = 'MC-S1';
                descEl.innerHTML = isAr 
                    ? '🏍️ <strong>دراجة نارية (صباحي إدارة):</strong> 13 حصة (الحصص <strong>1 إلى 13</strong> | مدة 30 دقيقة | سعة 26)'
                    : 'Motorcycle HQ Morning: 13 slots (1 to 13 | 30 mins | 26 cap)';
            } else if (sh === 'S2') {
                codeEl.innerText = 'MC-S2';
                descEl.innerHTML = isAr 
                    ? '🏍️ <strong>دراجة نارية (مسائي إدارة):</strong> 13 حصة (الحصص <strong>14 إلى 26</strong> | مدة 30 دقيقة | سعة 26)'
                    : 'Motorcycle HQ Evening: 13 slots (14 to 26 | 30 mins | 26 cap)';
            } else {
                codeEl.innerText = 'MC-FIX';
                descEl.innerHTML = isAr 
                    ? '🏍️ <strong>دراجة نارية (فترة الفرع):</strong> 12 حصة (الحصص <strong>6 إلى 17</strong> | مدة 30 دقيقة | سعة 24)'
                    : 'Motorcycle Branch Fixed: 12 slots (6 to 17 | 30 mins | 24 cap)';
            }
        } else if (cat === 'HT' || cat === 'HB' || cat === 'LB') {
            const isBus = (cat === 'HB' || cat === 'LB');
            const prefix = isBus ? 'HBFM' : 'HTFM';
            const catName = isBus ? (isAr ? 'باص ثقيل' : 'Heavy Bus') : (isAr ? 'شاحنة ثقيلة' : 'Heavy Truck');
            if (sh === 'FIX') { shiftEl.value = 'S1'; sh = 'S1'; }
            if (sh === 'S1') {
                codeEl.innerText = `${prefix}-S1`;
                descEl.innerHTML = isAr 
                    ? `🌅 <strong>${this.escapeHtml(catName)} (صباحي):</strong> 12 حصة (الحصص <strong>1 إلى 12</strong> | مدة الحصة 30 دقيقة | سعة 24)`
                    : `Morning Shift: 12 slots (Slots 1 to 12 | 30 mins | 24 cap)`;
            } else {
                codeEl.innerText = `${prefix}-S2`;
                descEl.innerHTML = isAr 
                    ? `🌇 <strong>${this.escapeHtml(catName)} (مسائي):</strong> 12 حصة (الحصص <strong>13 إلى 24</strong> | مدة الحصة 30 دقيقة | سعة 24)`
                    : `Evening Shift: 12 slots (Slots 13 to 24 | 30 mins | 24 cap)`;
            }
        } else {
            if (sh === 'FIX') { shiftEl.value = 'S1'; sh = 'S1'; }
            const masterEntry = (typeof SDIMasterRoster !== 'undefined') ? SDIMasterRoster.lookup(document.getElementById('inline-inst-id')?.value, document.getElementById('inline-inst-name')?.value) : null;
            const isFem = masterEntry ? masterEntry.gender === 'female' : false;
            const suffix = isFem ? '-F' : '';
            if (sh === 'S1') {
                codeEl.innerText = `${cat}-S1${suffix}`;
                descEl.innerHTML = isFem
                    ? (isAr ? '👩 <strong>سيدات (صباحي):</strong> 9 حصص (الحصص <strong>1 إلى 9</strong> | مدة 40 دقيقة | سعة 18)' : 'Female Morning: 9 slots (1 to 9 | 18 cap)')
                    : (isAr ? '🌅 <strong>مركبة خفيفة (صباحي):</strong> 10 حصص (الحصص <strong>1 إلى 10</strong> | مدة 40 دقيقة | سعة 20)' : 'Morning Shift: 10 slots (1 to 10 | 20 cap)');
            } else {
                codeEl.innerText = `${cat}-S2${suffix}`;
                descEl.innerHTML = isFem
                    ? (isAr ? '👩 <strong>سيدات (مسائي):</strong> 9 حصص (الحصص <strong>11 إلى 19</strong> | مدة 40 دقيقة | سعة 18)' : 'Female Evening: 9 slots (11 to 19 | 18 cap)')
                    : (isAr ? '🌇 <strong>مركبة خفيفة (مسائي):</strong> 10 حصص (الحصص <strong>11 إلى 20</strong> | مدة 40 دقيقة | سعة 20)' : 'Evening Shift: 10 slots (11 to 20 | 20 cap)');
            }
        }
    }

    /* ================= حفظ المدرب من النموذج البارز ================= */
    saveInstructorFromInline() {
        const name = document.getElementById('inline-inst-name')?.value.trim();
        const id = document.getElementById('inline-inst-id')?.value.trim();
        const category = document.getElementById('inline-inst-category')?.value || 'LMFM';
        const shift = document.getElementById('inline-inst-shift')?.value || 'S1';

        if (!name || !id) {
            alert("يرجى إدخال اسم المدرب والرقم الوظيفي / الكود.");
            return;
        }

        const isAr = this.lang === 'ar';
        const shortName = name.split(' ').slice(0, 2).join(' ');

        const masterEntry = (typeof SDIMasterRoster !== 'undefined') ? SDIMasterRoster.lookup(id, name) : null;
        const isFem = masterEntry ? masterEntry.gender === 'female' : false;
        let shiftCode = '';
        let shiftName = '';
        let minSlot = 1;
        let maxSlot = 10;
        let vehicleType = '';
        let capacity = 20;

        if (category === 'MC') {
            vehicleType = isAr ? 'دراجة نارية (MC)' : 'Motorcycle (MC)';
            if (shift === 'S1') {
                shiftCode = 'MC-S1';
                shiftName = isAr ? 'فترة صباحية - إدارة (1 - 13)' : 'HQ Morning (1 - 13)';
                minSlot = 1;
                maxSlot = 13;
                capacity = 26;
            } else if (shift === 'S2') {
                shiftCode = 'MC-S2';
                shiftName = isAr ? 'فترة مسائية - إدارة (14 - 26)' : 'HQ Evening (14 - 26)';
                minSlot = 14;
                maxSlot = 26;
                capacity = 26;
            } else {
                shift = 'FIX';
                shiftCode = 'MC-FIX';
                shiftName = isAr ? 'فترة الفرع (6 - 17)' : 'Branch Shift (6 - 17)';
                minSlot = 6;
                maxSlot = 17;
                capacity = 24;
            }
        } else if (category === 'HT' || category === 'HB' || category === 'LB') {
            const isBus = (category === 'HB' || category === 'LB');
            const prefix = isBus ? 'HBFM' : 'HTFM';
            vehicleType = isBus ? (isAr ? 'باص ثقيل (HBFM)' : 'Heavy Bus (HBFM)') : (isAr ? 'شاحنة ثقيلة (HTFM)' : 'Heavy Truck (HTFM)');
            capacity = 24;
            if (shift === 'S2') {
                shiftCode = `${prefix}-S2`;
                shiftName = isAr ? 'الفترة الثانية (13 - 24) [12 حصة]' : 'Evening Shift (13 - 24)';
                minSlot = 13;
                maxSlot = 24;
            } else {
                shiftCode = `${prefix}-S1`;
                shiftName = isAr ? 'الفترة الأولى (1 - 12) [12 حصة]' : 'Morning Shift (1 - 12)';
                minSlot = 1;
                maxSlot = 12;
            }
        } else {
            vehicleType = category === 'LMFM' ? (isAr ? 'مركبة خفيفة عادي (LMFM)' : 'Light Motor - Manual') : (isAr ? 'مركبة خفيفة أوتوماتيك (LMFA)' : 'Light Motor - Auto');
            const suffix = isFem ? '-F' : '';
            if (isFem) {
                capacity = 18;
                if (shift === 'S2') {
                    shiftCode = `${category}-S2${suffix}`;
                    shiftName = isAr ? 'الفترة الثانية سيدات (11 - 19) [9 حصص]' : 'Female Evening (11 - 19)';
                    minSlot = 11;
                    maxSlot = 19;
                } else {
                    shiftCode = `${category}-S1${suffix}`;
                    shiftName = isAr ? 'الفترة الأولى سيدات (1 - 9) [9 حصص]' : 'Female Morning (1 - 9)';
                    minSlot = 1;
                    maxSlot = 9;
                }
            } else {
                capacity = 20;
                if (shift === 'S2') {
                    shiftCode = `${category}-S2${suffix}`;
                    shiftName = isAr ? 'الفترة الثانية (11 - 20) [10 حصص]' : 'Evening Shift (11 - 20)';
                    minSlot = 11;
                    maxSlot = 20;
                } else {
                    shiftCode = `${category}-S1${suffix}`;
                    shiftName = isAr ? 'الفترة الأولى (1 - 10) [10 حصص]' : 'Morning Shift (1 - 10)';
                    minSlot = 1;
                    maxSlot = 10;
                }
            }
        }

        const existing = this.instructors.find(i => i.id === id);
        if (existing) {
            existing.name = name;
            existing.shortName = shortName;
            existing.category = category;
            existing.vehicleType = vehicleType;
            existing.shift = shift;
            existing.shiftCode = shiftCode;
            existing.shiftName = shiftName;
            existing.minSlot = minSlot;
            existing.maxSlot = maxSlot;

            if (typeof SDIPdfParser !== 'undefined') {
                existing.slotsRows = SDIPdfParser.generateEmptySlotsRows(existing.fullSchedule, existing.minSlot, existing.maxSlot);
            }
            this.selectedInstId = id;
            this.showToast(`✅ تم تحديث وتكويد المدرب (${shortName}) وإزالة الحصص خارج ${shiftName}.`);
        } else {
            const maxSlotsCount = (category === 'HT' || category === 'HB' || category === 'LB') ? 24 : 20;
            const fullSchedule = [];
            for (let s = 1; s <= maxSlotsCount; s++) {
                fullSchedule.push({ slot: s, sat: 'empty', sun: 'empty' });
            }

            let slotsRows = [];
            if (typeof SDIPdfParser !== 'undefined') {
                slotsRows = SDIPdfParser.generateEmptySlotsRows(fullSchedule, minSlot, maxSlot);
            }

            const newInst = {
                id,
                name,
                shortName,
                category,
                vehicleType,
                shift,
                shiftCode,
                shiftName,
                capacity: (maxSlot - minSlot + 1) * 2,
                occupied: 0,
                empty: (maxSlot - minSlot + 1) * 2,
                rate: 0,
                minSlot,
                maxSlot,
                note: '',
                slotsRows,
                fullSchedule
            };

            this.instructors.push(newInst);
            this.selectedInstId = id;
            this.showToast(`✅ تم تسجيل وتكويد المدرب الجديد (${shortName} - ${shiftCode}) بنجاح.`);
        }

        if (shift === 'S1') this.activePeriodFilter = 'morning';
        else if (shift === 'S2') this.activePeriodFilter = 'evening';

        this.syncStateWithServer(`تسجيل وتكويد مدرب جديد (${shortName} - ${shiftCode})`);
        this.clearInlineForm();
        this.refresh();
    }

    clearInlineForm() {
        const nameEl = document.getElementById('inline-inst-name');
        const idEl = document.getElementById('inline-inst-id');
        if (nameEl) nameEl.value = '';
        if (idEl) idEl.value = '';
        this.updateInlinePreview();
    }

    /* ================= تصفية الفترات (صباحي / مسائي / الكل) ================= */
    setPeriodFilter(filter) {
        this.activePeriodFilter = filter;
        const periodInsts = this.getFilteredInstructors();

        // إذا كان المدرب المختار حالياً غير موجود في الفترة المحددة، نختار أول مدرب في الفترة تلقائياً
        if (this.selectedInstId !== 'all') {
            const exists = periodInsts.some(i => i.id === this.selectedInstId);
            if (!exists && periodInsts.length > 0) {
                this.selectedInstId = periodInsts[0].id;
            }
        }

        const stats = this.computeStats();
        this.renderInteractiveEditor(stats);

        const nameMap = { 
            morning: 'الفترة الصباحية (الأولى)', 
            evening: 'الفترة المسائية (الثانية)', 
            all: 'جميع الفترات (كامل اليوم)' 
        };
        this.showToast(`تم تحميل مدربي: ${nameMap[filter]} (${periodInsts.length} مدرب)`);
    }

    /* ================= اختيار المدرب في المحرر التفاعلي ================= */
    selectInstructor(id) {
        this.selectedInstId = id;
        const stats = this.computeStats();
        this.renderInteractiveEditor(stats);
    }

    /* ================= نافذة تسجيل وتكويد المدرب (Instructor Modal Logic) ================= */
    openInstructorModal(mode = 'create', instId = null) {
        const modal = document.getElementById('instructor-coding-modal');
        if (!modal) return;

        const titleEl = document.getElementById('modal-title');
        const modeEl = document.getElementById('modal-inst-mode');
        const origIdEl = document.getElementById('modal-original-id');
        const nameEl = document.getElementById('modal-inst-name');
        const shortNameEl = document.getElementById('modal-inst-shortname');
        const idEl = document.getElementById('modal-inst-id');
        const roleEl = document.getElementById('modal-inst-role');
        const genderEl = document.getElementById('modal-inst-gender');
        const catEl = document.getElementById('modal-inst-category');
        const shiftEl = document.getElementById('modal-inst-shift');
        const delBtn = document.getElementById('modal-delete-btn');

        modeEl.value = mode;

        if (mode === 'edit' && instId) {
            const inst = this.instructors.find(i => i.id === instId);
            if (!inst) return;

            titleEl.innerHTML = (this.lang === 'ar')
                ? `⚙️ تعديل بيانات وتكويد: <strong>${this.escapeHtml(inst.shortName || inst.name)}</strong>`
                : `⚙️ Edit Instructor Coding: <strong>${this.escapeHtml(inst.shortName || inst.name)}</strong>`;
            origIdEl.value = inst.id;
            nameEl.value = inst.name;
            shortNameEl.value = inst.shortName || '';
            idEl.value = inst.id;
            
            const isSup = this.isSupervisor(inst);
            const isAst = this.isAssistant(inst);
            if (roleEl) roleEl.value = isAst ? 'assistant' : (isSup ? 'supervisor' : 'instructor');
            if (genderEl) genderEl.value = (inst.gender === 'female') ? 'female' : 'male';
            if (catEl) catEl.value = inst.category || 'LMFM';
            if (shiftEl) shiftEl.value = isAst ? 'AST' : (isSup ? 'SUP' : (inst.shift || 'S1'));

            if (delBtn) delBtn.style.display = (this.instructors.length > 1) ? 'inline-block' : 'none';
        } else {
            titleEl.innerText = (this.lang === 'ar') ? '➕ تسجيل وتكويد مدرب جديد' : '➕ Register & Code New Instructor';
            origIdEl.value = '';
            nameEl.value = '';
            shortNameEl.value = '';
            idEl.value = String(Math.floor(100000 + Math.random() * 900000));
            if (roleEl) roleEl.value = 'instructor';
            if (genderEl) genderEl.value = 'male';
            if (catEl) catEl.value = 'LMFM';
            if (shiftEl) shiftEl.value = (this.activePeriodFilter === 'evening') ? 'S2' : 'S1';

            if (delBtn) delBtn.style.display = 'none';
        }

        this.updateModalCodePreview();
        this.showModal(modal);
    }

    closeInstructorModal() {
        this.hideModal(document.getElementById('instructor-coding-modal'));
    }

    updateModalCodePreview() {
        const roleEl = document.getElementById('modal-inst-role');
        const genderEl = document.getElementById('modal-inst-gender');
        const categoryEl = document.getElementById('modal-inst-category');
        const shiftEl = document.getElementById('modal-inst-shift');
        const badgeEl = document.getElementById('preview-shift-code');
        const descEl = document.getElementById('preview-shift-desc');

        if (!categoryEl || !shiftEl || !badgeEl || !descEl) return;

        const isAr = this.lang === 'ar';
        const role = roleEl ? roleEl.value : 'instructor';
        const gender = genderEl ? genderEl.value : 'male';
        const cat = categoryEl.value;
        let sh = shiftEl.value;

        if (role === 'assistant' || sh === 'AST') {
            shiftEl.value = 'AST';
            badgeEl.innerText = `AST-${cat}`;
            descEl.innerHTML = isAr 
                ? '🤝 <strong>مساعد مدرب:</strong> ليس لديه جدول تدريبي ثابت ولا يُسجل له عدد محدد من الحصص، بل الحصص التي يقوم بتدريبها هي العدد الذي يُسجل له فقط (الحصص المسجلة فقط وبدون أي حصص خالية).'
                : '🤝 <strong>Assistant Trainer:</strong> Flexible schedule without fixed slot cap. Only actually trained sessions are recorded, with zero empty slots.';
            return;
        }

        if (role === 'supervisor' || sh === 'SUP') {
            shiftEl.value = 'SUP';
            badgeEl.innerText = `SUP-${cat}`;
            descEl.innerHTML = isAr 
                ? '👔 <strong>مشرف / سوبرفايزر:</strong> ليس لديه جدول تدريبي ثابت (جدوله مرن). لا تُحسب له إلا الحصص المسجلة بالنظام فقط، وتكون سعته مساوية لعدد الحصص المسجلة وبدون أي حصص خالية.'
                : '👔 <strong>Supervisor:</strong> Flexible schedule without fixed template. Only actually recorded sessions count, with zero empty slots.';
            return;
        }

        if (cat === 'MC') {
            if (sh === 'S1') {
                badgeEl.innerText = 'MC-S1';
                descEl.innerHTML = isAr 
                    ? '🌅 <strong>دراجة نارية (فترة صباحية):</strong> 13 حصة (الحصص <strong>1 إلى 13</strong> | مدة الحصة 30 دقيقة | السعة 26 حصة)'
                    : 'Morning Shift: 13 slots (Slots <strong>1 to 13</strong> | 30 mins | 26 capacity)';
            } else if (sh === 'S2') {
                badgeEl.innerText = 'MC-S2';
                descEl.innerHTML = isAr 
                    ? '🌇 <strong>دراجة نارية (فترة مسائية):</strong> 13 حصة (الحصص <strong>14 إلى 26</strong> | مدة الحصة 30 دقيقة | السعة 26 حصة)'
                    : 'Evening Shift: 13 slots (Slots <strong>14 to 26</strong> | 30 mins | 26 capacity)';
            } else {
                shiftEl.value = 'FIX';
                badgeEl.innerText = 'MC-FIX';
                descEl.innerHTML = isAr 
                    ? '🏍️ <strong>دراجة نارية (فترة ثابتة بالفرع):</strong> 13 حصة تبدأ من الحصة <strong>6 إلى 17</strong> (مدة الحصة 30 دقيقة | السعة 26 حصة)'
                    : 'Motorcycle (Fixed Shift): 13 slots starting from <strong>6 to 17</strong> (30 min duration | 26 capacity)';
            }
        } else if (cat === 'HT' || cat === 'HB' || cat === 'LB') {
            const isHB = (cat === 'HB' || cat === 'LB');
            const prefix = isHB ? 'HBFM' : 'HTFM';
            const catName = isHB ? (isAr ? 'باص ثقيل (HBFM)' : 'Heavy Bus') : (isAr ? 'شاحنة ثقيلة' : 'Heavy Truck');
            if (sh === 'FIX' || sh === 'SUP' || sh === 'AST') { shiftEl.value = 'S1'; sh = 'S1'; }
            if (sh === 'S1') {
                badgeEl.innerText = `${prefix}-S1`;
                descEl.innerHTML = isAr 
                    ? `🌅 <strong>${this.escapeHtml(catName)} (صباحية):</strong> 12 حصة (الحصص <strong>1 إلى 12</strong> | مدة الحصة 30 دقيقة | السعة 24 حصة)`
                    : `Morning Shift: 12 slots (Slots <strong>1 to 12</strong> | 30 min duration | 24 capacity)`;
            } else {
                badgeEl.innerText = `${prefix}-S2`;
                descEl.innerHTML = isAr 
                    ? `🌇 <strong>${this.escapeHtml(catName)} (مسائية):</strong> 12 حصة (الحصص <strong>13 إلى 24</strong> | مدة الحصة 30 دقيقة | السعة 24 حصة)`
                    : `Evening Shift: 12 slots (Slots <strong>13 to 24</strong> | 30 min duration | 24 capacity)`;
            }
        } else {
            // المركبات الخفيفة
            if (sh === 'FIX' || sh === 'SUP' || sh === 'AST') { shiftEl.value = 'S1'; sh = 'S1'; }
            const isFem = (gender === 'female');
            if (isFem) {
                // جدول السيدات: 9 حصص يومياً (18 حصة معتمدة)
                if (sh === 'S1') {
                    badgeEl.innerText = `${cat}-S1-F`;
                    descEl.innerHTML = isAr 
                        ? '🌅 <strong>مركبة خفيفة (سيدات - صباحية):</strong> 9 حصص معتمدة (الحصص <strong>1 إلى 9</strong> | مدة 40 دقيقة | السعة الكلية 18 حصة)'
                        : 'Female Morning Shift: 9 slots (Slots <strong>1 to 9</strong> | 40 mins | Capacity 18 slots)';
                } else {
                    badgeEl.innerText = `${cat}-S2-F`;
                    descEl.innerHTML = isAr 
                        ? '🌇 <strong>مركبة خفيفة (سيدات - مسائية):</strong> 9 حصص معتمدة (الحصص <strong>11 إلى 19</strong> | مدة 40 دقيقة | السعة الكلية 18 حصة)'
                        : 'Female Evening Shift: 9 slots (Slots <strong>11 to 19</strong> | 40 mins | Capacity 18 slots)';
                }
            } else {
                // جدول الذكور: 10 حصص يومياً (20 حصة معتمدة)
                if (sh === 'S1') {
                    badgeEl.innerText = `${cat}-S1`;
                    descEl.innerHTML = isAr 
                        ? '🌅 <strong>مركبة خفيفة (ذكور - صباحية):</strong> 10 حصص معتمدة (الحصص <strong>1 إلى 10</strong> | مدة 40 دقيقة | السعة الكلية 20 حصة)'
                        : 'Morning Shift: 10 approved slots (Slots <strong>1 to 10</strong> | 40 mins | Approved Capacity 20 slots)';
                } else {
                    badgeEl.innerText = `${cat}-S2`;
                    descEl.innerHTML = isAr 
                        ? '🌇 <strong>مركبة خفيفة (ذكور - مسائية):</strong> 10 حصص معتمدة (الحصص <strong>11 إلى 20</strong> | مدة 40 دقيقة | السعة الكلية 20 حصة)'
                        : 'Evening Shift: 10 approved slots (Slots <strong>11 to 20</strong> | 40 mins | Approved Capacity 20 slots)';
                }
            }
        }
    }

    saveInstructorFromModal() {
        const mode = document.getElementById('modal-inst-mode').value;
        const origId = document.getElementById('modal-original-id').value;
        const name = document.getElementById('modal-inst-name').value.trim();
        const shortNameInput = document.getElementById('modal-inst-shortname').value.trim();
        const id = document.getElementById('modal-inst-id').value.trim();
        const role = document.getElementById('modal-inst-role')?.value || 'instructor';
        const gender = document.getElementById('modal-inst-gender')?.value || 'male';
        const category = document.getElementById('modal-inst-category').value;
        let shift = document.getElementById('modal-inst-shift').value;

        if (!name || !id) {
            alert("يرجى إدخال اسم المدرب والرقم الوظيفي / الكود.");
            return;
        }

        const isAr = this.lang === 'ar';
        const shortName = shortNameInput || name.split(' ').slice(0, 2).join(' ');
        const isAssistant = (role === 'assistant' || shift === 'AST');
        const isSupervisor = (role === 'supervisor' || shift === 'SUP');
        const isFlexible = isAssistant || isSupervisor;

        if (isAssistant) shift = 'AST';
        else if (isSupervisor) shift = 'SUP';

        const isFem = (gender === 'female');
        let shiftCode = '';
        let shiftName = '';
        let minSlot = 1;
        let maxSlot = 10;
        let vehicleType = '';
        let capacity = 20;

        if (isAssistant) {
            shiftCode = `AST-${category}`;
            shiftName = isAr ? 'مساعد مدرب (Assistant) - جدول مرن' : 'Assistant Trainer - Flexible';
            minSlot = 1;
            maxSlot = (category === 'HT' || category === 'HB' || category === 'LB' || category === 'MC') ? (category === 'MC' ? 26 : 24) : 20;
            vehicleType = category === 'MC' ? (isAr ? 'دراجة نارية (MC)' : 'Motorcycle (MC)') :
                          (category === 'HT' ? (isAr ? 'شاحنة ثقيلة (HTFM)' : 'Heavy Truck (HTFM)') :
                          ((category === 'HB' || category === 'LB') ? (isAr ? 'باص ثقيل (HBFM)' : 'Heavy Bus (HBFM)') :
                          (category === 'LMFM' ? (isAr ? 'خفيفة عادي (LMFM)' : 'Light Motor - Manual') : (isAr ? 'خفيفة أوتوماتيك (LMFA)' : 'Light Motor - Auto'))));
            capacity = 0;
        } else if (isSupervisor) {
            shiftCode = `SUP-${category}`;
            shiftName = isAr ? 'مشرف (Supervisor) - جدول مرن' : 'Supervisor - Flexible';
            minSlot = 1;
            maxSlot = (category === 'HT' || category === 'HB' || category === 'LB' || category === 'MC') ? (category === 'MC' ? 26 : 24) : 20;
            vehicleType = category === 'MC' ? (isAr ? 'دراجة نارية (MC)' : 'Motorcycle (MC)') :
                          (category === 'HT' ? (isAr ? 'شاحنة ثقيلة (HTFM)' : 'Heavy Truck (HTFM)') :
                          ((category === 'HB' || category === 'LB') ? (isAr ? 'باص ثقيل (HBFM)' : 'Heavy Bus (HBFM)') :
                          (category === 'LMFM' ? (isAr ? 'خفيفة عادي (LMFM)' : 'Light Motor - Manual') : (isAr ? 'خفيفة أوتوماتيك (LMFA)' : 'Light Motor - Auto'))));
            capacity = 0;
        } else if (category === 'MC') {
            capacity = 26;
            vehicleType = isAr ? 'دراجة نارية (MC)' : 'Motorcycle (MC)';
            if (shift === 'S1') {
                shiftCode = 'MC-S1';
                shiftName = isAr ? 'الفترة الأولى صباحي (1 - 13) [13 حصة]' : 'Morning Shift (1 - 13)';
                minSlot = 1;
                maxSlot = 13;
            } else if (shift === 'S2') {
                shiftCode = 'MC-S2';
                shiftName = isAr ? 'الفترة الثانية مسائي (14 - 26) [13 حصة]' : 'Evening Shift (14 - 26)';
                minSlot = 14;
                maxSlot = 26;
            } else {
                shift = 'FIX';
                shiftCode = 'MC-FIX';
                shiftName = isAr ? 'فترة الدراجة النارية الثابتة (6 - 17)' : 'Motorcycle Fixed (6 - 17)';
                minSlot = 6;
                maxSlot = 17;
            }
        } else if (category === 'HT' || category === 'HB' || category === 'LB') {
            const isHB = (category === 'HB' || category === 'LB');
            const prefix = isHB ? 'HBFM' : 'HTFM';
            vehicleType = isHB ? (isAr ? 'باص ثقيل (HBFM)' : 'Heavy Bus (HBFM)') : (isAr ? 'شاحنة ثقيلة (HTFM)' : 'Heavy Truck (HTFM)');
            capacity = 24;
            if (shift === 'S2') {
                shiftCode = `${prefix}-S2`;
                shiftName = isAr ? 'الفترة الثانية (13 - 24) [12 حصة]' : 'Evening Shift (13 - 24)';
                minSlot = 13;
                maxSlot = 24;
            } else {
                shiftCode = `${prefix}-S1`;
                shiftName = isAr ? 'الفترة الأولى (1 - 12) [12 حصة]' : 'Morning Shift (1 - 12)';
                minSlot = 1;
                maxSlot = 12;
            }
        } else {
            // المركبات الخفيفة
            vehicleType = category === 'LMFM' ? (isAr ? 'مركبة خفيفة عادي (LMFM)' : 'Light Motor - Manual') : (isAr ? 'مركبة خفيفة أوتوماتيك (LMFA)' : 'Light Motor - Auto');
            if (isFem) {
                // جدول السيدات: 9 حصص يومياً (18 سعة)
                capacity = 18;
                if (shift === 'S2') {
                    shiftCode = `${category}-S2-F`;
                    shiftName = isAr ? 'الفترة المسائية سيدات (11 - 19) [9 حصص]' : 'Female Evening (11 - 19)';
                    minSlot = 11;
                    maxSlot = 19;
                } else {
                    shiftCode = `${category}-S1-F`;
                    shiftName = isAr ? 'الفترة الصباحية سيدات (1 - 9) [9 حصص]' : 'Female Morning (1 - 9)';
                    minSlot = 1;
                    maxSlot = 9;
                }
            } else {
                // جدول الذكور: 10 حصص يومياً (20 سعة)
                capacity = 20;
                if (shift === 'S2') {
                    shiftCode = `${category}-S2`;
                    shiftName = isAr ? 'الفترة الثانية (11 - 20) [10 حصص]' : 'Evening Shift (11 - 20)';
                    minSlot = 11;
                    maxSlot = 20;
                } else {
                    shiftCode = `${category}-S1`;
                    shiftName = isAr ? 'الفترة الأولى (1 - 10) [10 حصص]' : 'Morning Shift (1 - 10)';
                    minSlot = 1;
                    maxSlot = 10;
                }
            }
        }

        if (mode === 'edit') {
            const inst = this.instructors.find(i => i.id === origId);
            if (!inst) return;

            if (id !== origId && this.instructors.some(i => i.id === id)) {
                alert(`الرقم الوظيفي / الكود (${id}) مسجل بالفعل لمدرب آخر.`);
                return;
            }

            inst.id = id;
            inst.name = name;
            inst.shortName = shortName;
            inst.category = category;
            inst.gender = gender;
            inst.role = role;
            inst.vehicleType = vehicleType;
            inst.shift = shift;
            inst.shiftCode = shiftCode;
            inst.shiftName = shiftName;
            inst.minSlot = minSlot;
            inst.maxSlot = maxSlot;
            inst.isSupervisor = isSupervisor;
            inst.isAssistant = isAssistant;

            if (isFlexible) {
                // قاعدة المساعد والمشرف: ليس لديه جدول تدريب ثابت (جدوله مرن وخالي من خانات الحصص الفارغة)
                // لا تحسب له إلا الحصص المسجلة بالنظام فقط، وتطهير كافة الحصص الفارغة
                if (Array.isArray(inst.fullSchedule)) {
                    inst.fullSchedule = inst.fullSchedule.filter(s => s && (s.sat === 'occupied' || s.sun === 'occupied'));
                    inst.fullSchedule.forEach(s => {
                        if (s.sat !== 'occupied') { s.sat = 'none'; s.origSat = 'none'; }
                        if (s.sun !== 'occupied') { s.sun = 'none'; s.origSun = 'none'; }
                    });
                } else {
                    inst.fullSchedule = [];
                }

                let occ = 0;
                inst.fullSchedule.forEach(s => {
                    if (s.sat === 'occupied') occ++;
                    if (s.sun === 'occupied') occ++;
                });

                inst.occupied = occ;
                inst.capacity = occ;
                inst.empty = 0;
                inst.rate = occ > 0 ? "100.0" : "0.0";
                inst.slotsRows = [];
                if (typeof SDIMasterRoster !== 'undefined') {
                    SDIMasterRoster.pruneSupervisorSchedule(inst);
                }
            } else {
                inst.capacity = capacity;
                const maxNeededSlot = (category === 'HT' || category === 'HB' || category === 'LB') ? 24 : 20;
                if (!inst.fullSchedule || inst.fullSchedule.length < maxNeededSlot) {
                    inst.fullSchedule = [];
                    for (let s = 1; s <= maxNeededSlot; s++) {
                        inst.fullSchedule.push({ slot: s, sat: 'empty', sun: 'empty' });
                    }
                }
                if (typeof SDIPdfParser !== 'undefined') {
                    inst.slotsRows = SDIPdfParser.generateEmptySlotsRows(inst.fullSchedule, inst.category, inst.shift, inst.gender);
                }
            }

            this.selectedInstId = id;
            const roleLabel = isAssistant ? (isAr ? 'مساعد المدرب' : 'Assistant Trainer') : (isSupervisor ? (isAr ? 'المشرف' : 'Supervisor') : (isFem ? (isAr ? 'المدربة' : 'Instructor') : (isAr ? 'المدرب' : 'Instructor')));
            this.showToast(`✅ تم تحديث بيانات وتكويد ${roleLabel} (${shortName}) بنجاح.`);

        } else {
            if (this.instructors.some(i => i.id === id)) {
                alert(`الرقم الوظيفي / الكود (${id}) مسجل بالفعل لمدرب آخر.`);
                return;
            }

            const maxSlotsCount = (category === 'HT' || category === 'HB' || category === 'LB') ? 24 : 20;
            const fullSchedule = [];
            if (!isFlexible) {
                for (let s = 1; s <= maxSlotsCount; s++) {
                    fullSchedule.push({ slot: s, sat: 'empty', sun: 'empty' });
                }
            }

            let slotsRows = [];
            if (!isFlexible && typeof SDIPdfParser !== 'undefined') {
                slotsRows = SDIPdfParser.generateEmptySlotsRows(fullSchedule, category, shift, gender);
            }

            const newInst = {
                id,
                name,
                shortName,
                gender,
                role,
                category,
                vehicleType,
                shift,
                shiftCode,
                shiftName,
                isSupervisor,
                isAssistant,
                capacity: isFlexible ? 0 : capacity,
                occupied: 0,
                empty: isFlexible ? 0 : capacity,
                rate: "0.0",
                minSlot,
                maxSlot,
                note: '',
                slotsRows: isFlexible ? [] : slotsRows,
                fullSchedule
            };

            this.instructors.push(newInst);
            this.selectedInstId = id;
            const roleLabel = isAssistant ? (isAr ? 'مساعد المدرب' : 'Assistant Trainer') : (isSupervisor ? (isAr ? 'المشرف' : 'Supervisor') : (isFem ? (isAr ? 'المدربة' : 'Instructor') : (isAr ? 'المدرب' : 'Instructor')));
            this.showToast(`✅ تم تسجيل وتكويد ${roleLabel} الجديد (${shortName} - ${shiftCode}) بنجاح.`);
        }

        // مزامنة فورية مع سجل الملاك التدريبي المعتمد SDIMasterRoster
        if (typeof SDIMasterRoster !== 'undefined') {
            SDIMasterRoster.registerOrUpdate({
                id,
                name,
                shortName,
                gender,
                role,
                category,
                shift,
                shiftCode,
                approvedCapacity: capacity
            });
        }

        this.syncStateWithServer(`تعديل وتكويد بيانات المدرب (${shortName} - ${shiftCode})`);
        this.closeInstructorModal();
        this.refresh();
    }

    deleteInstructorFromModal() {
        const origId = document.getElementById('modal-original-id').value;
        if (this.instructors.length <= 1) {
            alert("لا يمكن حذف المدرب الوحيد في النظام.");
            return;
        }

        const inst = this.instructors.find(i => i.id === origId);
        if (!inst) return;

        if (confirm(`هل أنت متأكد من حذف المدرب "${inst.name}" (${inst.shiftCode}) نهائياً؟`)) {
            this.instructors = this.instructors.filter(i => i.id !== origId);
            this.syncStateWithServer(`حذف المدرب (${inst.shortName || inst.name}) من النظام`);
            this.selectedInstId = this.instructors[0].id;
            this.closeInstructorModal();
            this.refresh();
            this.showToast(`تم حذف المدرب (${inst.shortName || inst.name}) بنجاح.`);
        }
    }

    /* ================= حجز أو تفريغ أسبوع كامل لحصة SAT-THU ================= */
    toggleSatThu(instId, slotNumber, targetStatus) {
        const inst = this.instructors.find(i => i.id === instId);
        if (!inst) return;

        const slotItem = inst.fullSchedule.find(s => s.slot === slotNumber);
        if (!slotItem) return;

        slotItem.sat = targetStatus;
        slotItem.sun = targetStatus;

        if (typeof SDIPdfParser !== 'undefined') {
            inst.slotsRows = SDIPdfParser.generateEmptySlotsRows(inst.fullSchedule, inst.category, inst.shift, inst.gender);
        }

        const msg = targetStatus === 'occupied' ? 'حجز الحصة طوال الأسبوع (السبت-الخميس)' : 'تفريغ الحصة طوال الأسبوع';
        this.syncStateWithServer(`${msg} للحصة ${slotNumber} للمدرب (${inst.shortName || inst.name})`);
        this.showToast(`تم ${msg} للحصة ${slotNumber} للمدرب (${inst.shortName || inst.name})`);
        this.refresh();
    }

    /* ================= حجز أو تفريغ كافة حصص الوردية دفعة واحدة ================= */
    setShiftAllSlots(instId, targetStatus) {
        const inst = this.instructors.find(i => i.id === instId);
        if (!inst) return;

        inst.fullSchedule.forEach(s => {
            if (s.slot >= inst.minSlot && s.slot <= inst.maxSlot) {
                s.sat = targetStatus;
                s.sun = targetStatus;
            }
        });

        if (typeof SDIPdfParser !== 'undefined') {
            inst.slotsRows = SDIPdfParser.generateEmptySlotsRows(inst.fullSchedule, inst.category, inst.shift, inst.gender);
        }

        const msg = targetStatus === 'occupied' ? 'حجز كافة حصص الوردية' : 'تفريغ كافة حصص الوردية';
        this.syncStateWithServer(`${msg} للمدرب (${inst.shortName || inst.name})`);
        this.showToast(`تم ${msg} للمدرب (${inst.shortName || inst.name}) بنجاح.`);
        this.refresh();
    }

    /* ================= تغيير فترة عمل المدرب وتحديث تكويده ================= */
    changeInstructorShift(instId, newShift) {
        const inst = this.instructors.find(i => i.id === instId);
        if (!inst) return;

        inst.shift = newShift;
        const isFem = (inst.gender === 'female');

        if (inst.category === 'LMFA' || inst.category === 'LMFM') {
            if (isFem) {
                inst.capacity = 18;
                if (newShift === 'S2') {
                    inst.shiftName = "الفترة المسائية سيدات (11 - 19) [9 حصص | 18 سعة]";
                    inst.shiftCode = `${inst.category}-S2-F`;
                    inst.minSlot = 11;
                    inst.maxSlot = 19;
                } else {
                    inst.shiftName = "الفترة الصباحية سيدات (1 - 9) [9 حصص | 18 سعة]";
                    inst.shiftCode = `${inst.category}-S1-F`;
                    inst.minSlot = 1;
                    inst.maxSlot = 9;
                }
            } else {
                inst.capacity = 20;
                if (newShift === 'S2') {
                    inst.shiftName = "الفترة الثانية (11 - 20) [20 حصة]";
                    inst.shiftCode = `${inst.category}-S2`;
                    inst.minSlot = 11;
                    inst.maxSlot = 20;
                } else {
                    inst.shiftName = "الفترة الأولى (1 - 10) [20 حصة]";
                    inst.shiftCode = `${inst.category}-S1`;
                    inst.minSlot = 1;
                    inst.maxSlot = 10;
                }
            }
        } else if (inst.category === 'HT' || inst.category === 'HB' || inst.category === 'LB') {
            const isHB = (inst.category === 'HB' || inst.category === 'LB');
            const prefix = isHB ? 'HBFM' : 'HTFM';
            const catName = isHB ? 'باص ثقيل (HBFM)' : 'الشاحنة الثقيلة';
            inst.capacity = 24;
            if (newShift === 'S2') {
                inst.shiftName = `الفترة الثانية (${catName}: 13 - 24) [24 حصة]`;
                inst.shiftCode = `${prefix}-S2`;
                inst.minSlot = 13;
                inst.maxSlot = 24;
            } else {
                inst.shiftName = `الفترة الأولى (${catName}: 1 - 12) [24 حصة]`;
                inst.shiftCode = `${prefix}-S1`;
                inst.minSlot = 1;
                inst.maxSlot = 12;
            }
        } else if (inst.category === 'MC') {
            inst.capacity = 26;
            if (newShift === 'S1') {
                inst.shift = 'S1';
                inst.shiftName = "الفترة الأولى صباحي - المركز الرئيسي (1 - 13) [26 حصة]";
                inst.shiftCode = "MC-S1";
                inst.minSlot = 1;
                inst.maxSlot = 13;
            } else if (newShift === 'S2') {
                inst.shift = 'S2';
                inst.shiftName = "الفترة الثانية مسائي - المركز الرئيسي (14 - 26) [26 حصة]";
                inst.shiftCode = "MC-S2";
                inst.minSlot = 14;
                inst.maxSlot = 26;
            } else {
                inst.shift = 'FIX';
                inst.shiftName = "فترة الدراجة النارية الثابتة بالفرع (6 - 17) [26 حصة]";
                inst.shiftCode = "MC-FIX";
                inst.minSlot = 6;
                inst.maxSlot = 17;
            }
        }

        if (typeof SDIPdfParser !== 'undefined') {
            inst.slotsRows = SDIPdfParser.generateEmptySlotsRows(inst.fullSchedule, inst.category, inst.shift, inst.gender);
        }

        this.syncStateWithServer(`تعيين المدرب (${inst.shortName || inst.name}) على: ${inst.shiftName}`);
        this.showToast(`تم تعيين المدرب (${inst.shortName || inst.name}) على: ${inst.shiftName} (الكود: ${inst.shiftCode})`);
        this.refresh();
    }

    /* ================= تبديل الحصة في المحرر التفاعلي ================= */
    toggleSlot(instId, slotNumber, dayGroup) {
        const inst = this.instructors.find(i => i.id === instId);
        if (!inst) return;

        const slotItem = inst.fullSchedule.find(s => s.slot === slotNumber);
        if (!slotItem) return;

        const detailsKey = (dayGroup === 'sat') ? 'satDetails' : 'sunDetails';
        const current = slotItem[dayGroup];

        if (current === 'occupied') {
            slotItem[dayGroup] = 'empty';

            // إذا كانت الحصة دبل، تفريغ الحصة التابعة أيضاً
            if (slotItem[detailsKey]?.isDouble && !slotItem[detailsKey]?.isDoublePart2) {
                const nextSlot = inst.fullSchedule.find(s => s.slot === slotNumber + 1);
                if (nextSlot && nextSlot[detailsKey]?.isDoublePart2) {
                    nextSlot[dayGroup] = 'empty';
                    delete nextSlot[detailsKey];
                }
            } else if (slotItem[detailsKey]?.isDoublePart2) {
                // إذا تم تفريغ الحصة التابعة، تحويل الحصة الأصلية إلى عادية
                const prevSlot = inst.fullSchedule.find(s => s.slot === slotNumber - 1);
                if (prevSlot && prevSlot[detailsKey]) {
                    prevSlot[detailsKey].isDouble = false;
                    prevSlot[detailsKey].classType = 'R';
                }
            }

            delete slotItem[detailsKey];
        } else {
            slotItem[dayGroup] = 'occupied';
            slotItem[detailsKey] = {
                location: 'R', // افتراضي شارع
                isDouble: false,
                classType: 'R'
            };
        }

        if (typeof SDIPdfParser !== 'undefined') {
            inst.slotsRows = SDIPdfParser.generateEmptySlotsRows(inst.fullSchedule, inst.category, inst.shift, inst.gender);
        }

        const statusAr = slotItem[dayGroup] === 'occupied' ? 'مشغولة 🔒' : 'فارغة ✨';
        this.syncStateWithServer(`تغيير حصة ${slotNumber} (${dayGroup === 'sat' ? 'السبت' : 'الأحد'}) للمدرب (${inst.shortName || inst.name}) إلى ${statusAr}`);
        this.showToast(`تم تغيير حصة ${slotNumber} للمدرب (${inst.shortName || inst.name}) إلى: ${statusAr}`);
        this.refresh();
    }

    /* ================= تبديل مكان التدريب: ساحة Y أو شارع R ================= */
    toggleSlotLocation(instId, slotNumber, dayGroup) {
        const inst = this.instructors.find(i => i.id === instId);
        if (!inst) return;

        const slotItem = inst.fullSchedule.find(s => s.slot === slotNumber);
        if (!slotItem || slotItem[dayGroup] !== 'occupied') return;

        const detailsKey = (dayGroup === 'sat') ? 'satDetails' : 'sunDetails';
        if (!slotItem[detailsKey]) {
            slotItem[detailsKey] = { location: 'R', isDouble: false, classType: 'R' };
        }

        const currentLoc = slotItem[detailsKey].location || 'R';
        const newLoc = (currentLoc === 'Y') ? 'R' : 'Y';
        slotItem[detailsKey].location = newLoc;

        // قاعدة الدراجة النارية: تدريب الشارع (R) يسمح بطالب واحد فقط
        if (inst.category === 'MC' && newLoc === 'R' && slotItem[detailsKey].hasDualStudents) {
            slotItem[detailsKey].hasDualStudents = false;
            delete slotItem[detailsKey].student2Name;
            delete slotItem[detailsKey].student2Id;
            delete slotItem[detailsKey].student2Course;
            this.showToast(this.lang === 'ar' 
                ? '⚠️ تنبيه: تم التحويل إلى شارع (R). تدريب الشارع للدراجة النارية يسمح بطالب واحد فقط، تم إلغاء الطالب الثاني تلقائياً.' 
                : 'Warning: Switched to Road (R). Motorcycle Road allows 1 student only; 2nd student cleared.');
        }

        // إذا كانت حصة مزدوجة، مزامنة مكان الحصة التابعة
        if (slotItem[detailsKey].isDouble && !slotItem[detailsKey].isDoublePart2) {
            const nextSlot = inst.fullSchedule.find(s => s.slot === slotNumber + 1);
            if (nextSlot && nextSlot[detailsKey]) {
                nextSlot[detailsKey].location = newLoc;
            }
        }

        const locNameAr = (newLoc === 'Y') ? '🅿️ ساحة / باركنج (Yard)' : '🛣️ تدريب بالشارع (Road)';
        this.syncStateWithServer(`تغيير مكان تدريب حصة ${slotNumber} (${dayGroup}) للمدرب (${inst.shortName || inst.name}) إلى ${locNameAr}`);
        this.showToast(`تم تغيير مكان التدريب للحصة ${slotNumber} إلى: ${locNameAr}`);
        this.refresh();
    }

    /* ================= تبديل نوع الحصة: عادية R أو مزدوجة D ================= */
    toggleSlotClassType(instId, slotNumber, dayGroup) {
        const inst = this.instructors.find(i => i.id === instId);
        if (!inst) return;

        const slotItem = inst.fullSchedule.find(s => s.slot === slotNumber);
        if (!slotItem || slotItem[dayGroup] !== 'occupied') return;

        const detailsKey = (dayGroup === 'sat') ? 'satDetails' : 'sunDetails';
        if (!slotItem[detailsKey]) {
            slotItem[detailsKey] = { location: 'R', isDouble: false, classType: 'R' };
        }

        // قاعدة منع التسلسل: إذا كانت هذه الحصة جزءاً ثانياً لحصة دبل سابقة، يُمنع جعلها دبل إضافي
        if (slotItem[detailsKey].isDoublePart2) {
            this.showToast(this.lang === 'ar'
                ? `⚠️ غير مسموح: الحصة ${slotNumber} هي جزء ثانٍ لحصة مزدوجة بدأت في الحصة ${slotItem[detailsKey].parentSlot || (slotNumber - 1)}. الحصة المزدوجة حصتان فقط وممنوع إعطاء أكثر من حصتين لنفس المتدرب يومياً.`
                : `Warning: Slot ${slotNumber} is Part 2 of a double session. Max 2 slots per student per day allowed.`);
            return;
        }

        const currentlyDouble = !!slotItem[detailsKey].isDouble;

        if (!currentlyDouble) {
            // فحص الحد الأقصى للمتدرب (ممنوع أكثر من حصتين يومياً)
            const sName = slotItem[detailsKey].studentName;
            const sId = slotItem[detailsKey].studentId;
            if (sName || sId) {
                let otherSlotsCount = 0;
                this.instructors.forEach(otherInst => {
                    otherInst.fullSchedule.forEach(otherSlot => {
                        if (otherInst.id === instId && (otherSlot.slot === slotNumber || otherSlot.slot === slotNumber + 1)) return;
                        if (otherSlot[dayGroup] === 'occupied') {
                            const d = (dayGroup === 'sat') ? otherSlot.satDetails : otherSlot.sunDetails;
                            if (d) {
                                const matchId = sId && d.studentId && d.studentId === sId;
                                const clean1 = sName ? sName.replace(/\(حصة مزدوجة تابعة\)\s*/g, '').trim().toLowerCase() : '';
                                const clean2 = d.studentName ? d.studentName.replace(/\(حصة مزدوجة تابعة\)\s*/g, '').trim().toLowerCase() : '';
                                if (matchId || (clean1 && clean2 && clean1 === clean2)) otherSlotsCount++;
                            }
                        }
                    });
                });

                if (otherSlotsCount > 0) {
                    alert(this.lang === 'ar'
                        ? `⚠️ تنبيه رسمي: غير مسموح بتحويل هذه الحصة إلى مزدوجة!\nالمتدرب (${sName || sId}) لديه بالفعل ${otherSlotsCount} حصة مسجلة في هذا اليوم.\nوفق لوائح معهد الشارقة للسياقة، يُمنع إعطاء أكثر من حصتين (2 حصة) للمتدرب الواحد يومياً.`
                        : `Warning: Student already has ${otherSlotsCount} slots on this day. Max 2 classes per student per day.`);
                    return;
                }
            }

            // تحويل إلى حصة مزدوجة (حصتان فقط متتاليتان: slotNumber و slotNumber + 1)
            slotItem[detailsKey].isDouble = true;
            slotItem[detailsKey].classType = 'D';
            slotItem[detailsKey].isDoublePart1 = true;
            slotItem[detailsKey].isDoublePart2 = false;

            const nextSlot = inst.fullSchedule.find(s => s.slot === slotNumber + 1);
            if (nextSlot) {
                nextSlot[dayGroup] = 'occupied';
                nextSlot[detailsKey] = {
                    studentName: slotItem[detailsKey].studentName ? `(حصة مزدوجة تابعة) ${slotItem[detailsKey].studentName}` : 'حصة مزدوجة تابعة',
                    studentId: slotItem[detailsKey].studentId || '',
                    course: slotItem[detailsKey].course || inst.category,
                    location: slotItem[detailsKey].location || 'R',
                    isDouble: true,
                    classType: 'D',
                    isDoublePart1: false,
                    isDoublePart2: true,
                    parentSlot: slotNumber
                };
            }

            if (typeof SDIPdfParser !== 'undefined') {
                inst.slotsRows = SDIPdfParser.generateEmptySlotsRows(inst.fullSchedule, inst.category, inst.shift, inst.gender);
            }

            this.syncStateWithServer(`تحويل حصة ${slotNumber} للمدرب (${inst.shortName || inst.name}) إلى حصة مزدوجة (حصتان فقط)`);
            this.showToast(`⚡ تم تفعيل الحصة المزدوجة (Double Class): حجز الحصة ${slotNumber} والحصة ${slotNumber + 1} متتاليتين فقط (حصتان لنفس الطالب).`);
        } else {
            // إعادة إلى حصة عادية وتفريغ الحصة التابعة إن وجدت
            slotItem[detailsKey].isDouble = false;
            slotItem[detailsKey].classType = 'R';
            slotItem[detailsKey].isDoublePart1 = false;
            slotItem[detailsKey].isDoublePart2 = false;

            const nextSlot = inst.fullSchedule.find(s => s.slot === slotNumber + 1);
            if (nextSlot && nextSlot[detailsKey]?.isDoublePart2 && nextSlot[detailsKey]?.parentSlot === slotNumber) {
                nextSlot[dayGroup] = 'empty';
                delete nextSlot[detailsKey];
            }

            if (typeof SDIPdfParser !== 'undefined') {
                inst.slotsRows = SDIPdfParser.generateEmptySlotsRows(inst.fullSchedule, inst.category, inst.shift, inst.gender);
            }

            this.syncStateWithServer(`إعادة حصة ${slotNumber} للمدرب (${inst.shortName || inst.name}) إلى حصة عادية`);
            this.showToast(`تمت إعادة الحصة ${slotNumber} إلى حصة عادية (Regular) وتفريغ الحصة التابعة.`);
        }

        this.refresh();
    }

    /* ================= تبديل حالة التثبيت اليدوي (Fixed): مشغول - Fixed ================= */
    toggleSlotFixed(instId, slotNumber, dayGroup) {
        const inst = this.instructors.find(i => i.id === instId);
        if (!inst) return;

        const slotItem = inst.fullSchedule.find(s => s.slot === slotNumber);
        if (!slotItem || slotItem[dayGroup] !== 'occupied') return;

        const detailsKey = (dayGroup === 'sat') ? 'satDetails' : 'sunDetails';
        if (!slotItem[detailsKey]) {
            slotItem[detailsKey] = { location: 'R', isDouble: false, classType: 'R' };
        }

        slotItem[detailsKey].isFixed = !slotItem[detailsKey].isFixed;
        slotItem[detailsKey].note = slotItem[detailsKey].isFixed ? 'Fixed' : '';

        if (typeof SDIPdfParser !== 'undefined') {
            inst.slotsRows = SDIPdfParser.generateEmptySlotsRows(inst.fullSchedule, inst.category, inst.shift, inst.gender);
        }

        const newStatus = slotItem[detailsKey].isFixed 
            ? (this.lang === 'ar' ? 'مشغول - Fixed 📌 (مثبتة يدوياً)' : 'Occupied - Fixed 📌') 
            : (this.lang === 'ar' ? 'مشغول عادي 🔒' : 'Regular Occupied 🔒');

        this.syncStateWithServer(`تغيير حالة تثبيت حصة ${slotNumber} (${dayGroup}) للمدرب (${inst.shortName || inst.name}) إلى ${newStatus}`);
        this.showToast(this.lang === 'ar' 
            ? `تم تحديث الحصة ${slotNumber} إلى: ${newStatus}` 
            : `Slot ${slotNumber} updated to: ${newStatus}`);
        this.refresh();
    }

    /* ================= معالجة تغيير نوع الحصة في النافذة المنبثقة ================= */
    handleSlotModalTypeChange() {
        const typeEl = document.getElementById('slot-modal-type');
        const noticeEl = document.getElementById('double-class-notice');
        if (typeEl && noticeEl) {
            noticeEl.style.display = (typeEl.value === 'D') ? 'block' : 'none';
        }
    }

    /* ================= معالجة تغيير مكان التدريب في النافذة المنبثقة ================= */
    handleSlotModalLocationChange() {
        const instId = document.getElementById('slot-modal-inst-id').value;
        const inst = this.instructors.find(i => i.id === instId);
        const loc = document.getElementById('slot-modal-location').value;
        const mcSection = document.getElementById('slot-modal-mc-second-student-section');

        if (inst && inst.category === 'MC') {
            if (loc === 'Y') {
                if (mcSection) mcSection.style.display = 'block';
            } else {
                if (mcSection) mcSection.style.display = 'none';
                const s2Name = document.getElementById('slot-modal-student2-name')?.value.trim();
                if (s2Name) {
                    if (document.getElementById('slot-modal-student2-name')) document.getElementById('slot-modal-student2-name').value = '';
                    if (document.getElementById('slot-modal-student2-id')) document.getElementById('slot-modal-student2-id').value = '';
                    if (document.getElementById('slot-modal-student2-course')) document.getElementById('slot-modal-student2-course').value = '';
                    this.showToast(this.lang === 'ar' 
                        ? '⚠️ تنبيه: تدريب الشارع (Road) للدراجة النارية يسمح بطالب واحد فقط. تم إلغاء الطالب الثاني.' 
                        : 'Warning: Motorcycle Road allows only 1 student. 2nd student cleared.');
                }
            }
        } else {
            if (mcSection) mcSection.style.display = 'none';
        }
    }

    /* ================= مؤشر تفاصيل الطالب التفاعلي اللحظي (Hover Tooltip) ================= */
    showSlotTooltip(e, el) {
        if (!el) return;
        let tooltip = document.getElementById('sdi-global-tooltip');
        if (!tooltip) {
            tooltip = document.createElement('div');
            tooltip.id = 'sdi-global-tooltip';
            tooltip.className = 'sdi-floating-tooltip';
            document.body.appendChild(tooltip);
        }

        let sName = el.dataset.studentName || '';
        let sId = el.dataset.studentId || '';
        let s2Name = el.dataset.student2Name || '';
        let s2Id = el.dataset.student2Id || '';
        let course = el.dataset.course || '';
        let loc = el.dataset.location || 'R';
        let isFixed = el.dataset.isFixed === '1';
        let hasDual = el.dataset.hasDual === '1';
        const isAr = this.lang === 'ar';

        // محاولة الاستخراج اللحظي من المدرب إذا لم تكن البيانات مسجلة على الزر
        if ((!sName && !sId) && el.dataset.instId && el.dataset.slot) {
            const instId = el.dataset.instId;
            const slotNum = parseInt(el.dataset.slot, 10);
            const dayKey = el.dataset.day || 'sat';
            const inst = (this.instructors || []).find(i => String(i.id).trim() === String(instId).trim());
            if (inst && Array.isArray(inst.fullSchedule)) {
                const sObj = inst.fullSchedule.find(s => s.slot === slotNum);
                if (sObj) {
                    const d = (dayKey === 'sat') ? sObj.satDetails : sObj.sunDetails;
                    if (d && (d.studentName || d.studentId)) {
                        sName = d.studentName || '';
                        sId = d.studentId || '';
                        s2Name = d.student2Name || '';
                        s2Id = d.student2Id || '';
                        course = d.course || course;
                        loc = d.location || loc;
                        isFixed = !!d.isFixed;
                        hasDual = !!d.hasDualStudents;
                    }
                }
            }
        }

        const headerTitle = isFixed 
            ? (isAr ? '📌 مشغول - Fixed (مثبتة بالخطة)' : '📌 Occupied - Fixed') 
            : (isAr ? '🔒 حصة مشغولة' : '🔒 Occupied Slot');

        const locText = (loc === 'Y') 
            ? (isAr ? '🅿️ ساحة (Yard)' : '🅿️ Yard') 
            : (isAr ? '🛣️ شارع (Road)' : '🛣️ Road');

        let bodyHtml = '';
        if (hasDual && s2Name) {
            bodyHtml = `
                <div class="sdi-tooltip-student">
                    <div class="student-line">
                        <span class="label">👤 ${this.escapeHtml(isAr ? 'طالب 1:' : 'Student 1:')}</span>
                        <strong class="name">${this.escapeHtml(sName || '-')}</strong>
                        <span class="reg-id">🆔 ${this.escapeHtml(sId || '-')}</span>
                    </div>
                    <div class="student-line student2">
                        <span class="label">👥 ${this.escapeHtml(isAr ? 'طالب 2:' : 'Student 2:')}</span>
                        <strong class="name">${this.escapeHtml(s2Name)}</strong>
                        <span class="reg-id">🆔 ${this.escapeHtml(s2Id || '-')}</span>
                    </div>
                    <div class="dual-note">👥 ${this.escapeHtml(isAr ? 'دمج طالبين بساحة الدراجة النارية (مسموح)' : 'Dual students allowed in MC Yard')}</div>
                </div>
            `;
        } else {
            bodyHtml = `
                <div class="sdi-tooltip-student">
                    <div class="student-line">
                        <span class="label">👤 ${this.escapeHtml(isAr ? 'اسم الطالب:' : 'Student Name:')}</span>
                        <strong class="name">${this.escapeHtml(sName || (isAr ? 'غير مسجل' : 'N/A'))}</strong>
                    </div>
                    <div class="student-line">
                        <span class="label">🆔 ${this.escapeHtml(isAr ? 'رقم التسجيل / القيد:' : 'Registration No:')}</span>
                        <span class="reg-id">${sId ? `#${sId}` : (isAr ? 'غير مسجل' : 'N/A')}</span>
                    </div>
                </div>
            `;
        }

        tooltip.innerHTML = `
            <div class="sdi-tooltip-header">
                <span class="sdi-tooltip-title">${headerTitle}</span>
                <span class="sdi-tooltip-pill ${this.escapeHtml(loc === 'Y' ? 'yard' : 'road')}">${locText}</span>
            </div>
            ${bodyHtml}
            <div class="sdi-tooltip-meta">
                <span>${this.escapeHtml(isAr ? 'كود الدورة:' : 'Course:')} <strong>${this.escapeHtml(course || '-')}</strong></span>
                ${isFixed ? `<span class="fixed-tag">📌 Fixed</span>` : ''}
            </div>
        `;

        tooltip.style.right = 'auto';
        tooltip.style.bottom = 'auto';
        tooltip.style.display = 'block';
        tooltip.style.visibility = 'visible';
        tooltip.style.opacity = '1';
        this.moveSlotTooltip(e);
    }

    moveSlotTooltip(e) {
        const tooltip = document.getElementById('sdi-global-tooltip');
        if (!tooltip || tooltip.style.display === 'none') return;

        const offset = 14;
        let x = e.clientX + offset;
        let y = e.clientY + offset;

        const tooltipWidth = tooltip.offsetWidth || 270;
        const tooltipHeight = tooltip.offsetHeight || 120;

        if (x + tooltipWidth > window.innerWidth - 10) {
            x = e.clientX - tooltipWidth - offset;
        }
        if (y + tooltipHeight > window.innerHeight - 10) {
            y = e.clientY - tooltipHeight - offset;
        }

        tooltip.style.left = `${Math.max(10, x)}px`;
        tooltip.style.top = `${Math.max(10, y)}px`;
    }

    hideSlotTooltip() {
        const tooltip = document.getElementById('sdi-global-tooltip');
        if (tooltip) {
            tooltip.style.display = 'none';
            tooltip.style.visibility = 'hidden';
        }
    }

    /* ================= نافذة تعديل تفاصيل الحصة ================= */
    openSlotModal(instId, slotNumber, dayGroup) {
        const inst = this.instructors.find(i => i.id === instId);
        if (!inst) return;

        const slotItem = inst.fullSchedule.find(s => s.slot === slotNumber);
        if (!slotItem) return;

        const detailsKey = (dayGroup === 'sat') ? 'satDetails' : 'sunDetails';
        const details = slotItem[detailsKey] || {};

        document.getElementById('slot-modal-inst-id').value = instId;
        document.getElementById('slot-modal-slot-num').value = slotNumber;
        document.getElementById('slot-modal-day-key').value = dayGroup;

        const dayName = (dayGroup === 'sat') ? 'السبت - الإثنين - الأربعاء' : 'الأحد - الثلاثاء - الخميس';
        const sub = document.getElementById('slot-modal-subtitle');
        if (sub) {
            let subHtml = `المدرب: <strong>${this.escapeHtml(inst.name)}</strong> | الفئة: <strong>${this.escapeHtml(inst.category)}</strong> | الحصة ${this.escapeHtml(slotNumber)} (${dayName})`;
            if (details.isDoublePart2) {
                subHtml += `<br><span style="color:var(--text-orange-accent); font-weight:700;">⚠️ هذه الحصة جزء ثانٍ لحصة مزدوجة تابعة للحصة #${details.parentSlot || (slotNumber - 1)}. الحصص المزدوجة حصتان فقط وممنوع تمديدها.</span>`;
            }
            sub.innerHTML = subHtml;
        }

        document.getElementById('slot-modal-student-name').value = details.studentName || '';
        document.getElementById('slot-modal-student-id').value = details.studentId || '';
        document.getElementById('slot-modal-course').value = details.course || (inst.category === 'MC' ? 'MCFM15R' : (inst.category + '30R'));
        
        const locVal = details.location || 'R';
        document.getElementById('slot-modal-location').value = locVal;

        const typeSelect = document.getElementById('slot-modal-type');
        const optD = typeSelect ? typeSelect.querySelector('option[value="D"]') : null;
        if (optD) {
            if (details.isDoublePart2) {
                optD.disabled = true;
                optD.title = 'ممنوع تمديد الحصة المزدوجة لأكثر من حصتين';
            } else {
                optD.disabled = false;
                optD.title = '';
            }
        }
        if (typeSelect) typeSelect.value = details.isDouble ? 'D' : 'R';
        this.handleSlotModalTypeChange();

        // تهيئة قسم الطالب الثاني (مسموح به حصراً في ساحة الدراجة النارية Yard - Y)
        const mcSection = document.getElementById('slot-modal-mc-second-student-section');
        const s2NameInput = document.getElementById('slot-modal-student2-name');
        const s2IdInput = document.getElementById('slot-modal-student2-id');
        const s2CourseInput = document.getElementById('slot-modal-student2-course');

        if (s2NameInput) s2NameInput.value = details.student2Name || '';
        if (s2IdInput) s2IdInput.value = details.student2Id || '';
        if (s2CourseInput) s2CourseInput.value = details.student2Course || 'MCFM15R';

        if (mcSection) {
            if (inst.category === 'MC' && locVal === 'Y') {
                mcSection.style.display = 'block';
            } else {
                mcSection.style.display = 'none';
            }
        }

        const fixedEl = document.getElementById('slot-modal-fixed');
        if (fixedEl) fixedEl.checked = !!details.isFixed;

        this.showModal(document.getElementById('slot-details-modal'));
    }

    closeSlotModal() {
        this.hideModal(document.getElementById('slot-details-modal'));
    }

    saveSlotModal() {
        const instId = document.getElementById('slot-modal-inst-id').value;
        const slotNumber = parseInt(document.getElementById('slot-modal-slot-num').value, 10);
        const dayGroup = document.getElementById('slot-modal-day-key').value;

        const inst = this.instructors.find(i => i.id === instId);
        if (!inst) return;

        const slotItem = inst.fullSchedule.find(s => s.slot === slotNumber);
        if (!slotItem) return;

        const detailsKey = (dayGroup === 'sat') ? 'satDetails' : 'sunDetails';
        const studentName = document.getElementById('slot-modal-student-name').value.trim();
        const studentId = document.getElementById('slot-modal-student-id').value.trim();
        const course = document.getElementById('slot-modal-course').value.trim().toUpperCase() || (inst.category === 'MC' ? 'MCFM15R' : 'LMFA30R');
        const location = document.getElementById('slot-modal-location').value;
        const classType = document.getElementById('slot-modal-type').value;
        const isDouble = (classType === 'D' || course.endsWith('D'));

        // فحص منع تمديد الحصة التابعة (Part 2) إلى دبل إضافي
        if (slotItem[detailsKey]?.isDoublePart2 && isDouble) {
            alert(this.lang === 'ar'
                ? '⚠️ غير مسموح: هذه الحصة هي جزء ثانٍ لحصة مزدوجة سابقة. الحصة المزدوجة حصتان فقط وممنوع تمديدها لحصة ثالثة.'
                : 'Warning: This slot is Part 2 of a double class. Extending beyond 2 slots is forbidden.');
            return;
        }

        // قاعدة التحقق من الحد الأقصى للمتدرب الواحد: ممنوع إعطاء أكثر من حصتين (2 حصة) للمتدرب الواحد يومياً
        if (studentName || studentId) {
            let otherBookedSlots = 0;
            this.instructors.forEach(otherInst => {
                otherInst.fullSchedule.forEach(otherSlot => {
                    // استبعاد الحصة الحالية والحصة التابعة المباشرة لها
                    if (otherInst.id === instId && (otherSlot.slot === slotNumber || (isDouble && otherSlot.slot === slotNumber + 1))) {
                        return;
                    }
                    if (otherSlot[dayGroup] === 'occupied') {
                        const d = (dayGroup === 'sat') ? otherSlot.satDetails : otherSlot.sunDetails;
                        if (d) {
                            const matchId = studentId && d.studentId && d.studentId === studentId;
                            const clean1 = studentName ? studentName.replace(/\(حصة مزدوجة تابعة\)\s*/g, '').trim().toLowerCase() : '';
                            const clean2 = d.studentName ? d.studentName.replace(/\(حصة مزدوجة تابعة\)\s*/g, '').trim().toLowerCase() : '';
                            if (matchId || (clean1 && clean2 && clean1 === clean2)) {
                                otherBookedSlots++;
                            }
                        }
                    }
                });
            });

            const slotsToOccupy = isDouble ? 2 : 1;
            if (otherBookedSlots + slotsToOccupy > 2) {
                alert(this.lang === 'ar'
                    ? `⚠️ تنبيه رسمي: غير مسموح بحجز هذه الحصة للمتدرب!\n\nالمتدرب (${studentName || studentId}) لديه بالفعل ${otherBookedSlots} حصة مسجلة في هذا اليوم (${dayGroup === 'sat' ? 'السبت - الإثنين - الأربعاء' : 'الأحد - الثلاثاء - الخميس'}).\n\nوفق لوائح معهد الشارقة للسياقة، يُمنع إعطاء أكثر من حصتين (2 حصة) للمتدرب الواحد يومياً.`
                    : `Warning: Student already has ${otherBookedSlots} slots on this day. Max 2 slots per student per day allowed.`);
                return;
            }
        }

        const fixedEl = document.getElementById('slot-modal-fixed');
        const isFixed = fixedEl ? fixedEl.checked : false;

        // قراءة بيانات الطالب الثاني (خاصة بساحة الدراجة النارية Y فقط)
        const student2Name = document.getElementById('slot-modal-student2-name')?.value.trim() || '';
        const student2Id = document.getElementById('slot-modal-student2-id')?.value.trim() || '';
        const student2Course = document.getElementById('slot-modal-student2-course')?.value.trim().toUpperCase() || 'MCFM15R';
        const hasDualStudents = (inst.category === 'MC' && location === 'Y' && !!student2Name);

        // إذا كانت الحصة دبل سابقاً وتم تحويلها الآن إلى عادية (Regular)، تفريغ الحصة التابعة المرتبطة بها
        const wasDoublePart1 = !!slotItem[detailsKey]?.isDouble && !slotItem[detailsKey]?.isDoublePart2;
        if (wasDoublePart1 && !isDouble) {
            const nextSlot = inst.fullSchedule.find(s => s.slot === slotNumber + 1);
            if (nextSlot && nextSlot[detailsKey]?.isDoublePart2 && nextSlot[detailsKey]?.parentSlot === slotNumber) {
                nextSlot[dayGroup] = 'empty';
                delete nextSlot[detailsKey];
            }
        }

        slotItem[dayGroup] = 'occupied';
        slotItem[detailsKey] = {
            studentName: studentName,
            studentId: studentId,
            course: course,
            location: location,
            isDouble: isDouble,
            classType: isDouble ? 'D' : 'R',
            isDoublePart1: isDouble,
            isDoublePart2: false,
            isFixed: isFixed,
            note: isFixed ? 'Fixed' : '',
            hasDualStudents: hasDualStudents,
            student2Name: hasDualStudents ? student2Name : '',
            student2Id: hasDualStudents ? student2Id : '',
            student2Course: hasDualStudents ? student2Course : ''
        };

        // إذا تم تحديد حصة مزدوجة، حجز الحصة التالية تلقائياً (حصتان متتاليتان فقط: slotNumber و slotNumber + 1)
        if (isDouble) {
            const nextSlot = inst.fullSchedule.find(s => s.slot === slotNumber + 1);
            if (nextSlot) {
                nextSlot[dayGroup] = 'occupied';
                nextSlot[detailsKey] = {
                    studentName: studentName ? `(حصة مزدوجة تابعة) ${studentName}` : 'حصة مزدوجة تابعة',
                    studentId: studentId,
                    course: course,
                    location: location,
                    isDouble: true,
                    classType: 'D',
                    isDoublePart1: false,
                    isDoublePart2: true,
                    isFixed: isFixed,
                    note: isFixed ? 'Fixed' : '',
                    parentSlot: slotNumber
                };
            }
        }

        if (typeof SDIPdfParser !== 'undefined') {
            inst.slotsRows = SDIPdfParser.generateEmptySlotsRows(inst.fullSchedule, inst.category, inst.shift, inst.gender);
        }

        this.closeSlotModal();
        this.syncStateWithServer(`تحديث بيانات الحصة ${slotNumber} للمدرب (${inst.shortName || inst.name})`);
        this.showToast(`تم حفظ تفاصيل الحصة ${slotNumber} بنجاح.`);
        this.refresh();
    }

    /* ================= 4. تصيير صفحة إدارة وتكويد فترات المدربين ================= */
    renderCodingManager() {
        const container = document.getElementById('coding-manager-container');
        if (!container) return;

        const isAr = this.lang === 'ar';
        const totalInsts = this.instructors.length;
        const supervisorCount = this.instructors.filter(i => this.isSupervisor(i)).length;
        const assistantCount = this.instructors.filter(i => this.isAssistant(i)).length;
        const femaleCount = this.instructors.filter(i => i.gender === 'female' && !this.isFlexibleRole(i)).length;
        const maleCount = this.instructors.filter(i => !this.isFlexibleRole(i) && (i.gender === 'male' || !i.gender)).length;
        const morningCount = this.instructors.filter(i => !this.isFlexibleRole(i) && (i.shift === 'S1' || i.category === 'MC')).length;
        const eveningCount = this.instructors.filter(i => !this.isFlexibleRole(i) && i.shift === 'S2').length;

        let rowsHtml = '';
        if (totalInsts === 0) {
            rowsHtml = `
                <tr>
                    <td colspan="8" style="text-align: center; padding: 40px 15px; color:var(--text-muted); font-size: 13.5px;">
                        ${this.escapeHtml(isAr 
                            ? '✨ تم تصفير كافة المدربين بالكامل (0 مدربين). استخدم النموذج أعلاه لتسجيل وتكويد مدرب جديد أو ارفع ملف التدريب المعتمد.' 
                            : '✨ All instructors cleared (0 instructors). Use the form above to register and code an instructor or upload a schedule file.')}
                    </td>
                </tr>
            `;
        } else {
            this.instructors.forEach((inst) => {
                const isSup = this.isSupervisor(inst);
                const isAst = this.isAssistant(inst);
                const isFlex = this.isFlexibleRole(inst);
                const isFem = (inst.gender === 'female');
                const isMorning = inst.shift === 'S1' || (inst.category === 'MC' && inst.shift !== 'S2');

                let shiftBadge = '';
                if (isSup) {
                    shiftBadge = `<span style="background:#fef3c7; color:#92400e; padding:3px 8px; border-radius:4px; font-weight:700; font-size:11px;">👔 ${this.escapeHtml(isAr ? 'مشرف (تكليف طارئ)' : 'Supervisor (Ad-hoc)')}</span>`;
                } else if (isAst) {
                    shiftBadge = `<span style="background:#f3e8ff; color:var(--text-purple); padding:3px 8px; border-radius:4px; font-weight:700; font-size:11px;">🤝 ${this.escapeHtml(isAr ? 'مساعد مدرب (جدول مرن)' : 'Assistant (Flexible)')}</span>`;
                } else if (inst.category === 'MC') {
                    if (inst.shift === 'S2') {
                        shiftBadge = `<span class="shift-badge-evening">🏍️ ${this.escapeHtml(isAr ? 'مسائي إدارة (14-26 | 13 حصة)' : 'HQ Evening (14-26 | 13 slots)')}</span>`;
                    } else if (inst.shift === 'S1') {
                        shiftBadge = `<span class="shift-badge-morning">🏍️ ${this.escapeHtml(isAr ? 'صباحي إدارة (1-13 | 13 حصة)' : 'HQ Morning (1-13 | 13 slots)')}</span>`;
                    } else {
                        shiftBadge = `<span class="shift-badge-morning">🏍️ ${this.escapeHtml(isAr ? 'فترة فرعية (6-17 | 13 حصة)' : 'Branch Shift (6-17 | 13 slots)')}</span>`;
                    }
                } else if (inst.category === 'HB' || inst.category === 'HT' || inst.category === 'LB') {
                    const isBus = (inst.category === 'HB' || inst.category === 'LB');
                    const catLabel = isBus ? (isAr ? 'باص ثقيل' : 'Heavy Bus') : (isAr ? 'شاحنة ثقيلة' : 'Heavy Truck');
                    shiftBadge = inst.shift === 'S2'
                        ? `<span class="shift-badge-evening">🌇 ${isAr ? `مسائي (${catLabel} 13-24 | 12 حصة)` : `Evening (${catLabel} 13-24 | 12 slots)`}</span>`
                        : `<span class="shift-badge-morning">🌅 ${isAr ? `صباحي (${catLabel} 1-12 | 12 حصة)` : `Morning (${catLabel} 1-12 | 12 slots)`}</span>`;
                } else {
                    if (isFem) {
                        shiftBadge = inst.shift === 'S2'
                            ? `<span class="shift-badge-evening">🌇 ${this.escapeHtml(isAr ? 'مسائي سيدات (11-19 | 9 حصص)' : 'Female Evening (11-19 | 9 slots)')}</span>`
                            : `<span class="shift-badge-morning">🌅 ${this.escapeHtml(isAr ? 'صباحي سيدات (1-9 | 9 حصص)' : 'Female Morning (1-9 | 9 slots)')}</span>`;
                    } else {
                        shiftBadge = inst.shift === 'S2'
                            ? `<span class="shift-badge-evening">🌇 ${this.escapeHtml(isAr ? 'مسائي (11-20 | 10 حصص)' : 'Evening (11-20 | 10 slots)')}</span>`
                            : `<span class="shift-badge-morning">🌅 ${this.escapeHtml(isAr ? 'صباحي (1-10 | 10 حصص)' : 'Morning (1-10 | 10 slots)')}</span>`;
                    }
                }

                // شارة الصفة والجنس
                let roleGenderBadge = '';
                if (isSup) {
                    roleGenderBadge = `<span style="background:#fef3c7; color:#92400e; border:1px solid #fde68a; padding:2px 7px; border-radius:4px; font-weight:700; font-size:11px;">👔 ${this.escapeHtml(isAr ? 'مشرف / سوبرفايزر' : 'Supervisor')}</span>`;
                } else if (isAst) {
                    roleGenderBadge = `<span style="background:#f3e8ff; color:var(--text-purple); border:1px solid #e9d5ff; padding:2px 7px; border-radius:4px; font-weight:700; font-size:11px;">🤝 ${this.escapeHtml(isAr ? 'مساعد مدرب' : 'Assistant Trainer')}</span>`;
                } else if (isFem) {
                    roleGenderBadge = `<span style="background:#fce7f3; color:#be185d; border:1px solid #fbcfe8; padding:2px 7px; border-radius:4px; font-weight:700; font-size:11px;">👩 ${this.escapeHtml(isAr ? 'مدربة سيدة (9 حصص | 18 سعة)' : 'Female (9 slots | 18 cap)')}</span>`;
                } else {
                    roleGenderBadge = `<span style="background:#e0f2fe; color:#0369a1; border:1px solid #bae6fd; padding:2px 7px; border-radius:4px; font-weight:700; font-size:11px;">👨 ${this.escapeHtml(isAr ? 'مدرب رسمي' : 'Male Instructor')}</span>`;
                }

                const icon = inst.category === 'MC' ? '🏍️' : (inst.category === 'HT' ? '🚛' : ((inst.category === 'HB' || inst.category === 'LB') ? '🚌' : '🚗'));
                
                let shiftActionBtn = '';
                if (isFlex) {
                    shiftActionBtn = `<span style="font-size:11px; color:var(--text-purple); font-weight:bold;">${this.escapeHtml(isAr ? 'جدول مرن' : 'Flexible')}</span>`;
                } else if (inst.category === 'MC') {
                    const nextShift = inst.shift === 'FIX' ? 'S1' : (inst.shift === 'S1' ? 'S2' : 'FIX');
                    const nextLabel = inst.shift === 'FIX' ? (isAr ? 'صباحي إدارة' : 'HQ Morning') : (inst.shift === 'S1' ? (isAr ? 'مسائي إدارة' : 'HQ Evening') : (isAr ? 'فرعي' : 'Branch FIX'));
                    shiftActionBtn = `<button class="btn btn-outline btn-sm" style="font-size:11px; padding:3px 8px;" data-action="quick-switch-shift" data-inst-id="${this.escapeHtml(inst.id)}" data-value="${this.escapeHtml(nextShift)}" title="${isAr ? `تحويل إلى ${nextLabel}` : `Switch to ${nextLabel}`}">🔄 ${this.escapeHtml(nextLabel)}</button>`;
                } else {
                    shiftActionBtn = (inst.shift === 'S1'
                        ? `<button class="btn btn-outline btn-sm" style="font-size:11px; padding:3px 8px;" data-action="quick-switch-shift" data-inst-id="${this.escapeHtml(inst.id)}" data-value="S2" title="${this.escapeHtml(isAr ? 'تحويل هذا المدرب للفترة المسائية فورياً' : 'Switch instructor to evening shift')}">${this.t('btnSwitchEvening')}</button>`
                        : `<button class="btn btn-outline btn-sm" style="font-size:11px; padding:3px 8px;" data-action="quick-switch-shift" data-inst-id="${this.escapeHtml(inst.id)}" data-value="S1" title="${this.escapeHtml(isAr ? 'تحويل هذا المدرب للفترة الصباحية فورياً' : 'Switch instructor to morning shift')}">${this.t('btnSwitchMorning')}</button>`);
                }

                // حساب السعة والنطاق المعتمد
                let slotsRangeStr = '';
                if (isFlex) {
                    slotsRangeStr = `<span style="color:var(--text-purple); font-weight:700;">${this.escapeHtml(isAr ? 'الحصص المسجلة فقط (جدول مرن | 0 خالية)' : 'Recorded only (Flexible | 0 empty)')}</span>`;
                } else if (inst.category === 'MC') {
                    if (inst.shift === 'S2') {
                        slotsRangeStr = `<span style="color:var(--text-success); font-weight:700;">14 إلى 26 (13 حصة يومياً | 26 سعة)</span>`;
                    } else if (inst.shift === 'S1') {
                        slotsRangeStr = `<span style="color:var(--text-success); font-weight:700;">1 إلى 13 (13 حصة يومياً | 26 سعة)</span>`;
                    } else {
                        slotsRangeStr = `<span style="color:var(--text-success); font-weight:700;">6 إلى 17 (12 حصة يومياً | 24 سعة)</span>`;
                    }
                } else if (inst.category === 'HB' || inst.category === 'HT' || inst.category === 'LB') {
                    slotsRangeStr = inst.shift === 'S2'
                        ? `<span style="color:var(--text-success); font-weight:700;">13 إلى 24 (12 حصة يومياً | 24 سعة)</span>`
                        : `<span style="color:var(--text-success); font-weight:700;">1 إلى 12 (12 حصة يومياً | 24 سعة)</span>`;
                } else {
                    if (isFem) {
                        slotsRangeStr = inst.shift === 'S2'
                            ? `<span style="color:var(--text-success); font-weight:700;">11 إلى 19 (9 حصص يومياً | 18 سعة)</span>`
                            : `<span style="color:var(--text-success); font-weight:700;">1 إلى 9 (9 حصص يومياً | 18 سعة)</span>`;
                    } else {
                        slotsRangeStr = inst.shift === 'S2'
                            ? `<span style="color:var(--text-success); font-weight:700;">11 إلى 20 (10 حصص يومياً | 20 سعة)</span>`
                            : `<span style="color:var(--text-success); font-weight:700;">1 إلى 10 (10 حصص يومياً | 20 سعة)</span>`;
                    }
                }

                const autoBadge = inst.isAutoAdded 
                    ? `<span class="auto-added-badge" title="${this.t('badgeAutoAddedTitle')}">${this.t('badgeAutoAdded')}</span>` 
                    : '';

                rowsHtml += `
                    <tr>
                        <td style="font-weight: 800; font-family: monospace; color:var(--text-sky);">#${this.escapeHtml(inst.id)}</td>
                        <td>
                            <div style="display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap;">
                                <strong style="font-size: 13px; color: var(--text-main);">${this.escapeHtml(icon)} ${this.escapeHtml(inst.name)}</strong>
                                ${autoBadge}
                            </div>
                        </td>
                        <td>${roleGenderBadge}</td>
                        <td><span style="font-size: 12px; color:var(--text-secondary);">${this.escapeHtml(inst.vehicleType)}</span></td>
                        <td>${shiftBadge}</td>
                        <td><span class="smart-code-badge">${this.escapeHtml(inst.shiftCode)}</span></td>
                        <td><span style="font-size: 11.5px;">${this.escapeHtml(slotsRangeStr)}</span></td>
                        <td style="text-align: center;">
                            <div style="display: flex; gap: 6px; justify-content: center; align-items: center; flex-wrap: wrap;">
                                ${shiftActionBtn}
                                <button class="btn btn-outline btn-sm" style="font-size:11px; padding:3px 8px;" data-action="populate-coding" data-inst-id="${this.escapeHtml(inst.id)}" title="${this.escapeHtml(isAr ? 'تعديل بيانات وتكويد هذا المدرب' : 'Edit Instructor')}">
                                    ${this.t('btnEdit')}
                                </button>
                                <button class="btn btn-primary btn-sm" style="font-size:11px; padding:3px 8px;" data-action="open-instructor-schedule" data-inst-id="${this.escapeHtml(inst.id)}" title="${this.escapeHtml(isAr ? 'عرض جدول حصص هذا المدرب في المحرر' : 'View Instructor Schedule')}">
                                    ${this.t('btnSchedule')}
                                </button>
                                <button class="btn btn-danger btn-sm" style="font-size:11px; padding:3px 8px;" data-action="delete-instructor-quick" data-inst-id="${this.escapeHtml(inst.id)}" title="${this.escapeHtml(isAr ? 'حذف المدرب' : 'Delete')}" ${totalInsts <= 1 ? 'disabled' : ''}>
                                    ${this.t('btnDelete')}
                                </button>
                            </div>
                        </td>
                    </tr>
                `;
            });
        }

        container.innerHTML = `
            <div class="interactive-panel">
                <div class="official-header sdi-official-header" style="margin-bottom: 20px;">
                    <div class="official-header-top-bar">
                        <img src="assets/sdi-logo.png" alt="SDI Logo" class="official-header-logo" width="126" height="42" loading="lazy" decoding="async">
                        <div class="official-header-badge">
                            <span class="header-badge-dot"></span>
                            <span>${this.escapeHtml(isAr ? 'لوحة فترات العمل والتكويد' : 'Instructor Shifts Coding')}</span>
                        </div>
                    </div>
                    <div class="sdi-header-text-wrap">
                        <h1 class="header-main-title">${this.t('tab4HeaderTitle')}</h1>
                        <p class="header-sub-title">${this.t('tab4HeaderSub')}</p>
                    </div>
                </div>

                <!-- بطاقات إحصائيات الكادر التدريبي (KPIs) -->
                <div class="summary-cards-grid" style="display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; margin-bottom: 20px;">
                    <div class="summary-card" style="background: var(--bg-surface); border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px 16px; border-right: 4px solid #0369a1;">
                        <span style="font-size: 11.5px; color:var(--text-muted); font-weight: 700;">👥 ${this.t('tab4TotalKpi')}</span>
                        <div style="font-size: 22px; font-weight: 900; color:var(--text-main); margin-top: 4px;">${this.escapeHtml(totalInsts)}</div>
                        <span style="font-size: 11px; color:var(--text-sky);">${this.escapeHtml(isAr ? 'إجمالي المدربين والمشرفين' : 'Total staff')}</span>
                    </div>

                    <div class="summary-card" style="background: var(--bg-surface); border: 1px solid #f3e8ff; border-radius: 8px; padding: 12px 16px; border-right: 4px solid #9333ea;">
                        <span style="font-size: 11.5px; color:var(--text-purple); font-weight: 700;">👔 المشرفون ومساعدو المدربين</span>
                        <div style="font-size: 22px; font-weight: 900; color:var(--text-purple); margin-top: 4px;">${this.escapeHtml(supervisorCount + assistantCount)}</div>
                        <span style="font-size: 11px; color: var(--text-purple);">${isAr ? `مشرف: ${supervisorCount} | مساعد: ${assistantCount} (جدول مرن)` : `Sup: ${supervisorCount} | Ast: ${assistantCount} (Flexible)`}</span>
                    </div>

                    <div class="summary-card" style="background: var(--bg-surface); border: 1px solid #fbcfe8; border-radius: 8px; padding: 12px 16px; border-right: 4px solid #db2777;">
                        <span style="font-size: 11.5px; color: var(--text-pink); font-weight: 700;">👩 ${this.t('tab4FemaleKpi')}</span>
                        <div style="font-size: 22px; font-weight: 900; color: var(--text-pink); margin-top: 4px;">${this.escapeHtml(femaleCount)}</div>
                        <span style="font-size: 11px; color: var(--text-pink);">${this.escapeHtml(isAr ? '9 حصص يومياً (18 حصة معتمدة)' : '9 slots daily (18 cap)')}</span>
                    </div>

                    <div class="summary-card" style="background: var(--bg-surface); border: 1px solid #bae6fd; border-radius: 8px; padding: 12px 16px; border-right: 4px solid #0369a1;">
                        <span style="font-size: 11.5px; color:var(--text-sky); font-weight: 700;">👨 مدربين رسميين (ذكور)</span>
                        <div style="font-size: 22px; font-weight: 900; color:var(--text-sky); margin-top: 4px;">${this.escapeHtml(maleCount)}</div>
                        <span style="font-size: 11px; color:var(--text-sky);">${this.escapeHtml(isAr ? '10 حصص يومياً (20 حصة معتمدة)' : '10 slots daily (20 cap)')}</span>
                    </div>

                    <div class="summary-card" style="background: var(--bg-surface); border: 1px solid #bbf7d0; border-radius: 8px; padding: 12px 16px; border-right: 4px solid #15803d;">
                        <span style="font-size: 11.5px; color:var(--text-success); font-weight: 700;">🌅 وردية صباحية / مسائية</span>
                        <div style="font-size: 18px; font-weight: 900; color:var(--text-success); margin-top: 4px;">${this.escapeHtml(morningCount)} ص | ${this.escapeHtml(eveningCount)} م</div>
                        <span style="font-size: 11px; color:var(--text-success);">${this.escapeHtml(isAr ? 'توزيع الورديات الأساسية' : 'Primary shifts distribution')}</span>
                    </div>
                </div>

                <!-- بطاقة النموذج لتسجيل وتكويد مدرب جديد أو تعديل مدرب قائم -->
                <div class="prominent-coding-card">
                    <div class="prominent-coding-header">
                        <div style="display: flex; align-items: center; gap: 8px;">
                            <span style="font-size: 20px;">📝</span>
                            <strong style="font-size: 15px; color: var(--text-main);" id="tab4-form-title">
                                ${this.t('prominentFormTitle')}
                            </strong>
                        </div>
                        <span style="font-size: 11.5px; color:#0369a1; background: #e0f2fe; padding: 2px 8px; border-radius: 4px; font-weight: bold;">
                            ${this.t('prominentFormBadge')}
                        </span>
                    </div>

                    <div class="prominent-coding-body">
                        <form data-form="instructor-tab4" style="display: flex; flex-direction: column; gap: 14px;">
                            <div class="coding-form-grid" style="display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 12px;">
                                <div class="form-group">
                                    <label for="tab4-inst-name">${this.t('lblInstName')} <span style="color:var(--text-danger);">*</span></label>
                                    <input type="text" id="tab4-inst-name" class="form-control" placeholder="${this.escapeHtml(isAr ? 'مثال: Maqsood Ali Kachkol Amir' : 'e.g. Maqsood Ali')}" required data-input="tab4-preview">
                                </div>

                                <div class="form-group">
                                    <label for="tab4-inst-id">${this.t('lblInstId')} <span style="color:var(--text-danger);">*</span></label>
                                    <input type="text" id="tab4-inst-id" class="form-control" placeholder="${this.escapeHtml(isAr ? 'مثال: 102671' : 'e.g. 102671')}" required>
                                </div>

                                <div class="form-group">
                                    <label for="tab4-inst-role">${this.t('lblInstRole')} <span style="color:var(--text-danger);">*</span></label>
                                    <select id="tab4-inst-role" class="form-control" data-change="tab4-preview">
                                        <option value="instructor">🚗 مدرب تدريب رسمي (10 حصص خفيفة ذكور / 9 إناث / 12 ثقيل وباص / 13 دراجة)</option>
                                        <option value="assistant">🤝 مساعد مدرب (جدول مرن - الحصص المسجلة فقط | 0 خالية)</option>
                                        <option value="supervisor">👔 مشرف / سوبرفايزر (جدول مرن - الحصص المسجلة فقط | 0 خالية)</option>
                                    </select>
                                </div>

                                <div class="form-group">
                                    <label for="tab4-inst-gender">${this.t('lblInstGender')} <span style="color:var(--text-danger);">*</span></label>
                                    <select id="tab4-inst-gender" class="form-control" data-change="tab4-preview">
                                        <option value="male">👨 ذكر (10 حصص للمركبات الخفيفة | 20 سعة)</option>
                                        <option value="female">👩 سيدة / أنثى (9 حصص للمركبات الخفيفة | 18 سعة)</option>
                                    </select>
                                </div>

                                <div class="form-group">
                                    <label for="tab4-inst-category">${this.t('lblInstCategory')} <span style="color:var(--text-danger);">*</span></label>
                                    <select id="tab4-inst-category" class="form-control" data-change="tab4-preview">
                                        <option value="LMFM">${this.escapeHtml(isAr ? '🚗 مركبة خفيفة - جير عادي (LMFM - 40 د)' : '🚗 Light Motor - Manual (LMFM - 40m)')}</option>
                                        <option value="LMFA">${this.escapeHtml(isAr ? '🚙 مركبة خفيفة - أوتوماتيك (LMFA - 40 د)' : '🚙 Light Motor - Automatic (LMFA - 40m)')}</option>
                                        <option value="HB">${this.escapeHtml(isAr ? '🚌 باص ثقيل (HBFM - 12 حصة / 30 د)' : '🚌 Heavy Bus (HBFM - 12 slots / 30m)')}</option>
                                        <option value="HT">${this.escapeHtml(isAr ? '🚛 شاحنة ثقيلة (HTFM - 12 حصة / 30 د)' : '🚛 Heavy Truck (HTFM - 12 slots / 30m)')}</option>
                                        <option value="MC">${this.escapeHtml(isAr ? '🏍️ دراجة نارية (MC - 13 حصة / 30 د)' : '🏍️ Motorcycle (MC - 13 slots / 30m)')}</option>
                                    </select>
                                </div>

                                <div class="form-group">
                                    <label for="tab4-inst-shift">${this.t('lblInstShift')} <span style="color:var(--text-danger);">*</span></label>
                                    <select id="tab4-inst-shift" class="form-control" data-change="tab4-preview">
                                        <option value="S1">${this.escapeHtml(isAr ? '🌅 الفترة الصباحية (الأولى) - خفيف (1-10 ذكور / 1-9 إناث) أو ثقيل/باص (1-12) أو دراجة إدارة (1-13)' : '🌅 Morning Shift (1st) - Light (1-10 M / 1-9 F) | Heavy/Bus (1-12) | MC HQ (1-13)')}</option>
                                        <option value="S2">${this.escapeHtml(isAr ? '🌇 الفترة المسائية (الثانية) - خفيف (11-20 ذكور / 11-19 إناث) أو ثقيل/باص (13-24) أو دراجة إدارة (14-26)' : '🌇 Evening Shift (2nd) - Light (11-20 M / 11-19 F) | Heavy/Bus (13-24) | MC HQ (14-26)')}</option>
                                        <option value="FIX">${this.escapeHtml(isAr ? '⏱️ دراجة نارية - فترة الفرع (6 إلى 17 | 13 حصة معتمدة مدة 30 د)' : '⏱️ Motorcycle - Branch Shift (6 to 17 | 13 slots / 30m)')}</option>
                                        <option value="AST">${this.escapeHtml(isAr ? '🤝 مساعد مدرب (Assistant) - جدول مرن (الحصص المسجلة فقط)' : '🤝 Assistant - Flexible (Trained slots only)')}</option>
                                        <option value="SUP">${this.escapeHtml(isAr ? '👔 مشرف / سوبرفايزر (Supervisor) - جدول مرن (الحصص المسجلة فقط)' : '👔 Supervisor - Flexible (Trained slots only)')}</option>
                                    </select>
                                </div>
                            </div>

                            <!-- شريط المعاينة وزر الحفظ -->
                            <div style="display: flex; justify-content: space-between; align-items: center; background: var(--bg-muted); border: 1px solid #bbf7d0; border-radius: 8px; padding: 12px 16px; flex-wrap: wrap; gap: 10px;">
                                <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap;">
                                    <span style="font-size: 13px; font-weight: 800; color:var(--text-success);">${this.t('lblShiftCodePreview')}</span>
                                    <span id="tab4-preview-code" class="smart-code-badge">LMFM-S1</span>
                                    <span id="tab4-preview-desc" style="font-size: 12.5px; color:var(--text-success); font-weight: 600;">
                                        ${this.escapeHtml(isAr ? 'الحصص المعتمدة: 1 إلى 10 (10 حصص يومياً | السعة الكلية 20 حصة)' : 'Approved slots: 1 to 10 (10 slots daily | 20 capacity)')}
                                    </span>
                                </div>
                                <div style="display: flex; gap: 8px;">
                                    <button type="button" class="btn btn-outline btn-sm" data-action="clear-tab4-form">${this.t('btnClearFields')}</button>
                                    <button type="submit" class="btn btn-primary btn-sm">${this.t('btnSaveInstructor')}</button>
                                </div>
                            </div>
                        </form>
                    </div>
                </div>

                <!-- جدول المدربين المعتمدين -->
                <div style="margin-top: 24px;">
                    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; flex-wrap: wrap; gap: 8px;">
                        <div>
                            <strong style="font-size: 15px; color: var(--text-main);">👥 ${this.escapeHtml(isAr ? 'الكادر التدريبي المسجل' : 'Registered Instructors')} (${this.escapeHtml(totalInsts)} ${this.escapeHtml(isAr ? 'مدرب ومساعد ومشرف' : 'instructors, assistants & supervisors')}):</strong>
                            <span style="font-size: 12px; color:var(--text-muted); ${isAr ? 'margin-right: 8px;' : 'margin-left: 8px;'}">(${this.escapeHtml(isAr ? 'خفيف: ذكور 10 حصص (20 سعة) وإناث 9 حصص (18 سعة) | ثقيل وباص 12 حصة (24 سعة) | دراجة 13 حصة (26 سعة) | مساعد ومشرف جدول مرن' : 'Light: Male 10 slots (20 cap), Female 9 slots (18 cap) | Heavy & Bus 12 slots (24 cap) | MC 13 slots (26 cap) | Flexible Ast/Sup')})</span>
                        </div>
                        <div style="display: flex; gap: 10px; align-items: center;">
                            <span class="shift-badge-morning">🌅 ${this.escapeHtml(isAr ? 'الصباحي' : 'Morning')}: ${this.escapeHtml(morningCount)}</span>
                            <span class="shift-badge-evening">🌇 ${this.escapeHtml(isAr ? 'المسائي' : 'Evening')}: ${this.escapeHtml(eveningCount)}</span>
                        </div>
                    </div>

                    <table class="coding-table">
                        <thead>
                            <tr>
                                <th style="width: 9%;">${this.t('tab4TableStaffId')}</th>
                                <th style="width: 20%;">${this.t('tab4TableName')}</th>
                                <th style="width: 14%;">${this.t('tab4TableRoleGender')}</th>
                                <th style="width: 12%;">${this.t('tab4TableCat')}</th>
                                <th style="width: 14%;">${this.t('tab4TableShift')}</th>
                                <th style="width: 9%;">${this.t('tab4TableCode')}</th>
                                <th style="width: 13%;">${this.t('tab4TableRange')}</th>
                                <th style="width: 9%; text-align: center;">${this.t('tab4TableActions')}</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${rowsHtml}
                        </tbody>
                    </table>
                </div>
            </div>
        `;
    }

    updateTab4Preview() {
        const roleEl = document.getElementById('tab4-inst-role');
        const genderEl = document.getElementById('tab4-inst-gender');
        const catEl = document.getElementById('tab4-inst-category');
        const shiftEl = document.getElementById('tab4-inst-shift');
        const codeEl = document.getElementById('tab4-preview-code');
        const descEl = document.getElementById('tab4-preview-desc');
        if (!catEl || !shiftEl || !codeEl || !descEl) return;

        const isAr = this.lang === 'ar';
        const role = roleEl ? roleEl.value : 'instructor';
        const gender = genderEl ? genderEl.value : 'male';
        const cat = catEl.value;
        let sh = shiftEl.value;

        if (role === 'supervisor' || sh === 'SUP') {
            shiftEl.value = 'SUP';
            codeEl.innerText = `SUP-${cat}`;
            descEl.innerHTML = isAr
                ? '👔 <strong>مشرف / سوبرفايزر:</strong> جدول مرن ليس لديه سعة ثابتة، تحسب له الحصص المسندة فقط بمعدل إشغال 100% وبدون أي حصص خالية.'
                : '👔 <strong>Supervisor:</strong> Flexible schedule without fixed template; only assigned sessions count at 100% occupancy with zero empty slots.';
            return;
        }

        if (role === 'assistant' || sh === 'AST') {
            shiftEl.value = 'AST';
            codeEl.innerText = `AST-${cat}`;
            descEl.innerHTML = isAr
                ? '🤝 <strong>مساعد مدرب:</strong> جدول مرن ليس لديه سعة ثابتة، يُسجل له عدد الحصص التي يقوم بتدريبها فقط بمعدل إشغال 100% وبدون أي حصص خالية.'
                : '🤝 <strong>Assistant Trainer:</strong> Flexible schedule without fixed template; only trained sessions count at 100% occupancy with zero empty slots.';
            return;
        }

        if (cat === 'MC') {
            if (sh !== 'S1' && sh !== 'S2' && sh !== 'FIX') {
                shiftEl.value = 'FIX';
                sh = 'FIX';
            }
            if (sh === 'S1') {
                codeEl.innerText = 'MC-S1';
                descEl.innerHTML = isAr
                    ? '🏍️ <strong>دراجة نارية (فترة صباحية - الإدارة العليا):</strong> الحصص <strong>1 إلى 13</strong> (13 حصة يومياً | مدة 30 دقيقة | السعة الكلية 26 حصة)'
                    : '🏍️ <strong>Motorcycle (Morning - HQ):</strong> Slots <strong>1 to 13</strong> (13 slots daily | 30 mins | 26 total capacity)';
            } else if (sh === 'S2') {
                codeEl.innerText = 'MC-S2';
                descEl.innerHTML = isAr
                    ? '🏍️ <strong>دراجة نارية (فترة مسائية - الإدارة العليا):</strong> الحصص <strong>14 إلى 26</strong> (13 حصة يومياً | مدة 30 دقيقة | السعة الكلية 26 حصة)'
                    : '🏍️ <strong>Motorcycle (Evening - HQ):</strong> Slots <strong>14 to 26</strong> (13 slots daily | 30 mins | 26 total capacity)';
            } else {
                codeEl.innerText = 'MC-FIX';
                descEl.innerHTML = isAr
                    ? '🏍️ <strong>دراجة نارية (فترة الفرع الثابتة):</strong> الحصص <strong>6 إلى 17</strong> (12 حصة يومياً | مدة 30 دقيقة | السعة الكلية 24 حصة)'
                    : '🏍️ <strong>Motorcycle (Branch Shift):</strong> Slots <strong>6 to 17</strong> (12 slots daily | 30 mins | 24 total capacity)';
            }
        } else if (cat === 'HB' || cat === 'HT' || cat === 'LB') {
            if (sh === 'FIX' || sh === 'SUP' || sh === 'AST') { shiftEl.value = 'S1'; sh = 'S1'; }
            const isBus = (cat === 'HB' || cat === 'LB');
            const prefix = isBus ? 'HBFM' : 'HTFM';
            const catLabel = isBus ? (isAr ? 'باص ثقيل' : 'Heavy Bus') : (isAr ? 'شاحنة ثقيلة' : 'Heavy Truck');
            if (sh === 'S1') {
                codeEl.innerText = `${prefix}-S1`;
                descEl.innerHTML = isAr
                    ? `🚌 <strong>فترة صباحية (${catLabel}):</strong> الحصص <strong>1 إلى 12</strong> (12 حصة يومياً | مدة 30 دقيقة | السعة الكلية 24 حصة)`
                    : `Morning Shift (${catLabel}): Slots <strong>1 to 12</strong> (12 slots daily | 30 mins | 24 capacity)`;
            } else {
                codeEl.innerText = `${prefix}-S2`;
                descEl.innerHTML = isAr
                    ? `🚌 <strong>فترة مسائية (${catLabel}):</strong> الحصص <strong>13 إلى 24</strong> (12 حصة يومياً | مدة 30 دقيقة | السعة الكلية 24 حصة)`
                    : `Evening Shift (${catLabel}): Slots <strong>13 to 24</strong> (12 slots daily | 30 mins | 24 capacity)`;
            }
        } else {
            // المركبات الخفيفة LMFM / LMFA: إناث 9 حصص (18 سعة) وذكور 10 حصص (20 سعة)
            if (sh === 'FIX' || sh === 'SUP' || sh === 'AST') { shiftEl.value = 'S1'; sh = 'S1'; }
            const isFem = (gender === 'female');
            const suffix = isFem ? '-F' : '';

            if (sh === 'S1') {
                codeEl.innerText = `${cat}-S1${suffix}`;
                descEl.innerHTML = isFem
                    ? (isAr
                        ? `👩 <strong>فترة صباحية (مدربة سيدة):</strong> 9 حصص يومياً (الحصص <strong>1 إلى 9</strong> | مدة 40 دقيقة) | السعة الكلية 18 حصة.`
                        : `👩 <strong>Morning Shift (Female):</strong> 9 slots daily (Slots <strong>1 to 9</strong> | 40 mins) | Approved Capacity 18 slots.`)
                    : (isAr
                        ? `👨 <strong>فترة صباحية (مدرب رسمي):</strong> 10 حصص يومياً (الحصص <strong>1 إلى 10</strong> | مدة 40 دقيقة) | السعة الكلية 20 حصة.`
                        : `👨 <strong>Morning Shift (Male):</strong> 10 slots daily (Slots <strong>1 to 10</strong> | 40 mins) | Approved Capacity 20 slots.`);
            } else {
                codeEl.innerText = `${cat}-S2${suffix}`;
                descEl.innerHTML = isFem
                    ? (isAr
                        ? `👩 <strong>فترة مسائية (مدربة سيدة):</strong> 9 حصص يومياً (الحصص <strong>11 إلى 19</strong> | مدة 40 دقيقة) | السعة الكلية 18 حصة.`
                        : `👩 <strong>Evening Shift (Female):</strong> 9 slots daily (Slots <strong>11 to 19</strong> | 40 mins) | Approved Capacity 18 slots.`)
                    : (isAr
                        ? `👨 <strong>فترة مسائية (مدرب رسمي):</strong> 10 حصص يومياً (الحصص <strong>11 إلى 20</strong> | مدة 40 دقيقة) | السعة الكلية 20 حصة.`
                        : `👨 <strong>Evening Shift (Male):</strong> 10 slots daily (Slots <strong>11 to 20</strong> | 40 mins) | Approved Capacity 20 slots.`);
            }
        }
    }

    saveInstructorFromTab4() {
        const name = document.getElementById('tab4-inst-name')?.value.trim();
        const id = document.getElementById('tab4-inst-id')?.value.trim();
        const role = document.getElementById('tab4-inst-role')?.value || 'instructor';
        const gender = document.getElementById('tab4-inst-gender')?.value || 'male';
        const category = document.getElementById('tab4-inst-category')?.value || 'LMFM';
        let shift = document.getElementById('tab4-inst-shift')?.value || 'S1';

        if (!name || !id) {
            alert("يرجى إدخال اسم المدرب والرقم الوظيفي / الكود.");
            return;
        }

        const isAr = this.lang === 'ar';
        const shortName = name.split(' ').slice(0, 2).join(' ');
        const isSupervisor = (role === 'supervisor' || shift === 'SUP');
        const isAssistant = (role === 'assistant' || shift === 'AST');
        const isFlex = isSupervisor || isAssistant;

        if (isSupervisor) shift = 'SUP';
        if (isAssistant) shift = 'AST';

        const isFem = (gender === 'female');
        let shiftCode = '';
        let shiftName = '';
        let minSlot = 1;
        let maxSlot = 10;
        let vehicleType = '';
        let capacity = 20;

        if (isSupervisor) {
            shiftCode = `SUP-${category}`;
            shiftName = isAr ? 'مشرف (Supervisor) - تكليف طارئ' : 'Supervisor - Flexible';
            minSlot = 1;
            maxSlot = (category === 'HT' || category === 'HB' || category === 'LB') ? 24 : (category === 'MC' ? 26 : 20);
            vehicleType = category === 'MC' ? 'دراجة نارية (MC)' : (category === 'HT' ? 'شاحنة ثقيلة (HTFM)' : ((category === 'HB' || category === 'LB') ? 'باص ثقيل (HBFM)' : (category === 'LMFM' ? 'خفيفة عادي (LMFM)' : 'خفيفة أوتوماتيك (LMFA)')));
            capacity = 0;
        } else if (isAssistant) {
            shiftCode = `AST-${category}`;
            shiftName = isAr ? 'مساعد مدرب (Assistant) - جدول مرن' : 'Assistant Trainer - Flexible';
            minSlot = 1;
            maxSlot = (category === 'HT' || category === 'HB' || category === 'LB') ? 24 : (category === 'MC' ? 26 : 20);
            vehicleType = category === 'MC' ? 'دراجة نارية (MC)' : (category === 'HT' ? 'شاحنة ثقيلة (HTFM)' : ((category === 'HB' || category === 'LB') ? 'باص ثقيل (HBFM)' : (category === 'LMFM' ? 'خفيفة عادي (LMFM)' : 'خفيفة أوتوماتيك (LMFA)')));
            capacity = 0;
        } else if (category === 'MC') {
            vehicleType = 'دراجة نارية (MC)';
            if (shift === 'S1') {
                shiftCode = 'MC-S1';
                shiftName = isAr ? 'فترة صباحية - إدارة (1 - 13)' : 'HQ Morning (1 - 13)';
                minSlot = 1;
                maxSlot = 13;
                capacity = 26; // 13 حصة يومياً
            } else if (shift === 'S2') {
                shiftCode = 'MC-S2';
                shiftName = isAr ? 'فترة مسائية - إدارة (14 - 26)' : 'HQ Evening (14 - 26)';
                minSlot = 14;
                maxSlot = 26;
                capacity = 26; // 13 حصة يومياً
            } else {
                shift = 'FIX';
                shiftCode = 'MC-FIX';
                shiftName = isAr ? 'فترة الفرع (6 - 17)' : 'Branch Shift (6 - 17)';
                minSlot = 6;
                maxSlot = 17;
                capacity = 24; // 12 حصة يومياً
            }
        } else if (category === 'HT' || category === 'HB' || category === 'LB') {
            const isBus = (category === 'HB' || category === 'LB');
            const prefix = isBus ? 'HBFM' : 'HTFM';
            vehicleType = isBus ? 'باص ثقيل (HBFM)' : 'شاحنة ثقيلة (HTFM)';
            capacity = 24; // 12 حصة يومياً
            if (shift === 'S2') {
                shiftCode = `${prefix}-S2`;
                shiftName = 'الفترة الثانية (13 - 24)';
                minSlot = 13;
                maxSlot = 24;
            } else {
                shiftCode = `${prefix}-S1`;
                shiftName = 'الفترة الأولى (1 - 12)';
                minSlot = 1;
                maxSlot = 12;
            }
        } else {
            // المركبات الخفيفة: إناث 9 حصص يومياً (سعة 18)، ذكور 10 حصص يومياً (سعة 20)
            vehicleType = category === 'LMFM' ? 'خفيفة عادي (LMFM)' : 'خفيفة أوتوماتيك (LMFA)';
            const suffix = isFem ? '-F' : '';
            if (isFem) {
                capacity = 18;
                if (shift === 'S2') {
                    shiftCode = `${category}-S2${suffix}`;
                    shiftName = 'الفترة الثانية سيدات (11 - 19) [9 حصص]';
                    minSlot = 11;
                    maxSlot = 19;
                } else {
                    shiftCode = `${category}-S1${suffix}`;
                    shiftName = 'الفترة الأولى سيدات (1 - 9) [9 حصص]';
                    minSlot = 1;
                    maxSlot = 9;
                }
            } else {
                capacity = 20;
                if (shift === 'S2') {
                    shiftCode = `${category}-S2${suffix}`;
                    shiftName = 'الفترة الثانية (11 - 20) [10 حصص]';
                    minSlot = 11;
                    maxSlot = 20;
                } else {
                    shiftCode = `${category}-S1${suffix}`;
                    shiftName = 'الفترة الأولى (1 - 10) [10 حصص]';
                    minSlot = 1;
                    maxSlot = 10;
                }
            }
        }

        const existing = this.instructors.find(i => i.id === id);
        if (existing) {
            existing.name = name;
            existing.shortName = shortName;
            existing.category = category;
            existing.gender = gender;
            existing.role = role;
            existing.vehicleType = vehicleType;
            existing.shift = shift;
            existing.shiftCode = shiftCode;
            existing.shiftName = shiftName;
            existing.minSlot = minSlot;
            existing.maxSlot = maxSlot;
            existing.isSupervisor = isSupervisor;
            existing.isAssistant = isAssistant;
            existing.capacity = isFlex ? 0 : capacity;

            if (isFlex) {
                if (typeof SDIMasterRoster !== 'undefined') {
                    SDIMasterRoster.pruneSupervisorSchedule(existing);
                } else {
                    existing.slotsRows = [];
                    existing.empty = 0;
                }
            } else if (typeof SDIPdfParser !== 'undefined') {
                existing.slotsRows = SDIPdfParser.generateEmptySlotsRows(existing.fullSchedule, existing.category, existing.shift, existing.gender);
            }
            this.selectedInstId = id;
            const roleLabel = isSupervisor ? 'المشرف' : (isAssistant ? 'مساعد المدرب' : (isFem ? 'المدربة' : 'المدرب'));
            this.showToast(`✅ تم تحديث وتكويد ${roleLabel} (${shortName}) بنجاح.`);
        } else {
            const maxSlotsCount = (category === 'MC') ? 26 : ((category === 'HT' || category === 'HB' || category === 'LB') ? 24 : 20);
            const fullSchedule = [];
            for (let s = 1; s <= maxSlotsCount; s++) {
                fullSchedule.push({ slot: s, sat: 'empty', sun: 'empty' });
            }

            let slotsRows = [];
            if (!isFlex && typeof SDIPdfParser !== 'undefined') {
                slotsRows = SDIPdfParser.generateEmptySlotsRows(fullSchedule, category, shift, gender);
            }

            const newInst = {
                id,
                name,
                shortName,
                gender,
                role,
                category,
                vehicleType,
                shift,
                shiftCode,
                shiftName,
                isSupervisor,
                isAssistant,
                capacity: isFlex ? 0 : capacity,
                occupied: 0,
                empty: isFlex ? 0 : capacity,
                rate: "0.0",
                minSlot,
                maxSlot,
                note: '',
                slotsRows,
                fullSchedule
            };

            this.instructors.push(newInst);
            this.selectedInstId = id;
            const roleLabel = isSupervisor ? 'المشرف' : (isAssistant ? 'مساعد المدرب' : (isFem ? 'المدربة' : 'المدرب'));
            this.showToast(`✅ تم تسجيل وتكويد ${roleLabel} الجديد (${shortName} - ${shiftCode}) بنجاح.`);
        }

        // مزامنة فورية مع سجل الملاك التدريبي المعتمد SDIMasterRoster
        if (typeof SDIMasterRoster !== 'undefined') {
            SDIMasterRoster.registerOrUpdate({
                id,
                name,
                shortName,
                gender,
                role,
                category,
                shift,
                shiftCode,
                approvedCapacity: capacity
            });
        }

        if (!isFlex) {
            if (shift === 'S1') this.activePeriodFilter = 'morning';
            else if (shift === 'S2') this.activePeriodFilter = 'evening';
        }

        const roleLabel = isSupervisor ? 'المشرف' : (isAssistant ? 'مساعد المدرب' : 'المدرب');
        this.syncStateWithServer(`تسجيل وتكويد ${roleLabel} (${shortName} - ${shiftCode})`);
        this.clearTab4Form();
        this.refresh();
    }

    clearTab4Form() {
        const nameEl = document.getElementById('tab4-inst-name');
        const idEl = document.getElementById('tab4-inst-id');
        const roleEl = document.getElementById('tab4-inst-role');
        const genderEl = document.getElementById('tab4-inst-gender');
        const titleEl = document.getElementById('tab4-form-title');
        if (nameEl) nameEl.value = '';
        if (idEl) idEl.value = '';
        if (roleEl) roleEl.value = 'instructor';
        if (genderEl) genderEl.value = 'male';
        if (titleEl) titleEl.innerText = this.t('prominentFormTitle');
        this.updateTab4Preview();
    }

    populateCodingForm(instId) {
        const inst = this.instructors.find(i => i.id === instId);
        if (!inst) return;

        // تعبئة حقول النموذج في التبويب الرابع
        const nameEl = document.getElementById('tab4-inst-name');
        const idEl = document.getElementById('tab4-inst-id');
        const roleEl = document.getElementById('tab4-inst-role');
        const genderEl = document.getElementById('tab4-inst-gender');
        const catEl = document.getElementById('tab4-inst-category');
        const shiftEl = document.getElementById('tab4-inst-shift');
        const titleEl = document.getElementById('tab4-form-title');

        if (nameEl) nameEl.value = inst.name;
        if (idEl) idEl.value = inst.id;
        
        const isSup = this.isSupervisor(inst);
        const isAst = this.isAssistant(inst);
        if (roleEl) {
            if (isSup) roleEl.value = 'supervisor';
            else if (isAst) roleEl.value = 'assistant';
            else roleEl.value = 'instructor';
        }
        if (genderEl) genderEl.value = (inst.gender === 'female') ? 'female' : 'male';
        if (catEl) catEl.value = (inst.category === 'LB' ? 'HB' : inst.category);
        if (shiftEl) {
            if (isSup) shiftEl.value = 'SUP';
            else if (isAst) shiftEl.value = 'AST';
            else shiftEl.value = inst.shift;
        }

        if (titleEl) {
            titleEl.innerHTML = (this.lang === 'ar')
                ? `✏️ تعديل بيانات وتكويد: <strong>${this.escapeHtml(inst.shortName || inst.name)}</strong> (#${this.escapeHtml(inst.id)})`
                : `✏️ Edit Instructor Coding: <strong>${this.escapeHtml(inst.shortName || inst.name)}</strong> (#${this.escapeHtml(inst.id)})`;
        }

        this.updateTab4Preview();

        // التمرير بسلاسة إلى النموذج
        const formCard = document.querySelector('#view-coding .prominent-coding-card');
        if (formCard) formCard.scrollIntoView({ behavior: 'smooth' });

        this.showToast(this.lang === 'ar'
            ? `تم تحميل بيانات المدرب (${inst.shortName || inst.name}) في النموذج.`
            : `Instructor (${inst.shortName || inst.name}) loaded into form.`);
    }

    quickSwitchShift(instId, targetShift) {
        const inst = this.instructors.find(i => i.id === instId);
        if (!inst) return;

        inst.shift = targetShift;
        if (inst.category === 'MC') {
            if (targetShift === 'S1') {
                inst.shiftCode = 'MC-S1';
                inst.shiftName = 'فترة صباحية - إدارة (1 - 13)';
                inst.minSlot = 1;
                inst.maxSlot = 13;
                inst.capacity = 26; // 13 حصة يومياً
            } else if (targetShift === 'S2') {
                inst.shiftCode = 'MC-S2';
                inst.shiftName = 'فترة مسائية - إدارة (14 - 26)';
                inst.minSlot = 14;
                inst.maxSlot = 26;
                inst.capacity = 26; // 13 حصة يومياً
            } else {
                inst.shift = 'FIX';
                inst.shiftCode = 'MC-FIX';
                inst.shiftName = 'فترة الفرع (6 - 17)';
                inst.minSlot = 6;
                inst.maxSlot = 17;
                inst.capacity = 24; // 12 حصة يومياً
            }
        } else if (inst.category === 'HB' || inst.category === 'HT' || inst.category === 'LB') {
            const isBus = (inst.category === 'HB' || inst.category === 'LB');
            const prefix = isBus ? 'HBFM' : 'HTFM';
            inst.capacity = 24; // 12 حصة يومياً
            if (targetShift === 'S2') {
                inst.shiftCode = `${prefix}-S2`;
                inst.shiftName = 'الفترة الثانية (13 - 24)';
                inst.minSlot = 13;
                inst.maxSlot = 24;
            } else {
                inst.shiftCode = `${prefix}-S1`;
                inst.shiftName = 'الفترة الأولى (1 - 12)';
                inst.minSlot = 1;
                inst.maxSlot = 12;
            }
        } else {
            // المركبات الخفيفة
            const isFem = (inst.gender === 'female');
            const suffix = isFem ? '-F' : '';
            if (isFem) {
                inst.capacity = 18;
                if (targetShift === 'S2') {
                    inst.shiftCode = `${inst.category}-S2${suffix}`;
                    inst.shiftName = 'الفترة الثانية سيدات (11 - 19) [9 حصص]';
                    inst.minSlot = 11;
                    inst.maxSlot = 19;
                } else {
                    inst.shiftCode = `${inst.category}-S1${suffix}`;
                    inst.shiftName = 'الفترة الأولى سيدات (1 - 9) [9 حصص]';
                    inst.minSlot = 1;
                    inst.maxSlot = 9;
                }
            } else {
                inst.capacity = 20;
                if (targetShift === 'S2') {
                    inst.shiftCode = `${inst.category}-S2${suffix}`;
                    inst.shiftName = 'الفترة الثانية (11 - 20) [10 حصص]';
                    inst.minSlot = 11;
                    inst.maxSlot = 20;
                } else {
                    inst.shiftCode = `${inst.category}-S1${suffix}`;
                    inst.shiftName = 'الفترة الأولى (1 - 10) [10 حصص]';
                    inst.minSlot = 1;
                    inst.maxSlot = 10;
                }
            }
        }

        if (typeof SDIPdfParser !== 'undefined') {
            inst.slotsRows = SDIPdfParser.generateEmptySlotsRows(inst.fullSchedule, inst.category, inst.shift, inst.gender);
        }

        const shiftAr = targetShift === 'S1' 
            ? 'الفترة الصباحية' 
            : (targetShift === 'S2' ? 'الفترة المسائية' : 'فترة الفرع');
        this.syncStateWithServer(`تحويل المدرب (${inst.shortName || inst.name}) إلى ${shiftAr}`);
        this.refresh();
        this.showToast(`تم تحويل المدرب (${inst.shortName || inst.name}) إلى: ${shiftAr} وإزالة الحصص الأخرى فورياً.`);
    }

    openInstructorInSchedule(instId) {
        this.selectedInstId = instId;
        const inst = this.instructors.find(i => i.id === instId);
        if (inst) {
            if (inst.shift === 'S1') this.activePeriodFilter = 'morning';
            else if (inst.shift === 'S2') this.activePeriodFilter = 'evening';
            else this.activePeriodFilter = 'all';
        }
        this.switchTab('interactive');
        this.refresh();
        this.showToast(`تم فتح جدول حصص المدرب (${inst?.shortName || instId}) في المحرر التفاعلي.`);
    }

    deleteInstructorQuick(instId) {
        if (this.instructors.length <= 1) {
            alert("لا يمكن حذف المدرب الأخير في النظام.");
            return;
        }

        const inst = this.instructors.find(i => i.id === instId);
        if (!inst) return;

        if (confirm(`هل أنت متأكد من حذف المدرب "${inst.name}" (#${inst.id}) نهائياً؟`)) {
            this.instructors = this.instructors.filter(i => i.id !== instId);
            this.syncStateWithServer(`حذف المدرب (${inst.shortName || inst.name}) نهائياً`);
            this.selectedInstId = this.instructors[0].id;
            this.refresh();
            this.showToast(`تم حذف المدرب (${inst.shortName || inst.name}) بنجاح.`);
        }
    }

    /* ================= التحقق من أسماء المدربين ومطابقتهم الذكية ================= */
    normalizeText(str) {
        if (!str) return '';
        return String(str)
            .trim()
            .toLowerCase()
            .replace(/[\u064B-\u065F\u0670]/g, '') // إزالة التشكيل
            .replace(/[إأآآ]/g, 'ا')               // توحيد الألف
            .replace(/ة/g, 'ه')                    // توحيد التاء المربوطة
            .replace(/ى/g, 'ي')                    // توحيد الياء
            .replace(/\s+/g, ' ');                 // إزالة المسافات الزائدة
    }

    findMatchingInstructor(target, list = null) {
        if (!target) return null;
        const targetList = Array.isArray(list) ? list : this.instructors;
        const targetId = String(target.id || '').trim();
        const targetNameNorm = this.normalizeText(target.name || '');
        const targetShortNorm = this.normalizeText(target.shortName || '');

        // 1. المطابقة بالرقم الوظيفي أولاً (مع إزالة الأصفار على اليسار)
        if (targetId) {
            const cleanTargetId = targetId.replace(/^0+/, '');
            const matchById = targetList.find(inst => {
                const curId = String(inst.id || '').trim();
                if (!curId) return false;
                if (curId === targetId) return true;
                if (cleanTargetId && curId.replace(/^0+/, '') === cleanTargetId) return true;
                return false;
            });
            if (matchById) return matchById;
        }

        // 2. المطابقة التامة بالاسم الكامل أو المختصر
        if (targetNameNorm) {
            const matchByName = targetList.find(inst => {
                const instNameNorm = this.normalizeText(inst.name || '');
                const instShortNorm = this.normalizeText(inst.shortName || '');
                if (instNameNorm && instNameNorm === targetNameNorm) return true;
                if (instShortNorm && instShortNorm === targetNameNorm) return true;
                if (targetShortNorm && instNameNorm === targetShortNorm) return true;
                if (targetShortNorm && instShortNorm && instShortNorm === targetShortNorm) return true;
                return false;
            });
            if (matchByName) return matchByName;
        }

        // 3. المطابقة الجزئية للاسم في حال كان أحدهما اسماً كاملاً والآخر اسماً مختصراً
        if (targetNameNorm && targetNameNorm.length >= 4) {
            const matchPartial = targetList.find(inst => {
                const instNameNorm = this.normalizeText(inst.name || '');
                const instShortNorm = this.normalizeText(inst.shortName || '');
                if (instNameNorm && (instNameNorm.startsWith(targetNameNorm) || targetNameNorm.startsWith(instNameNorm))) return true;
                if (instShortNorm && instShortNorm.length >= 4 && (targetNameNorm.includes(instShortNorm) || instNameNorm.includes(targetShortNorm))) return true;
                return false;
            });
            if (matchPartial) return matchPartial;
        }

        return null;
    }

    /* ================= معالجة رفع ملف جديد (PDF أو Excel) في نفس الوقت فورياً ================= */
    async handleUploadedFile(file) {
        if (!file) return;

        const lowerName = file.name.toLowerCase();
        if (lowerName.includes('free') || lowerName.includes('slots')) {
            return this.handleUploadedFreeSlotsFile([file]);
        }
        if (lowerName.includes('day') || lowerName.includes('plan') || lowerName.includes('خطة') || lowerName.includes('يوم')) {
            return this.handleUploadedDayPlanFile(file);
        }

        if (!(await this.validateUploadFiles([file]))) return;
        try {
            await this.ensureVendorForFiles([file]);
        } catch (e) {
            this.showToast(`⚠️ ${this.t('vendorLoadFailed', { lib: 'PDF/Excel' })}`);
            return;
        }

        const loadingModal = document.getElementById('parsing-loading-modal');
        const loadingTitle = document.getElementById('parsing-loading-title');
        const loadingDesc = document.getElementById('parsing-loading-desc');

        if (loadingModal) {
            if (loadingTitle) loadingTitle.innerText = this.lang === 'ar' ? `جاري تحليل الملف في نفس الوقت...` : `Parsing file in real-time...`;
            if (loadingDesc) loadingDesc.innerText = this.lang === 'ar'
                ? `الملف: ${file.name} (يتم استخراج جداول التدريب وحساب الحصص الفارغة والمؤشرات فورياً)`
                : `File: ${file.name} (Extracting training schedules & computing indicators in real-time)`;
            loadingModal.style.display = 'flex';
        }

        this.showToast(`⚡ ${this.lang === 'ar' ? 'جاري تحليل' : 'Parsing'} "${file.name}"...`);

        try {
            const fileName = file.name.toLowerCase();
            let parsedInstructors = [];

            if (fileName.endsWith('.pdf')) {
                if (typeof SDIPdfParser === 'undefined') {
                    throw new Error("قارئ ملفات الـ PDF غير محمل.");
                }
                try {
                    parsedInstructors = await SDIPdfParser.parsePdfFile(file);
                } catch (pdfErr) {
                    // إذا فشل قراءة الإتاحة، فحص ما إذا كان الملف هو خطة اليوم Day Plan
                    if (typeof SDIDayPlanParser !== 'undefined') {
                        if (loadingModal) loadingModal.style.display = 'none';
                        return await this.handleUploadedDayPlanFile(file);
                    }
                    throw pdfErr;
                }
            } else if (fileName.endsWith('.xlsx') || fileName.endsWith('.xls') || fileName.endsWith('.csv')) {
                if (typeof SDIParser === 'undefined') {
                    throw new Error("قارئ ملفات الإكسل غير محمل.");
                }
                const res = await SDIParser.parseFile(file);
                if (res.instructors && res.instructors.length > 0) {
                    parsedInstructors = res.instructors;
                } else {
                    // فحص كخطة يوم في الإكسل
                    if (typeof SDIDayPlanParser !== 'undefined') {
                        if (loadingModal) loadingModal.style.display = 'none';
                        return await this.handleUploadedDayPlanFile(file);
                    }
                    throw new Error(res.message || "لم يتم العثور على جداول تدريب معتمدة في ملف الإكسل.");
                }
            } else {
                throw new Error("يرجى اختيار ملف مدعوم بصيغة PDF أو Excel (.xlsx, .xls, .csv).");
            }

            if (!parsedInstructors || parsedInstructors.length === 0) {
                if (typeof SDIDayPlanParser !== 'undefined') {
                    if (loadingModal) loadingModal.style.display = 'none';
                    return await this.handleUploadedDayPlanFile(file);
                }
                throw new Error("لم يتم العثور على أي جداول تدريب أو مدربين معتمدين في هذا الملف.");
            }

            // رفع Availability جزئي: الاستبدال الكامل بملف فيه مدربون أقل بوضوح
            // من الحاليين (أقل من النصف، أو غياب 3 مدربين حاليين فأكثر) يحتاج
            // تأكيداً صريحاً حتى لا يمسح رفعٌ جزئي بقية المدربين بالخطأ.
            const currentInstructors = this.instructors || [];
            if (currentInstructors.length >= 4) {
                const parsedIds = new Set(parsedInstructors.map(i => String(i.id).trim()));
                const missingCurrent = currentInstructors.filter(i => !parsedIds.has(String(i.id).trim()));
                const clearlyPartial = parsedInstructors.length < currentInstructors.length / 2 || missingCurrent.length >= 3;
                if (missingCurrent.length > 0 && clearlyPartial) {
                    const missingNames = missingCurrent.slice(0, 5).map(i => i.shortName || i.name).join('، ')
                        + (missingCurrent.length > 5 ? ` +${missingCurrent.length - 5}` : '');
                    const confirmMsg = this.lang === 'ar'
                        ? `⚠️ تنبيه رفع جزئي: الملف الجديد فيه ${parsedInstructors.length} مدرب فقط مقابل ${currentInstructors.length} حالياً، وسيغيب ${missingCurrent.length} مدرب حالي (${missingNames}).\n\nالاستبدال الكامل سيمسح الغائبين من النظام. هل تريد المتابعة؟`
                        : `⚠️ Partial upload warning: the new file has only ${parsedInstructors.length} instructors vs ${currentInstructors.length} current; ${missingCurrent.length} current instructor(s) will be missing (${missingNames}).\n\nFull replacement will remove them. Continue?`;
                    if (!window.confirm(confirmMsg)) {
                        if (loadingModal) loadingModal.style.display = 'none';
                        this.showToast(this.lang === 'ar'
                            ? '↩️ أُلغي الرفع الجزئي وبقيت البيانات الحالية كما هي.'
                            : '↩️ Partial upload cancelled; current data kept unchanged.');
                        return;
                    }
                }
            }

            // 1. فحص وتأكيد تسجيل المدربين وإضافة الأسماء غير المسجلة تلقائياً في سجل النظام المعتمد
            let masterRoster = [];
            try {
                const rawMaster = localStorage.getItem('sdi_master_roster');
                if (rawMaster) masterRoster = JSON.parse(rawMaster);
            } catch (e) {}

            if (!Array.isArray(masterRoster) || masterRoster.length === 0) {
                // البذرة من المدربين الحاليين الفعليين فقط؛ بيانات العيّنة لا
                // تحوّل أي مدرب إلى «مسجل رسمياً» ولا تصبح بيانات رسمية
                masterRoster = JSON.parse(JSON.stringify(this.instructors || []));
            }

            const newlyAddedInstructors = [];
            let verifiedCount = 0;

            parsedInstructors.forEach((parsedInst) => {
                const existingInMaster = this.findMatchingInstructor(parsedInst, masterRoster);

                if (existingInMaster) {
                    verifiedCount++;
                    // الاحتفاظ بالملاحظات أو التكويدات المخصصة السابقة إن وجدت
                    if (existingInMaster.note && !parsedInst.note) {
                        parsedInst.note = existingInMaster.note;
                    }
                } else {
                    // المدرب غير مسجل مسبقاً بالنظام: يتم اعتماده وتسجيله تلقائياً
                    parsedInst.isAutoAdded = true;
                    newlyAddedInstructors.push(parsedInst);
                    masterRoster.push(JSON.parse(JSON.stringify(parsedInst)));
                }
            });

            // حفظ سجل المدربين المعتمد في التخزين
            localStorage.setItem('sdi_master_roster', JSON.stringify(masterRoster));

            // 2. تعيين جدول المدربين النشط فورياً ليعكس الملف المرفوع بدقة 100% وتتحدث المؤشرات فوراً
            this.instructors = parsedInstructors;

            if (typeof SDIMasterRoster !== 'undefined') {
                this.instructors.forEach(inst => {
                    const rosterMeta = SDIMasterRoster.lookup(inst.id, inst.name);
                    if (rosterMeta) {
                        if (!inst.gender) inst.gender = rosterMeta.gender;
                        if (!inst.role) inst.role = rosterMeta.role;
                        if (rosterMeta.role === 'supervisor') inst.isSupervisor = true;
                        if (inst.gender === 'female' && (inst.category === 'LMFM' || inst.category === 'LMFA')) {
                            if (inst.shift === 'S1') { inst.minSlot = 1; inst.maxSlot = 9; }
                            else if (inst.shift === 'S2') { inst.minSlot = 11; inst.maxSlot = 19; }
                            inst.capacity = 18;
                        }
                    }
                });
            }

            // ضبط ترقيم صفحات التقارير لجميع مدربي الملف (2 مدربين بكل صفحة في تقرير 1)
            this.instructors.forEach((inst, idx) => {
                inst.reportPage = Math.floor(idx / 2) + 1;
            });

            // حفظ قائمة المدربين المحدثة محلياً
            localStorage.setItem('sdi_instructors_custom', JSON.stringify(this.instructors));

            // تحديد أول مدرب كمدرب نشط في العرض
            if (this.instructors.length > 0) {
                this.selectedInstId = this.instructors[0].id;
            }

            this.activeFileName = file.name;
            const now = new Date();
            const timeStr = now.toLocaleTimeString(this.lang === 'ar' ? 'ar-AE' : 'en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
            this.activeFileTime = `⚡ ${this.lang === 'ar' ? 'تم التحليل اللحظي:' : 'Real-Time Parsed:'} ${timeStr}`;

            // مزامنة الملف والمدربين المحدثين فورياً مع جميع الأجهزة والمستخدمين المتصلين
            const syncSummary = newlyAddedInstructors.length > 0
                ? (this.lang === 'ar'
                    ? `رفع ملف "${file.name}": رصد وإضافة ${newlyAddedInstructors.length} مدرب غير مسجل تلقائياً وتحديث المؤشرات (${this.instructors.length} مدرب)`
                    : `Upload "${file.name}": Auto-registered ${newlyAddedInstructors.length} new instructors & updated indicators (${this.instructors.length} instructors)`)
                : (this.lang === 'ar'
                    ? `رفع ملف "${file.name}": فحص ومطابقة جميع المدربين (${verifiedCount}) وتحديث المؤشرات فورياً`
                    : `Upload "${file.name}": Verified all ${verifiedCount} instructors & updated indicators`);

            this.syncStateWithServer(syncSummary);

            // تحديث شريط حالة الملف في الواجهة
            const activeFileNameEl = document.getElementById('active-file-name');
            const activeFileTimeEl = document.getElementById('active-file-time');
            if (activeFileNameEl) {
                activeFileNameEl.innerText = file.name;
                const newNote = newlyAddedInstructors.length > 0 
                    ? (this.lang === 'ar' ? ` (تمت إضافة ${newlyAddedInstructors.length} مدرب تلقائياً)` : ` (+${newlyAddedInstructors.length} auto-added)`) 
                    : '';
                activeFileNameEl.title = `${this.lang === 'ar' ? 'إجمالي المدربين في الملف:' : 'Total Instructors:'} ${this.instructors.length}${newNote}`;
            }
            if (activeFileTimeEl) {
                activeFileTimeEl.innerText = this.activeFileTime;
            }

            // تحديث كل العروض والمؤشرات والتقارير فوراً!
            this.refresh();
            this.switchTab('report1');

            if (loadingModal) loadingModal.style.display = 'none';

            // رسالة التنبيه الذكية حسب حالة الفحص والإضافة
            let toastMsg = '';
            if (newlyAddedInstructors.length > 0 && verifiedCount > 0) {
                const namesList = newlyAddedInstructors.map(i => i.shortName || i.name).slice(0, 3).join('، ') + (newlyAddedInstructors.length > 3 ? ` +${newlyAddedInstructors.length - 3}` : '');
                toastMsg = this.t('toastRosterNewAndUpdated', {
                    newCount: newlyAddedInstructors.length,
                    newNames: namesList,
                    updatedCount: verifiedCount
                });
            } else if (newlyAddedInstructors.length > 0) {
                const namesList = newlyAddedInstructors.map(i => i.shortName || i.name).slice(0, 3).join('، ') + (newlyAddedInstructors.length > 3 ? ` +${newlyAddedInstructors.length - 3}` : '');
                toastMsg = this.t('toastRosterAllNew', {
                    newCount: newlyAddedInstructors.length,
                    newNames: namesList
                });
            } else {
                toastMsg = this.t('toastRosterVerifiedAll', {
                    count: verifiedCount
                });
            }

            this.showToast(toastMsg);

            // تحذيرات محلل Availability (قيم افتراضية / D عند آخر حصة) تصل للواجهة
            const avParseWarnings = parsedInstructors.flatMap(i => i.parseWarnings || []);
            if (avParseWarnings.length > 0) {
                console.warn('[SDI Availability parse warnings]', avParseWarnings);
                this.addSessionWarnings(avParseWarnings, 'Availability');
                setTimeout(() => {
                    this.showToast(this.lang === 'ar'
                        ? `⚠️ ${avParseWarnings.length} تنبيه تحليل في ملف Availability — كلها في قائمة التحذيرات بتبويب المقارنة.`
                        : `⚠️ ${avParseWarnings.length} Availability parse warning(s) — all listed in the warnings panel on the comparison tab.`);
                }, 1200);
            }

            setTimeout(() => {
                const promptMsg = (this.lang === 'ar')
                    ? `📋 هل تود أيضاً رفع ملف خطة اليوم المقابل (Instructor Day Plan) لإجراء المقارنة ورصد الحصص المثبتة يدوياً (Fixed)؟ انقر على زر "رفع خطة اليوم" بالأعلى.`
                    : `📋 Would you like to also upload the Instructor Day Plan to run comparison and detect Fixed manual sessions? Click "Upload Day Plan" above.`;
                this.showToast(promptMsg);
            }, 3500);

        } catch (err) {
            if (loadingModal) loadingModal.style.display = 'none';
            alert(`خطأ أثناء تحليل الملف: ${err.message}\n\nيرجى التأكد من اختيار ملف جدول التدريب الصادر من المعهد بصيغة PDF أو Excel.`);
        }
    }

    /* ================= تصفير واستعادة بيانات النظام ================= */
    openResetModal() {
        this.showModal(document.getElementById('reset-confirm-modal'));
    }

    closeResetModal() {
        this.hideModal(document.getElementById('reset-confirm-modal'));
    }

    resetAllData() {
        this.openResetModal();
    }

    async executeZeroReset(type = 'slots') {
        this.closeResetModal();

        if (type === 'wipe') {
            // الخيار 2: مسح جميع البيانات وتصفير القاعدة — تأكيد ثانٍ صريح لا رجعة فيه
            const confirmMsg = this.lang === 'ar'
                ? '⚠️ تحذير نهائي: سيتم مسح جميع البيانات وتصفير القاعدة بالكامل.\n\nسيُحذف نهائياً: جميع المدربين، وتقارير Availability وDay Plan وFree Slots، وسجل الحالات وسجلات التقارير في قاعدة البيانات، وبيانات جميع المستخدمين المتصلين.\n\nهذا الإجراء لا يمكن التراجع عنه. هل أنت متأكد؟'
                : '⚠️ Final warning: ALL data will be wiped and the database reset.\n\nThis permanently deletes all instructors, Availability/Day Plan/Free Slots reports, state history and report records in the database, for all connected users.\n\nThis cannot be undone. Are you sure?';
            if (!window.confirm(confirmMsg)) return;

            let serverReached = true;
            try {
                const res = await fetch('/api/reset', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'X-SDI-Request': '1' },
                    body: JSON.stringify({ type: 'wipe' })
                });
                if (!res.ok) throw new Error('HTTP ' + res.status);
                const result = await res.json().catch(() => ({}));
                if (result.state && typeof result.state.version === 'number') this.serverVersion = result.state.version;
            } catch (e) {
                serverReached = false;
            }

            this.clearLocalData();
            // إشعار بقية التبويبات في نفس المتصفح بالمسح الكامل
            if (this.broadcastChannel) {
                this.broadcastChannel.postMessage({
                    clientId: this.clientId,
                    payload: { instructors: [], dayPlan: null, freeSlots: null, wiped: true, version: this.serverVersion },
                    action: 'مسح جميع البيانات وتصفير القاعدة'
                });
            }
            this.refresh();
            this.showToast(serverReached
                ? "🗑️ تم مسح جميع البيانات وتصفير القاعدة بالكامل بنجاح."
                : "⚠️ تم مسح البيانات محلياً، لكن تعذّر الوصول إلى الخادم لتأكيد تصفير القاعدة.");
            return;
        }

        if (type === 'default') {
            // الخيار 3: استعادة بيانات العيّنة الأولية بطلب صريح من المستخدم،
            // موسومة بوضوح كعيّنة لا كملف رسمي معتمد
            this.instructors = JSON.parse(JSON.stringify(OFFICIAL_INSTRUCTORS));
            this.selectedInstId = this.instructors[0]?.id || null;
            this.activePeriodFilter = 'all';
            this.activeFileName = "بيانات عيّنة (استعادة افتراضية) — ليست ملف Availability رسمياً";
            this.activeFileTime = "⚡ بيانات عيّنة للتجربة فقط";

            const activeFileNameEl = document.getElementById('active-file-name');
            const activeFileTimeEl = document.getElementById('active-file-time');
            if (activeFileNameEl) activeFileNameEl.innerText = this.activeFileName;
            if (activeFileTimeEl) activeFileTimeEl.innerText = this.activeFileTime;

            try {
                const res = await fetch('/api/reset', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'X-SDI-Request': '1' },
                    body: JSON.stringify({ type: 'default' })
                });
                const result = await res.json().catch(() => ({}));
                const v = (typeof result.state?.version === 'number') ? result.state.version
                    : (typeof result.version === 'number' ? result.version : null);
                if (v !== null) this.serverVersion = v;
            } catch (e) {}

            this.syncStateWithServer("استعادة بيانات العيّنة الأولية (ليست ملفاً رسمياً)");
            this.showToast("↩️ تمت استعادة بيانات العيّنة الأولية (ليست ملفاً رسمياً). ارفع ملف Availability الفعلي للعمل الرسمي.");
            this.refresh();
            return;
        }

        // الخيار 1 (الأساسي): تصفير وتفريغ كافة الحصص بنسبة 0% إشغال
        if (this.instructors.length === 0) {
            this.showToast("ℹ️ لا توجد جداول مدربين لتصفير حصصها حالياً.");
            return;
        }

        this.instructors.forEach(inst => {
            inst.occupied = 0;
            inst.empty = inst.capacity;
            inst.rate = "0.0";
            if (Array.isArray(inst.fullSchedule)) {
                inst.fullSchedule.forEach(s => {
                    s.sat = 'empty';
                    s.sun = 'empty';
                });
            }
            if (typeof SDIPdfParser !== 'undefined') {
                inst.slotsRows = SDIPdfParser.generateEmptySlotsRows(inst.fullSchedule, inst.minSlot, inst.maxSlot);
            } else if (Array.isArray(inst.slotsRows)) {
                inst.slotsRows.forEach(r => {
                    r.sat = 'خالية';
                    r.sun = 'خالية';
                });
            }
        });

        this.activeFileTime = "⚡ تم تصفير كافة الحصص (0% إشغال)";
        const activeFileTimeEl = document.getElementById('active-file-time');
        if (activeFileTimeEl) activeFileTimeEl.innerText = this.activeFileTime;

        try {
            const res = await fetch('/api/reset', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-SDI-Request': '1' },
                body: JSON.stringify({ type: 'slots' })
            });
            const result = await res.json().catch(() => ({}));
            const v = (typeof result.state?.version === 'number') ? result.state.version
                : (typeof result.version === 'number' ? result.version : null);
            if (v !== null) this.serverVersion = v;
        } catch (e) {}

        this.syncStateWithServer("تصفير وتفريغ كافة الحصص التدريبية (0% إشغال)");
        this.showToast("✨ تم بنجاح تصفير وتفريغ كافة الحصص بالكامل (0% إشغال) لدى جميع المستخدمين المتصلين!");
        this.refresh();
    }

    // مخالفات 3+ حصص في اليوم من Day Plan وFree Slots (قاعدة 2026-12-22):
    // تحذير واضح فقط، الحصص تبقى ولا تُحذف، والحصتان مسموحتان.
    dailyLimitViolations() {
        if (typeof SDIDayPlanParser === 'undefined' || !SDIDayPlanParser.findDailyLimitViolations) return [];
        return SDIDayPlanParser.findDailyLimitViolations(this.dayPlanData, this.freeSlotsData);
    }

    renderDailyLimitViolationsHtml(violations) {
        if (!violations || violations.length === 0) return '';
        const isAr = this.lang === 'ar';
        const items = violations.map(v => `
            <li style="margin-bottom: 8px; display: flex; align-items: flex-start; gap: 10px; font-size: 13px; line-height: 1.5;">
                <span style="color:var(--text-danger); font-size: 16px; flex-shrink: 0; line-height: 1;">🚫</span>
                <span style="color: var(--text-danger);"><strong>${this.escapeHtml(isAr ? v.messageAr : v.messageEn)}</strong></span>
            </li>`).join('');
        return `
            <div style="background: var(--bg-surface); border: 2px solid #dc2626; border-radius: 12px; padding: 16px 20px; margin-bottom: 20px; box-shadow: 0 4px 12px rgba(239,68,68,0.12);">
                <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px; flex-wrap: wrap; gap: 8px; border-bottom: 1px solid #fecaca; padding-bottom: 10px;">
                    <div style="display: flex; align-items: center; gap: 10px;">
                        <span style="font-size: 26px;">⚠️</span>
                        <div>
                            <strong style="color:var(--text-danger); font-size: 15px; display: block;">
                                ${isAr ? `مخالفة حد الحصتين: طالب له 3 حصص أو أكثر في اليوم الواحد - [${violations.length} مخالفة]` : `Daily-limit violation: student with 3+ sessions in one day - [${violations.length}]`}
                            </strong>
                            <span style="font-size: 12px; color: var(--text-danger);">
                                ${this.escapeHtml(isAr
                                    ? 'المسموح حصتان فقط في اليوم. الحصص الزائدة باقية كما هي دون حذف، ويجب مراجعة كل مخالفة وتصحيحها في المصدر.'
                                    : 'Maximum 2 sessions per day. Excess sessions are kept as-is (not deleted); review and correct each violation at the source.')}
                            </span>
                        </div>
                    </div>
                    <span style="background: #dc2626; color: white; padding: 4px 14px; border-radius: 20px; font-size: 12px; font-weight: 800;">
                        ${this.escapeHtml(violations.length)} ${this.escapeHtml(isAr ? 'مخالفة للمراجعة' : 'violations to review')}
                    </span>
                </div>
                <ul style="margin: 0; padding-${this.escapeHtml(isAr ? 'right' : 'left')}: 10px; list-style-type: none;">
                    ${items}
                </ul>
            </div>`;
    }

    /* ================= 5. تصيير لوحة مقارنة خطة اليوم (Instructor Day Plan vs Availability) ================= */

    /* ================= حصص ستتحرر خلال 7 أيام (تنبؤ رصيد Day Plan) ================= */
    renderPredictedFreeView() {
        const container = document.getElementById('predicted-view-container');
        if (!container || typeof SDIBalancePrediction === 'undefined') return;
        const result = SDIBalancePrediction.predict(this.dayPlanData, this.freeSlotsData);
        container.innerHTML = SDIBalancePrediction.renderHtml(result, { lang: this.lang });
        const pill = document.getElementById('predicted-free-pill');
        if (pill) {
            pill.style.display = result.predictions.length ? 'inline-block' : 'none';
            pill.innerText = String(result.predictions.length);
        }
        return result;
    }

    renderComparisonView() {
        const container = document.getElementById('comparison-view-container');
        if (!container) return;

        const isAr = this.lang === 'ar';

        const dualFileBannerHtml = `
            <div class="dual-file-manager-banner">
                <!-- الملف الأول: جدول الإتاحة المعتمد -->
                <div class="file-card avail-card">
                    <div class="file-card-header">
                        <span class="file-num">1</span>
                        <div>
                            <strong style="color:var(--text-accent); font-size: 14px;">${this.escapeHtml(isAr ? 'جدول الإتاحة المعتمد (Availability)' : 'Instructor Availability')}</strong>
                            <span class="file-sub" style="display: block; font-size: 11px; color:var(--text-muted);">${this.escapeHtml(isAr ? 'الجدول الأسبوعي المعتمد لفترات وحصص المدربين' : 'Official weekly schedule & shifts')}</span>
                        </div>
                    </div>
                    <div class="file-name-pill">📄 ${this.escapeHtml(this.activeFileName)}</div>
                    <div class="file-meta">
                        <span>👥 ${this.escapeHtml(this.instructors.length)} ${this.escapeHtml(isAr ? 'مدرب مسجل' : 'instructors')}</span>
                        <span>⏱️ ${this.escapeHtml(this.activeFileTime)}</span>
                    </div>
                    <button class="btn btn-primary btn-sm" data-action="upload-availability" style="margin-top: 4px;">
                        <span>📤</span> ${this.escapeHtml(isAr ? 'رفع / استبدال جدول الإتاحة' : 'Upload / Replace Availability')}
                    </button>
                </div>

                <!-- رمز الربط والمنطق الذكي -->
                <div class="dual-connector">
                    <span class="connector-icon">⚡</span>
                    <span class="connector-text" style="font-weight: 800; font-size: 11px;">${this.escapeHtml(isAr ? 'المطابقة والمنطق الذكي' : 'Smart Matching & Logic')}</span>
                    <span style="font-size: 10px; color:var(--text-muted);">Fixed • Y / R • Double D</span>
                </div>

                <!-- الملف الثاني: خطة اليوم الفعلية -->
                <div class="file-card dayplan-card">
                    <div class="file-card-header">
                        <span class="file-num">2</span>
                        <div>
                            <strong style="color:var(--text-orange-accent); font-size: 14px;">${this.escapeHtml(isAr ? 'خطة اليوم الفعلية (Instructor Day Plan)' : 'Instructor Day Plan')}</strong>
                            <span class="file-sub" style="display: block; font-size: 11px; color:var(--text-muted);">${this.escapeHtml(isAr ? 'كشف الحصص اليومية المسجلة وتوزيع الساحة والشارع' : 'Daily sessions, Yard & Road distribution')}</span>
                        </div>
                    </div>
                    <div class="file-name-pill">📋 ${this.escapeHtml(this.dayPlanFileName)}</div>
                    <div class="file-meta">
                        <span>🗓️ ${this.escapeHtml(this.dayPlanData?.date ? (isAr ? 'تاريخ الخطة: ' + this.dayPlanData.date : 'Date: ' + this.dayPlanData.date) : (isAr ? 'غير محدد' : 'N/A'))}</span>
                        <span>📊 ${this.escapeHtml(this.dayPlanData?.stats?.totalSessions || 0)} ${this.escapeHtml(isAr ? 'حصة يومية' : 'sessions')}</span>
                    </div>
                    <button class="btn btn-warning btn-sm" style="background:#c2410c; color:white; font-weight:700; margin-top: 4px;" data-action="upload-dayplan">
                        <span>📋</span> ${this.escapeHtml(isAr ? 'رفع / دمج خطة اليوم' : 'Upload / Merge Day Plan')}
                    </button>
                </div>
            </div>
        `;

        if (!this.dayPlanData || !Array.isArray(this.dayPlanData.instructors) || this.dayPlanData.instructors.length === 0) {
            container.innerHTML = `
                ${this.renderWarningsPanelHtml()}
                ${this.renderStudentSearchHtml()}
                ${dualFileBannerHtml}
                <div style="background: var(--bg-surface); border: 2px dashed var(--border-color); border-radius: 12px; padding: 60px 20px; text-align: center; margin-top: 10px;">
                    <div style="font-size: 54px; margin-bottom: 14px;">📋</div>
                    <h3 style="font-size: 19px; font-weight: 800; color: var(--text-main); margin-bottom: 8px;">
                        ${this.escapeHtml(isAr ? 'لم يتم رفع ملف خطة اليوم (Instructor Day Plan) بعد' : 'No Instructor Day Plan Uploaded Yet')}
                    </h3>
                    <p style="font-size: 14px; color:var(--text-muted); max-width: 620px; margin: 0 auto 24px; line-height: 1.6;">
                        ${this.escapeHtml(isAr 
                            ? 'قم برفع ملف خطة اليوم لمقارنة الحصص الفعلية مع جدول الإتاحة المعتمد، ورصد الحصص المضافة يدوياً (Fixed) التي تسبب تعارضات، وتتبع مكان التدريب: ساحة (Y) أو شارع (R).'
                            : 'Upload the Instructor Day Plan file to match daily sessions against official availability, detect manual bookings causing conflicts, and track Yard (Y) vs Road (R) training distribution.')}
                    </p>
                    <div style="display: flex; gap: 12px; justify-content: center; flex-wrap: wrap;">
                        <button class="btn btn-warning" style="background:#c2410c; color:white; font-weight:700;" data-action="upload-dayplan">
                            <span>📋</span> ${this.t('btnUploadDayPlan')}
                        </button>
                        <button class="btn btn-outline" data-action="load-default-dayplan">
                            <span>✨</span> ${this.escapeHtml(isAr ? 'تحميل بيانات عيّنة خطة اليوم (ليست ملفاً رسمياً)' : 'Load sample Day Plan data (not an official file)')}
                        </button>
                    </div>
                </div>
                ${this.renderThreeWaySection()}
            `;
            return;
        }

        const comparison = SDIComparisonEngine.compare(this.instructors, this.dayPlanData, this.comparisonDayKey);
        const stats = comparison.stats;

        // تحديث عداد الحصص الزائدة في شريط التبويبات العلوي
        const conflictsPill = document.getElementById('comparison-conflicts-pill');
        if (conflictsPill) {
            if (stats.manualExtraSessions > 0) {
                conflictsPill.style.display = 'inline-block';
                conflictsPill.innerText = `${this.escapeHtml(stats.manualExtraSessions)} ${this.escapeHtml(isAr ? 'زائدة' : 'extra')}`;
            } else {
                conflictsPill.style.display = 'none';
            }
        }

        // راية مخالفات 3+ حصص في اليوم: تظهر هنا عند غياب Free Slots،
        // وداخل قسم الثلاثية عند وجوده (حتى لا تتكرر الراية مرتين)
        const limitViolations = this.dailyLimitViolations();
        const warningsBannerHtml = this.freeSlotsData ? '' : this.renderDailyLimitViolationsHtml(limitViolations);

        // كروت المؤشرات العامة للمقارنة
        const kpisHtml = `
            ${dualFileBannerHtml}
            ${warningsBannerHtml}
            <div class="comparison-kpi-grid">
                <div class="comparison-kpi-card">
                    <div class="comparison-kpi-icon" style="background: #eff6ff; color: #1d4ed8;">📋</div>
                    <div>
                        <div class="comparison-kpi-num">${this.escapeHtml(stats.totalPlanSessions)}</div>
                        <div class="comparison-kpi-label">${this.t('kpiTotalPlan')}</div>
                    </div>
                </div>

                <div class="comparison-kpi-card">
                    <div class="comparison-kpi-icon" style="background: #ecfdf5; color: #047857;">✅</div>
                    <div>
                        <div class="comparison-kpi-num" style="color: #16a34a;">${this.escapeHtml(stats.matchedSessions)}</div>
                        <div class="comparison-kpi-label">${this.t('kpiMatched')}</div>
                    </div>
                </div>

                <div class="comparison-kpi-card" style="border-color: #fdba74; background: var(--bg-surface);">
                    <div class="comparison-kpi-icon" style="background: #fff7ed; color: #c2410c;">⚠️</div>
                    <div>
                        <div class="comparison-kpi-num" style="color:var(--text-orange-accent);">${this.escapeHtml(stats.manualExtraSessions)}</div>
                        <div class="comparison-kpi-label">
                            ${this.t('kpiManualExtra')}
                            <span style="font-size: 10px; color:var(--text-orange-accent); display: block;">${this.escapeHtml(isAr ? '(خارج جدول الإتاحة)' : '(Outside Availability)')}</span>
                        </div>
                    </div>
                </div>

                <div class="comparison-kpi-card" style="border-color: #fca5a5; background: var(--bg-surface);">
                    <div class="comparison-kpi-icon" style="background: #fee2e2; color: #b91c1c;">🔴</div>
                    <div>
                        <div class="comparison-kpi-num" style="color:#b91c1c;">${this.escapeHtml(stats.stoppedSessions || 0)}</div>
                        <div class="comparison-kpi-label">${this.t('kpiMissingInPlan')}</div>
                    </div>
                </div>

                <div class="comparison-kpi-card">
                    <div class="comparison-kpi-icon" style="background: #fef3c7; color:#92400e;">🅿️</div>
                    <div>
                        <div class="comparison-kpi-num" style="color:var(--text-orange-accent);">${this.escapeHtml(stats.yardSessions)} <span style="font-size: 13px; font-weight: 600;">(${this.escapeHtml(stats.yardRate)}%)</span></div>
                        <div class="comparison-kpi-label">${this.t('kpiYardSessions')}</div>
                    </div>
                </div>

                <div class="comparison-kpi-card">
                    <div class="comparison-kpi-icon" style="background: #e0f2fe; color: #0369a1;">🛣️</div>
                    <div>
                        <div class="comparison-kpi-num" style="color:var(--text-sky);">${this.escapeHtml(stats.roadSessions)} <span style="font-size: 13px; font-weight: 600;">(${this.escapeHtml(stats.roadRate)}%)</span></div>
                        <div class="comparison-kpi-label">${this.t('kpiRoadSessions')}</div>
                    </div>
                </div>

                ${limitViolations.length > 0 ? `
                <div class="comparison-kpi-card" style="border-color:var(--text-danger); background: var(--bg-surface);">
                    <div class="comparison-kpi-icon" style="background: #fee2e2; color:var(--text-danger);">🚫</div>
                    <div>
                        <div class="comparison-kpi-num" style="color:var(--text-danger);">${limitViolations.length}</div>
                        <div class="comparison-kpi-label">
                            ${isAr ? 'مخالفات 3+ حصص/يوم' : '3+ sessions/day violations'}
                            <span style="font-size: 10px; color:var(--text-danger); display: block;">${isAr ? '(تبقى الحصص وتُراجَع)' : '(kept, review)'}</span>
                        </div>
                    </div>
                </div>
                ` : ''}
            </div>
        `;

        // خيارات تصفية المدربين
        let instOptionsHtml = `<option value="all">${this.escapeHtml(isAr ? '🌐 كافة المدربين المشمولين بالخطة' : 'All Instructors in Plan')} (${this.escapeHtml(comparison.instructors.length)})</option>`;
        comparison.instructors.forEach(inst => {
            const sel = (this.comparisonInstId === inst.instructorId) ? 'selected' : '';
            instOptionsHtml += `<option value="${this.escapeHtml(inst.instructorId)}" ${this.escapeHtml(sel)}>${this.escapeHtml(inst.instructorName)} (#${this.escapeHtml(inst.instructorId)}) - ${this.escapeHtml(inst.stats.totalPlanSessions)} ${this.escapeHtml(isAr ? 'حصة' : 'slots')}</option>`;
        });

        // شريط أدوات المقارنة
        const toolbarHtml = `
            <div style="background: var(--bg-muted); border: 1px solid var(--border-color); border-radius: 10px; padding: 12px 16px; margin-bottom: 20px; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 12px;">
                <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                    <span style="font-size: 12px; font-weight: 800; color: var(--text-secondary);">🔍 ${this.escapeHtml(isAr ? 'تصفية الحصص:' : 'Filter:')}</span>
                    <button class="period-filter-btn ${this.escapeHtml(this.comparisonFilterStatus === 'all' ? 'active' : '')}" data-action="set-comparison-filter" data-value="all">
                        ${this.t('filterAllComparison')} (${this.escapeHtml(stats.totalPlanSessions)})
                    </button>
                    <button class="period-filter-btn ${this.escapeHtml(this.comparisonFilterStatus === 'extra' ? 'active' : '')}" data-action="set-comparison-filter" data-value="extra" style="${this.escapeHtml(stats.manualExtraSessions > 0 ? 'border-color:var(--text-orange-accent); font-weight: 800;' : '')}">
                        ⚠️ ${this.t('filterExtraOnly')} (${this.escapeHtml(stats.manualExtraSessions)})
                    </button>
                    <button class="period-filter-btn ${this.escapeHtml(this.comparisonFilterStatus === 'stopped' ? 'active' : '')}" data-action="set-comparison-filter" data-value="stopped" style="${this.escapeHtml((stats.stoppedSessions || 0) > 0 ? 'border-color:#b91c1c; font-weight: 800;' : '')}">
                        🔴 ${this.t('filterStoppedOnly')} (${this.escapeHtml(stats.stoppedSessions || 0)})
                    </button>
                    <button class="period-filter-btn ${this.escapeHtml(this.comparisonFilterStatus === 'matching' ? 'active' : '')}" data-action="set-comparison-filter" data-value="matching">
                        ✅ ${this.t('filterMatchingOnly')} (${this.escapeHtml(stats.matchedSessions)})
                    </button>
                </div>

                <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap;">
                    <div style="display: flex; align-items: center; gap: 6px;">
                        <label style="font-size: 12px; font-weight: 800; color: var(--text-secondary);">${this.t('daySelectLabel')}</label>
                        <select class="filter-select" style="font-size: 12px; padding: 4px 8px;" data-change="comparison-day">
                            <option value="sun" ${this.escapeHtml(comparison.dayKey === 'sun' ? 'selected' : '')}>🗓️ ${this.escapeHtml(isAr ? 'الأحد - الثلاثاء - الخميس (SUN)' : 'Sunday - Tue - Thu')}</option>
                            <option value="sat" ${this.escapeHtml(comparison.dayKey === 'sat' ? 'selected' : '')}>🗓️ ${this.escapeHtml(isAr ? 'السبت - الإثنين - الأربعاء (SAT)' : 'Saturday - Mon - Wed')}</option>
                        </select>
                    </div>

                    <select class="filter-select" style="font-size: 12px; padding: 4px 8px;" data-change="comparison-instructor">
                        ${instOptionsHtml}
                    </select>

                    <button class="btn btn-success btn-sm" data-action="apply-plan" data-inst-id="${this.escapeHtml(this.comparisonInstId)}" title="${this.escapeHtml(isAr ? 'اعتماد الحصص المضافة بالخطة ونقلها لجدول الإتاحة' : 'Apply plan sessions to schedule')}">
                        <span>⚡</span> ${this.t('btnApplyToSchedule')}
                    </button>
                    <button class="btn btn-outline btn-sm" data-action="export-comparison-excel" title="تصدير جدول المطابقة كـ Excel">
                        <span>📥</span> ${this.t('btnExportComparison')}
                    </button>
                </div>
            </div>
        `;

        // جداول المقارنة التفصيلية لكل مدرب
        let tablesHtml = '';
        const filteredInstructors = (this.comparisonInstId === 'all')
            ? comparison.instructors
            : comparison.instructors.filter(i => i.instructorId === this.comparisonInstId);

        filteredInstructors.forEach(inst => {
            // تصفية حصص المدرب حسب الفلتر المختار
            let visibleSlots = inst.slots;
            if (this.comparisonFilterStatus === 'extra') {
                visibleSlots = inst.slots.filter(s => s.status === 'MANUAL_EXTRA');
            } else if (this.comparisonFilterStatus === 'matching') {
                visibleSlots = inst.slots.filter(s => s.status === 'MATCHING');
            } else if (this.comparisonFilterStatus === 'stopped') {
                visibleSlots = inst.slots.filter(s => s.isStopped);
            }

            let rowsHtml = '';
            visibleSlots.forEach(s => {
                let rowClass = '';
                if (s.isStopped) rowClass = 'row-stopped';
                else if (s.status === 'MANUAL_EXTRA') rowClass = 'row-extra-manual';
                else if (s.status === 'CONFLICT_ROAD_DUAL') rowClass = 'row-conflict-risk';

                const locBadge = (s.location === 'Y')
                    ? `<span class="badge-yard">🅿️ ${this.t('badgeYard')}</span>`
                    : `<span class="badge-road">🛣️ ${this.t('badgeRoad')}</span>`;

                let typeBadge = '';
                if (s.isDoublePart2) {
                    typeBadge = `<span class="badge-double-part2">⚡ ${this.t('badgeDoublePart2')}</span>`;
                } else if (s.isDouble) {
                    typeBadge = `<span class="badge-double">⚡ ${this.t('badgeDouble')}</span>`;
                } else {
                    typeBadge = `<span class="badge-free" style="border:none; color:var(--text-secondary);">👤 ${this.t('badgeRegular')}</span>`;
                }

                const availStatusBadge = s.isAvailOccupied
                    ? `<span style="color:var(--text-success); font-weight:700;">🔒 ${this.t('badgeOccupied')}</span>`
                    : `<span style="color:var(--text-muted);">✨ ${this.t('badgeEmpty')}</span>`;

                const planStatusBadge = s.isPlanOccupied
                    ? `<span style="color:var(--text-sky); font-weight:700;">🔒 ${this.t('badgeOccupied')}</span>`
                    : `<span style="color:var(--text-muted);">✨ ${this.t('badgeEmpty')}</span>`;

                rowsHtml += `
                    <tr class="${this.escapeHtml(rowClass)}">
                        <td style="font-weight: 800; color: var(--text-main); font-size: 13px;">
                            ${this.t('slotTitle')} ${this.escapeHtml(s.slot)}
                            <span style="font-size: 11px; color:var(--text-muted); display: block; font-weight: 600; direction: ltr;">${this.escapeHtml(s.time)}</span>
                        </td>
                        <td>${availStatusBadge}</td>
                        <td>${planStatusBadge}</td>
                        <td style="font-weight: 700; color:var(--text-main);">
                            ${s.hasDualStudents && s.student2Name ? `
                                <div style="line-height: 1.35;">
                                    <div>👤 1: ${s.studentName || '-'} ${s.studentId ? `<span style="font-size: 10px; color:var(--text-muted); font-family: monospace;">(#${s.studentId})</span>` : ''}</div>
                                    <div style="color:var(--text-success); margin-top: 3px;">👥 2: ${s.student2Name} ${s.student2Id ? `<span style="font-size: 10px; color:var(--text-success); font-family: monospace;">(#${s.student2Id})</span>` : ''}</div>
                                    <span class="badge-dual-students" style="display:inline-block; margin-top:3px; font-size:10px; padding: 2px 6px;">👥 ${isAr ? 'دمج طالبين بالساحة (Y)' : '2 Students in Yard (Y)'}</span>
                                </div>
                            ` : `
                                ${s.studentName || '-'}
                                ${s.studentId ? `<span style="font-size: 10.5px; color:var(--text-muted); display: block; font-family: monospace;">#${s.studentId}</span>` : ''}
                            `}
                        </td>
                        <td style="font-family: monospace; font-weight: 800; color:var(--text-accent);">
                            ${this.escapeHtml(s.course || '-')}
                            ${s.hasDualStudents && s.student2Course ? `<div style="font-size: 10.5px; color:var(--text-success); font-weight: 600;">+ ${s.student2Course}</div>` : ''}
                        </td>
                        <td>${locBadge}</td>
                        <td>${typeBadge}</td>
                        <td><span class="${this.escapeHtml(s.badgeClass)}">${this.escapeHtml(isAr ? s.statusTextAr : s.statusTextEn)}</span></td>
                        <td>
                            ${s.status === 'MANUAL_EXTRA' 
                                ? `<button class="btn btn-outline btn-sm" style="font-size:10.5px; padding: 2px 7px;" data-action="apply-single-slot" data-inst-id="${this.escapeHtml(inst.instructorId)}" data-slot="${s.slot}">⚡ ${isAr ? 'اعتماد' : 'Apply'}</button>` 
                                : '-'}
                        </td>
                    </tr>
                `;
            });

            if (visibleSlots.length === 0) {
                rowsHtml = `
                    <tr>
                        <td colspan="9" style="text-align: center; color:var(--text-muted); padding: 20px;">
                            ${this.escapeHtml(isAr ? 'لا توجد حصص تطابق التصفية الحالية لهذا المدرب.' : 'No slots match the current filter for this instructor.')}
                        </td>
                    </tr>
                `;
            }

            tablesHtml += `
                <div style="background: var(--bg-surface); border: 1px solid var(--border-color); border-radius: 10px; margin-bottom: 24px; overflow: hidden; box-shadow: 0 1px 3px rgba(0,0,0,0.05);">
                    <div style="background: linear-gradient(135deg, #09296b, #0c1e42); color: white; padding: 12px 18px; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px;">
                        <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap;">
                            <strong style="font-size: 15px; letter-spacing: 0.2px;">👤 ${this.escapeHtml(inst.instructorName)}</strong>
                            <span style="background: rgba(255,255,255,0.15); font-size: 11px; padding: 2px 8px; border-radius: 4px; font-weight: 800;">#${this.escapeHtml(inst.instructorId)}</span>
                            <span style="background: #c2410c; font-size: 11px; padding: 2px 8px; border-radius: 4px; font-weight: 800;">${this.escapeHtml(inst.category)} - ${this.escapeHtml(inst.shift)}</span>
                        </div>
                        <div style="display: flex; gap: 12px; font-size: 12px; align-items: center;">
                            <span>✅ ${this.escapeHtml(isAr ? 'متطابقة:' : 'Matching:')} <strong>${this.escapeHtml(inst.stats.matched)}</strong></span>
                            <span>⚠️ ${this.escapeHtml(isAr ? 'مضافة يدوياً:' : 'Extra:')} <strong style="color: #fdba74;">${this.escapeHtml(inst.stats.manualExtra)}</strong></span>
                            ${(inst.stats.stopped || 0) > 0 ? `<span>🔴 ${this.escapeHtml(isAr ? 'متوقف محتمل:' : 'Possibly stopped:')} <strong style="color: #fca5a5;">${this.escapeHtml(inst.stats.stopped)}</strong></span>` : ''}
                            <span>🅿️ ${this.escapeHtml(isAr ? 'ساحة:' : 'Yard:')} <strong>${this.escapeHtml(inst.stats.yardCount)}</strong></span>
                            <span>🛣️ ${this.escapeHtml(isAr ? 'شارع:' : 'Road:')} <strong>${this.escapeHtml(inst.stats.roadCount)}</strong></span>
                        </div>
                    </div>
                    <div style="overflow-x: auto;">
                        <table class="comparison-table">
                            <thead>
                                <tr>
                                    <th>${this.t('thSlotAndTime')}</th>
                                    <th>${this.escapeHtml(isAr ? 'جدول الإتاحة' : 'Availability')}</th>
                                    <th>${this.escapeHtml(isAr ? 'خطة اليوم' : 'Day Plan')}</th>
                                    <th>${this.escapeHtml(isAr ? 'اسم الطالب ورقم القيد' : 'Student & ID')}</th>
                                    <th>${this.escapeHtml(isAr ? 'الدورة' : 'Course')}</th>
                                    <th>${this.escapeHtml(isAr ? 'مكان التدريب' : 'Location')}</th>
                                    <th>${this.escapeHtml(isAr ? 'نوع الحصة' : 'Class Type')}</th>
                                    <th>${this.escapeHtml(isAr ? 'حالة المطابقة' : 'Match Result')}</th>
                                    <th>${this.escapeHtml(isAr ? 'إجراء' : 'Action')}</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${rowsHtml}
                            </tbody>
                        </table>
                    </div>
                </div>
            `;
        });

        // قسم المتوقفين المحتملين: فعال في Availability وموعدُه الأساسي
        // خالٍ في Day Plan (الفيكس لا يؤثر)، للمراجعة والتفعيل إن بقي رصيد
        const stoppedRows = [];
        comparison.instructors.forEach(inst => {
            inst.slots.filter(s => s.isStopped).forEach(s => stoppedRows.push({ inst, s }));
        });
        const stoppedHtml = stoppedRows.length === 0 ? '' : `
            <div style="background: var(--bg-surface); border: 1.5px solid #fca5a5; border-radius: 10px; padding: 14px 18px; margin-bottom: 20px;">
                <strong style="color:#b91c1c; font-size: 14px;">🔴 ${this.escapeHtml(isAr ? 'متوقفون محتملون — يحتاجون مراجعة وتفعيل إن كانت لهم حصص متبقية' : 'Possibly stopped — review and reactivate if sessions remain')} (${this.escapeHtml(stoppedRows.length)})</strong>
                <div style="margin-top: 10px; display: flex; flex-direction: column; gap: 6px;">
                    ${stoppedRows.map(({ inst, s }) => `
                        <div style="font-size: 12.5px; color: var(--text-main); line-height: 1.6;">
                            👤 <strong>${this.escapeHtml(s.studentName || '-')}</strong>${s.studentId ? ` <span style="font-family:monospace; color:var(--text-muted);">(#${this.escapeHtml(s.studentId)})</span>` : ''}
                            — ${this.escapeHtml(isAr ? 'المدرب الأساسي' : 'Main trainer')}: ${this.escapeHtml(inst.instructorName)} (#${this.escapeHtml(inst.instructorId)})
                            — ${this.escapeHtml(isAr ? 'الموعد الأساسي' : 'Basic appointment')}: ${this.t('slotTitle')} ${this.escapeHtml(s.slot)} <span style="direction:ltr; display:inline-block;">${this.escapeHtml(s.time)}</span>
                            <span class="badge-stopped">${this.escapeHtml(isAr ? s.statusTextAr : s.statusTextEn)}</span>
                        </div>`).join('')}
                </div>
            </div>`;

        container.innerHTML = `
            <div class="no-print" style="background: var(--bg-surface); padding: 12px 18px; border-radius: 8px; margin-bottom: 20px; display: flex; justify-content: space-between; align-items: center; box-shadow: 0 1px 3px rgba(0,0,0,0.08); flex-wrap: wrap; gap: 10px;">
                <div>
                    <strong style="color:var(--text-main); font-size: 15px;">🔍 ${this.t('comparisonTitle')}</strong>
                    <div style="font-size: 12px; color:var(--text-muted);">${this.t('comparisonSub')}</div>
                </div>
                <div style="display: flex; gap: 8px;">
                    <button class="btn btn-primary btn-sm" data-action="upload-dayplan">
                        <span>📋</span> ${this.t('btnUploadDayPlan')}
                    </button>
                    <button class="btn btn-success btn-sm" data-action="print-comparison">
                        <span>🖨️</span> ${this.t('btnPrintComparison')}
                    </button>
                </div>
            </div>

            ${this.renderWarningsPanelHtml()}
            ${this.renderStudentSearchHtml()}
            ${this.renderThreeWaySection()}
            ${kpisHtml}
            ${stoppedHtml}
            ${toolbarHtml}
            ${tablesHtml}
        `;
    }

    escapeHtml(value) { return escapeHtmlValue(value); }

    async handleUploadedFreeSlotsFile(filesInput) {
        const files = Array.isArray(filesInput) ? filesInput : Array.from(filesInput || []);
        if (!files.length) return;
        if (!(await this.validateUploadFiles(files))) return;
        try {
            await this.ensureVendorForFiles(files);
        } catch (e) {
            this.showToast(`⚠️ ${this.t('vendorLoadFailed', { lib: 'PDF' })}`);
            return;
        }
        const loadingModal = document.getElementById('parsing-loading-modal');
        if (loadingModal) {
            document.getElementById('parsing-loading-title').innerText = this.lang === 'ar'
                ? 'جاري تحليل تقرير Free Slots...'
                : 'Parsing Free Slots report...';
            document.getElementById('parsing-loading-desc').innerText = files.map(f => f.name).join(', ');
            loadingModal.style.display = 'flex';
        }
        try {
            const parsed = await SDIFreeSlotsParser.parseMultipleFiles(files);
            this.freeSlotsData = SDIFreeSlotsParser.mergeParsed(this.freeSlotsData, parsed);
            this.freeSlotsFileName = this.freeSlotsData.fileName;
            const timeStr = new Date().toLocaleTimeString(this.lang === 'ar' ? 'ar-AE' : 'en-US', {
                hour: '2-digit', minute: '2-digit', second: '2-digit'
            });
            this.freeSlotsFileTime = `⚡ ${this.lang === 'ar' ? 'تم التحليل اللحظي:' : 'Real-Time Parsed:'} ${timeStr}`;
            localStorage.setItem('sdi_free_slots_data', JSON.stringify(this.freeSlotsData));
            localStorage.setItem('sdi_free_slots_filename', this.freeSlotsFileName);
            localStorage.setItem('sdi_free_slots_filetime', this.freeSlotsFileTime);
            this.syncStateWithServer(`رفع ودمج تقرير Free Slots (${this.freeSlotsData.stats.totalInstructors} مدرب، ${this.freeSlotsData.stats.occupied} حصة مشغولة، تواريخ: ${this.freeSlotsData.dates.join(', ')})`);
            this.updateActiveFileBar();
            this.switchTab('comparison');
            this.refresh();
            this.showToast(this.lang === 'ar'
                ? `🎉 تم تحليل ودمج Free Slots: ${this.freeSlotsData.stats.totalInstructors} مدرب، ${this.freeSlotsData.stats.occupied} مشغولة، ${this.freeSlotsData.stats.free} خالية، التواريخ المحفوظة: ${this.freeSlotsData.dates.join(', ')}.`
                : `🎉 Free Slots parsed and merged: ${this.freeSlotsData.stats.totalInstructors} instructors, ${this.freeSlotsData.stats.occupied} occupied, ${this.freeSlotsData.stats.free} free, saved dates: ${this.freeSlotsData.dates.join(', ')}.`);
            const freeViolations = this.dailyLimitViolations().filter(v => v.source === 'FREE_SLOTS');
            if (freeViolations.length > 0) {
                setTimeout(() => this.showToast(this.lang === 'ar'
                    ? `⚠️ مخالفة حد الحصتين في Free Slots: ${freeViolations.length} طالب له 3 حصص أو أكثر في اليوم. الحصص باقية كما هي ويجب مراجعتها في قسم المقارنة.`
                    : `⚠️ Daily-limit violation in Free Slots: ${freeViolations.length} student(s) with 3+ sessions in one day. Sessions kept as-is; review in the comparison section.`), 1500);
            }
            const freeParseWarnings = this.freeSlotsData.warnings || [];
            if (freeParseWarnings.length > 0) {
                console.warn('[SDI Free Slots parse warnings]', freeParseWarnings);
                this.addSessionWarnings(freeParseWarnings, 'Free Slots');
                setTimeout(() => this.showToast(this.lang === 'ar'
                    ? `⚠️ ${freeParseWarnings.length} تنبيه تحليل في Free Slots — كلها في قائمة التحذيرات بتبويب المقارنة.`
                    : `⚠️ ${freeParseWarnings.length} Free Slots parse warning(s) — all listed in the warnings panel on the comparison tab.`), 2600);
            }
        } catch (err) {
            console.error(err);
            alert((this.lang === 'ar' ? 'خطأ أثناء تحليل Free Slots: ' : 'Free Slots parse error: ') + err.message);
        } finally {
            if (loadingModal) loadingModal.style.display = 'none';
        }
    }

    setThreeWayFilter(filter) {
        this.threeWayFilter = filter;
        this.renderComparisonView();
    }

    setThreeWayDate(date) {
        this.threeWayDate = date;
        this.renderComparisonView();
    }

    async exportThreeWayExcel() {
        if (typeof SDIThreeWayComparison === 'undefined') return;
        try { await this.ensureVendor('xlsx'); } catch (e) {
            this.showToast(`⚠️ ${this.t('vendorLoadFailed', { lib: 'Excel (XLSX)' })}`);
            return;
        }
        const result = SDIThreeWayComparison.compare(this.instructors, this.dayPlanData, this.freeSlotsData);
        const rows = result.rows.map(r => ({
            Date: r.date, Day: r.day, InstructorId: r.instructorId, Instructor: r.instructorName,
            Slot: r.slot, Time: r.time, Availability: r.availability,
            FutureAvailability: r.futureAvailability, AvailabilityStartDate: r.availabilityStartDate,
            DayPlan: r.dayPlan, FreeSlots: r.freeSlots,
            Classification: r.classification, ClassificationAr: r.classificationAr,
            FinalOccupied: r.finalOccupied ? 'YES' : 'NO'
        }));
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Three Way');
        XLSX.writeFile(wb, 'three-way-comparison.xlsx');
    }

    renderThreeWaySection() {
        const isAr = this.lang === 'ar';
        if (!this.freeSlotsData || typeof SDIThreeWayComparison === 'undefined') {
            return `
                <div class="empty-state-card" style="border:2px dashed #0f766e;border-radius:12px;padding:22px;text-align:center;margin-bottom:20px;">
                    <div style="font-size:34px;">🧩</div>
                    <h3 style="margin:6px 0;">${this.escapeHtml(isAr ? 'المقارنة الثلاثية بانتظار تقرير Free Slots' : 'Three-way comparison awaits Free Slots')}</h3>
                    <p style="color:var(--text-secondary);">${this.escapeHtml(isAr ? 'ارفع تقرير Instructor availability - Free Slots لمقارنة رقم الطالب بنفس المدرب والتاريخ والحصة مع Availability وDay Plan.' : 'Upload the Free Slots report to compare student IDs by instructor, exact date and slot.')}</p>
                    <button class="btn btn-success" data-action="upload-free-slots">🧩 ${this.escapeHtml(isAr ? 'رفع Free Slots' : 'Upload Free Slots')}</button>
                </div>`;
        }

        const result = SDIThreeWayComparison.compare(this.instructors, this.dayPlanData, this.freeSlotsData);
        const s = result.overlapStats;
        const cards = [
            ['✅', isAr ? 'مؤكدة ثلاثيًا' : 'Confirmed', s.CONFIRMED_ALL_THREE || 0, '#16a34a'],
            ['🧩', isAr ? 'Free Slots فقط (مشغولة)' : 'Free Slots only', s.FREE_ONLY_MANUAL_OR_STOPPED || 0, '#0d9488'],
            ['📋', isAr ? 'Day Plan + Free Slots' : 'Day Plan + Free Slots', s.DAY_PLAN_FREE_MATCH_AV_MISSING || 0, '#2563eb'],
            ['⚠️', isAr ? 'أخطاء تحتاج مراجعة' : 'Errors', result.overlapErrors, '#dc2626'],
            ['⬜', isAr ? 'خالية نهائيًا' : 'Finally free', s.ALL_EMPTY_FREE || 0, '#7c8da6'],
            ['🔢', isAr ? 'خلايا المدربين المشتركين' : 'Overlap cells', result.overlapCells, '#2563eb'],
            ['🚫', isAr ? 'مخالفات 3+ حصص/يوم' : '3+ sessions/day', (result.dailyLimitViolations || []).length, '#dc2626']
        ];
        const cardsHtml = cards.map(([icon, label, num, color]) => `
            <div class="comparison-kpi-card">
                <div class="comparison-kpi-icon" style="background:#f8fafc;color:${this.escapeHtml(color)};">${this.escapeHtml(icon)}</div>
                <div><div class="comparison-kpi-num" style="color:${this.escapeHtml(color)};">${this.escapeHtml(num)}</div>
                <div class="comparison-kpi-label">${this.escapeHtml(label)}</div></div>
            </div>`).join('');

        let rows = result.overlapRows;
        if (this.threeWayDate !== 'all') rows = rows.filter(r => r.date === this.threeWayDate);
        if (this.threeWayFilter === 'errors') rows = rows.filter(r => r.isError);
        else if (this.threeWayFilter === 'exceptions') {
            rows = rows.filter(r => !['CONFIRMED_ALL_THREE', 'AV_FREE_MATCH_NO_DAY_PLAN', 'ALL_EMPTY_FREE'].includes(r.classification));
        }
        const visible = rows.slice(0, 500);
        const rowsHtml = visible.map(r => `
            <tr style="${this.escapeHtml(r.isError ? 'background:rgba(220,38,38,0.10);' : '')}">
                <td>${this.escapeHtml(r.date)}<br><small>${this.escapeHtml(r.day)}</small></td>
                <td><strong>${this.escapeHtml(r.instructorName)}</strong><br><small>#${this.escapeHtml(r.instructorId)}</small></td>
                <td>${this.escapeHtml(r.slot)}<br><small>${this.escapeHtml(r.time)}</small></td>
                <td>${this.escapeHtml(r.availability || (r.futureAvailability ? `(${r.futureAvailability} لاحقًا)` : '—'))}</td>
                <td>${r.hasDayPlan ? this.escapeHtml(r.dayPlan || '—') : `<span style="color:var(--text-muted);">${isAr ? 'لا يوجد تقرير' : 'No report'}</span>`}</td>
                <td>${this.escapeHtml(r.freeSlots || '—')}</td>
                <td>${this.escapeHtml(isAr ? r.classificationAr : r.classificationEn)}</td>
            </tr>`).join('');

        const dateOptions = ['all', ...result.dates].map(d =>
            `<option value="${this.escapeHtml(d)}" ${this.escapeHtml(this.threeWayDate === d ? 'selected' : '')}>${this.escapeHtml(d === 'all' ? (isAr ? 'كل التواريخ' : 'All dates') : d)}</option>`
        ).join('');

        return `
            <section style="background:var(--bg-surface);border:1px solid var(--border-color);border-radius:12px;padding:18px;margin-bottom:22px;">
                <div style="display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;align-items:center;">
                    <div>
                        <h3 style="margin:0;color:#0f766e;">🧩 ${this.escapeHtml(isAr ? 'المقارنة الثلاثية: Availability + Day Plan + Free Slots' : 'Three-way comparison')}</h3>
                        <div style="font-size:12px;color:var(--text-muted);margin-top:4px;">
                            ${this.escapeHtml(this.freeSlotsFileName)} |
                            ${this.escapeHtml(isAr ? 'تواريخ Day Plan' : 'Day Plan dates')}: ${this.escapeHtml(result.dayPlanDates.join(', ') || '—')} |
                            ${this.escapeHtml(isAr ? 'الاختلاف خطأ فقط في نفس التاريخ والحصة' : 'Mismatch is an error only on the same date/slot')}
                        </div>
                    </div>
                    <div style="display:flex;gap:8px;flex-wrap:wrap;">
                        <button class="btn btn-success btn-sm" data-action="upload-free-slots">🧩 ${this.escapeHtml(isAr ? 'رفع / دمج Free Slots' : 'Upload / Merge Free Slots')}</button>
                        <button class="btn btn-outline btn-sm" data-action="export-threeway-excel">📥 Excel</button>
                    </div>
                </div>
                <div class="comparison-kpi-grid" style="margin-top:16px;">${cardsHtml}</div>
                ${this.renderDailyLimitViolationsHtml(result.dailyLimitViolations || this.dailyLimitViolations())}
                <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:14px 0;">
                    <select class="form-control" style="width:auto;" data-change="threeway-date">${dateOptions}</select>
                    ${[['exceptions', isAr ? 'الاستثناءات' : 'Exceptions'], ['errors', isAr ? 'الأخطاء فقط' : 'Errors only'], ['all', isAr ? 'الكل' : 'All']].map(([v, label]) =>
                        `<button class="period-filter-btn ${this.threeWayFilter === v ? 'active' : ''}" data-action="set-threeway-filter" data-value="${this.escapeHtml(v)}">${label}</button>`).join('')}
                    <span style="font-size:12px;color:var(--text-muted);">${isAr ? `عرض ${visible.length} من ${rows.length}` : `Showing ${visible.length} of ${rows.length}`}</span>
                </div>
                <div style="overflow-x:auto;">
                    <table class="comparison-table">
                        <thead><tr>
                            <th>${this.escapeHtml(isAr ? 'التاريخ' : 'Date')}</th><th>${this.escapeHtml(isAr ? 'المدرب' : 'Instructor')}</th>
                            <th>${this.escapeHtml(isAr ? 'الحصة' : 'Slot')}</th><th>Availability</th><th>Day Plan</th>
                            <th>Free Slots</th><th>${this.escapeHtml(isAr ? 'التصنيف النهائي' : 'Classification')}</th>
                        </tr></thead>
                        <tbody>${rowsHtml || `<tr><td colspan="7" style="text-align:center;padding:20px;color:var(--text-muted);">${isAr ? 'لا توجد نتائج مطابقة للتصفية.' : 'No matching rows.'}</td></tr>`}</tbody>
                    </table>
                </div>
            </section>`;
    }

    setComparisonFilter(filterStatus) {
        this.comparisonFilterStatus = filterStatus;
        this.renderComparisonView();
    }

    setComparisonDay(dayKey) {
        this.comparisonDayKey = dayKey;
        this.renderComparisonView();
    }

    setComparisonInstructor(instId) {
        this.comparisonInstId = instId;
        this.renderComparisonView();
    }

    /* ================= اعتماد حصص خطة اليوم ودمجها في جدول الإتاحة ================= */
    applyPlanToSchedule(targetInstId = 'all', isSilent = false) {
        if (!this.dayPlanData || !Array.isArray(this.dayPlanData.instructors)) return;

        const isAr = this.lang === 'ar';
        const targetPlans = (targetInstId === 'all')
            ? this.dayPlanData.instructors
            : this.dayPlanData.instructors.filter(i => i.instructorId === targetInstId);

        let appliedCount = 0;

        targetPlans.forEach(planInst => {
            let inst = this.instructors.find(i => String(i.id).trim() === String(planInst.instructorId).trim());
            if (!inst) {
                // تطبيق توجيه المستخدم: حصر التطبيق بالمدربين المسجلين مسبقاً في الإتاحة وعدم اختراع أي مدربين أشباح
                return;
            }

            // تحديد يوم الخطة لهذا المدرب أو اليوم العام (السبت sat أو الأحد sun)
            const instDate = planInst.date || this.dayPlanData.date;
            const instDayKey = (this.comparisonDayKey === 'auto' && instDate)
                ? SDIComparisonEngine.detectDayKeyFromDate(instDate)
                : ((this.comparisonDayKey === 'auto') ? 'sun' : this.comparisonDayKey);
            const instDetailsKey = (instDayKey === 'sat') ? 'satDetails' : 'sunDetails';

            const isSup = this.isSupervisor(inst);

            planInst.sessions.forEach(session => {
                let slotObj = inst.fullSchedule.find(s => s.slot === session.slot);
                if (!slotObj && isSup) {
                    slotObj = {
                        slot: session.slot,
                        sat: 'none',
                        sun: 'none',
                        origSat: 'none',
                        origSun: 'none'
                    };
                    inst.fullSchedule.push(slotObj);
                    inst.fullSchedule.sort((a, b) => a.slot - b.slot);
                }

                if (slotObj) {
                    // الحفاظ على الحالة الأساسية لجدول الإتاحة الرسمي قبل أي تعديلات
                    if (slotObj.origSat === undefined) slotObj.origSat = slotObj.sat;
                    if (slotObj.origSun === undefined) slotObj.origSun = slotObj.sun;

                    const prevDetails = slotObj[instDetailsKey] || {};
                    const baselineStatus = (instDayKey === 'sat') 
                        ? (slotObj.origSat || slotObj.sat) 
                        : (slotObj.origSun || slotObj.sun);

                    // الحصة تعتبر Fixed إذا كانت فارغة في الإتاحة الرسمية، أو كانت مثبتة مسبقاً، أو معلمة كـ Fixed
                    const wasEmptyInBaseline = (baselineStatus === 'empty' || baselineStatus === 'none') || !!prevDetails.isFixed || !!session.isFixed;

                    slotObj[instDayKey] = 'occupied';
                    slotObj[instDetailsKey] = {
                        studentName: session.studentName,
                        studentId: session.studentId,
                        course: session.course,
                        location: session.location,
                        isDouble: session.isDouble,
                        classType: session.classType,
                        isDoublePart1: session.isDoublePart1,
                        isDoublePart2: session.isDoublePart2,
                        isFixed: wasEmptyInBaseline,
                        note: wasEmptyInBaseline ? 'Fixed' : '',
                        hasDualStudents: !!session.hasDualStudents,
                        student2Name: session.student2Name || '',
                        student2Id: session.student2Id || '',
                        student2Course: session.student2Course || ''
                    };
                    appliedCount++;
                }
            });

            if (isSup) {
                if (typeof SDIMasterRoster !== 'undefined') {
                    SDIMasterRoster.pruneSupervisorSchedule(inst);
                } else {
                    inst.fullSchedule = inst.fullSchedule.filter(s => s.sat === 'occupied' || s.sun === 'occupied');
                    let occ = 0;
                    inst.fullSchedule.forEach(s => {
                        if (s.sat === 'occupied') occ++;
                        if (s.sun === 'occupied') occ++;
                    });
                    inst.occupied = occ;
                    inst.capacity = occ;
                    inst.empty = 0;
                    inst.rate = occ > 0 ? "100.0" : "0.0";
                    inst.slotsRows = [];
                }
            } else if (typeof SDIPdfParser !== 'undefined') {
                inst.slotsRows = SDIPdfParser.generateEmptySlotsRows(inst.fullSchedule, inst.minSlot, inst.maxSlot);
            }
        });

        localStorage.setItem('sdi_instructors_custom', JSON.stringify(this.instructors));
        if (!isSilent) {
            this.syncStateWithServer(`اعتماد وتحديث ${appliedCount} حصة من خطة اليوم وتسجيل الحصص اليدوية كـ (مشغول - Fixed)`);
            this.refresh();
            this.showToast(isAr 
                ? `🎉 تم بنجاح اعتماد ودمج ${appliedCount} حصة وتسجيل الحصص الإضافية كـ (مشغول - Fixed) في المحرر التفاعلي!` 
                : `🎉 Successfully applied ${appliedCount} sessions, recording extra manual slots as (Occupied - Fixed)!`);
        }
    }

    applySingleSlotToSchedule(instId, slotNum) {
        if (!this.dayPlanData) return;
        const planInst = this.dayPlanData.instructors.find(i => String(i.instructorId).trim() === String(instId).trim());
        if (!planInst) return;

        const session = planInst.sessions.find(s => s.slot === slotNum);
        if (!session) return;

        const inst = this.instructors.find(i => String(i.id).trim() === String(instId).trim());
        if (!inst) return;

        const isAr = this.lang === 'ar';
        const instDate = planInst.date || this.dayPlanData.date;
        const instDayKey = (this.comparisonDayKey === 'auto' && instDate)
            ? SDIComparisonEngine.detectDayKeyFromDate(instDate)
            : ((this.comparisonDayKey === 'auto') ? 'sun' : this.comparisonDayKey);
        const instDetailsKey = (instDayKey === 'sat') ? 'satDetails' : 'sunDetails';

        const isSup = this.isSupervisor(inst);
        let slotObj = inst.fullSchedule.find(s => s.slot === slotNum);
        if (!slotObj && isSup) {
            slotObj = {
                slot: slotNum,
                sat: 'none',
                sun: 'none',
                origSat: 'none',
                origSun: 'none'
            };
            inst.fullSchedule.push(slotObj);
            inst.fullSchedule.sort((a, b) => a.slot - b.slot);
        }

        if (slotObj) {
            if (slotObj.origSat === undefined) slotObj.origSat = slotObj.sat;
            if (slotObj.origSun === undefined) slotObj.origSun = slotObj.sun;

            const prevDetails = slotObj[instDetailsKey] || {};
            const baselineStatus = (instDayKey === 'sat') 
                ? (slotObj.origSat || slotObj.sat) 
                : (slotObj.origSun || slotObj.sun);
            const wasEmptyInBaseline = (baselineStatus === 'empty' || baselineStatus === 'none') || !!prevDetails.isFixed || !!session.isFixed;

            slotObj[instDayKey] = 'occupied';
            slotObj[instDetailsKey] = {
                studentName: session.studentName,
                studentId: session.studentId,
                course: session.course,
                location: session.location,
                isDouble: session.isDouble,
                classType: session.classType,
                isDoublePart1: session.isDoublePart1,
                isDoublePart2: session.isDoublePart2,
                isFixed: wasEmptyInBaseline,
                note: wasEmptyInBaseline ? 'Fixed' : '',
                hasDualStudents: !!session.hasDualStudents,
                student2Name: session.student2Name || '',
                student2Id: session.student2Id || '',
                student2Course: session.student2Course || ''
            };
        }

        if (isSup) {
            if (typeof SDIMasterRoster !== 'undefined') {
                SDIMasterRoster.pruneSupervisorSchedule(inst);
            } else {
                inst.fullSchedule = inst.fullSchedule.filter(s => s.sat === 'occupied' || s.sun === 'occupied');
                let occ = 0;
                inst.fullSchedule.forEach(s => {
                    if (s.sat === 'occupied') occ++;
                    if (s.sun === 'occupied') occ++;
                });
                inst.occupied = occ;
                inst.capacity = occ;
                inst.empty = 0;
                inst.rate = occ > 0 ? "100.0" : "0.0";
                inst.slotsRows = [];
            }
        } else if (typeof SDIPdfParser !== 'undefined') {
            inst.slotsRows = SDIPdfParser.generateEmptySlotsRows(inst.fullSchedule, inst.minSlot, inst.maxSlot);
        }

        this.syncStateWithServer(`اعتماد الحصة ${slotNum} للمدرب (${inst.shortName || inst.name}) وتسجيلها كـ (مشغول - Fixed)`);
        this.refresh();
        this.showToast(isAr 
            ? `✅ تم اعتماد الحصة ${slotNum} للمدرب (${inst.shortName || inst.name}) وتسجيلها كـ (مشغول - Fixed) بنجاح.` 
            : `✅ Slot ${slotNum} for instructor (${inst.shortName || inst.name}) recorded as (Occupied - Fixed) successfully.`);
    }


    /* ================= تصدير المقارنة كـ Excel ================= */
    async exportComparisonExcel() {
        try { await this.ensureVendor('xlsx'); } catch (e) {
            this.showToast(`⚠️ ${this.t('vendorLoadFailed', { lib: 'Excel (XLSX)' })}`);
            return;
        }
        if (!this.dayPlanData) {
            alert("لا توجد بيانات خطة يومية للتصدير.");
            return;
        }
        const comparison = SDIComparisonEngine.compare(this.instructors, this.dayPlanData, this.comparisonDayKey);
        SDIComparisonEngine.exportComparisonToExcel(comparison);
    }

    /* ================= طباعة تقرير المقارنة كـ PDF ================= */
    printComparisonReport() {
        this.switchTab('comparison');
        setTimeout(() => window.print(), 300);
    }

    /* ================= طباعة مضغوطة للحصص الفارغة النهائية (أقل أوراق) ================= */
    buildCompactEmptyModel() {
        if (typeof SDICompactEmptyReport === 'undefined') return null;
        let rows = [];
        if (this.freeSlotsData && typeof SDIThreeWayComparison !== 'undefined') {
            const result = SDIThreeWayComparison.compare(this.instructors, this.dayPlanData, this.freeSlotsData);
            // المدربون المشتركون مع Availability فقط: جداول Free Slots الكاملة
            // البياض (مشرف/محاضر) ليست حصصًا فارغة قابلة للجدولة.
            rows = result.overlapRows || [];
        } else {
            // بلا Free Slots: نمط Availability (مجموعتا السبت/الأحد) كحصص فارغة ظاهرة
            const groupLabel = { sat: 'SAT-MON-WED', sun: 'SUN-TUE-THU' };
            (this.instructors || []).forEach(inst => {
                (inst.slotsRows || []).forEach(row => {
                    const slotNum = parseInt(String(row.slotDisplay).replace(/\D/g, ''), 10);
                    ['sat', 'sun'].forEach(group => {
                        const occupied = row[group] === 'مشغولة' || row[group] === 'occupied';
                        rows.push({
                            instructorId: String(inst.id), instructorName: inst.name,
                            date: groupLabel[group], day: '', slot: slotNum, time: '',
                            classification: occupied ? 'CONFIRMED_ALL_THREE' : 'ALL_EMPTY_FREE',
                            isError: false
                        });
                    });
                });
            });
        }
        return SDICompactEmptyReport.buildModel(rows, this.instructors);
    }

    printCompactEmptySlots() {
        const model = this.buildCompactEmptyModel();
        if (!model) return;
        let container = document.getElementById('compact-print-container');
        if (!container) {
            container = document.createElement('div');
            container.id = 'compact-print-container';
            document.body.appendChild(container);
        }
        const issuedAt = new Date().toLocaleString(this.lang === 'ar' ? 'ar-AE' : 'en-GB', { hour12: false });
        container.innerHTML = SDICompactEmptyReport.renderHtml(model, { lang: this.lang, issuedAt });
        document.body.classList.add('printing-compact');
        const cleanup = () => document.body.classList.remove('printing-compact');
        window.addEventListener('afterprint', cleanup, { once: true });
        setTimeout(() => { window.print(); setTimeout(cleanup, 800); }, 100);
    }

    /* ================= تحميل بيانات عيّنة خطة اليوم (بطلب صريح، ليست رسمية) ================= */
    loadDefaultDayPlanSample() {
        if (typeof DEFAULT_DAY_PLAN_DATA !== 'undefined') {
            this.dayPlanData = JSON.parse(JSON.stringify(DEFAULT_DAY_PLAN_DATA));
            this.dayPlanFileName = `${this.dayPlanData.fileName || 'Day Plan'} — بيانات عيّنة (ليست ملفاً رسمياً)`;
            this.dayPlanFileTime = "⚡ بيانات عيّنة للتجربة فقط";
            localStorage.setItem('sdi_day_plan_data', JSON.stringify(this.dayPlanData));
            localStorage.setItem('sdi_day_plan_filename', this.dayPlanFileName);
            localStorage.setItem('sdi_day_plan_filetime', this.dayPlanFileTime);
            // تطبيق واعتماد الحصص فورياً في الجدول التفاعلي بحيث تسجل الحصص الإضافية كـ (مشغول - Fixed)
            this.applyPlanToSchedule('all', true);

            this.syncStateWithServer("تحميل بيانات عيّنة خطة اليوم (ليست ملفاً رسمياً) وتثبيت الحصص اليدوية (مشغول - Fixed)");
            this.refresh();
            this.showToast(this.lang === 'ar'
                ? "✅ تم تحميل بيانات عيّنة خطة اليوم (ليست ملفاً رسمياً) وتسجيل الحصص اليدوية كـ (مشغول - Fixed) في المحرر التفاعلي!"
                : "✅ Loaded sample Day Plan data (not an official file) and recorded extra slots as (Occupied - Fixed) in interactive editor!");
        }
    }

    /* ================= معالجة رفع ملف أو عدة ملفات لخطة اليوم في نفس الوقت ================= */
    async handleUploadedDayPlanFile(filesInput) {
        if (!filesInput) return;
        const files = (filesInput instanceof File) 
            ? [filesInput] 
            : (Array.isArray(filesInput) ? filesInput : Array.from(filesInput));
        if (files.length === 0) return;
        if (!(await this.validateUploadFiles(files))) return;
        try {
            await this.ensureVendorForFiles(files);
        } catch (e) {
            this.showToast(`⚠️ ${this.t('vendorLoadFailed', { lib: 'PDF/Excel' })}`);
            return;
        }

        const isMultiple = files.length > 1;
        const primaryFile = files[0];
        const displayFileName = isMultiple 
            ? `${files.length} ملفات (${files.map(f => f.name).join(' + ')})` 
            : primaryFile.name;

        const loadingModal = document.getElementById('parsing-loading-modal');
        if (loadingModal) {
            document.getElementById('parsing-loading-title').innerText = 
                (this.lang === 'ar') 
                    ? (isMultiple ? `جاري تحليل ${files.length} ملفات لخطة اليوم (Day Plan)...` : 'جاري تحليل ملف خطة اليوم (Day Plan)...')
                    : (isMultiple ? `Parsing ${files.length} Day Plan files...` : 'Parsing Instructor Day Plan...');
            document.getElementById('parsing-loading-desc').innerText = 
                (this.lang === 'ar') 
                    ? `الملفات: ${files.map(f => f.name).join(', ')} (مطابقة الحصص، رصد الحصص الزائدة والساحة/الشارع فورياً)` 
                    : `Files: ${files.map(f => f.name).join(', ')} (Extracting slots, extra manual bookings, and Yard/Road)`;
            loadingModal.style.display = 'flex';
        }

        try {
            let parsedDayPlan;
            if (isMultiple) {
                parsedDayPlan = await SDIDayPlanParser.parseMultipleFiles(files);
            } else {
                const fileName = primaryFile.name.toLowerCase();
                if (fileName.endsWith('.pdf')) {
                    parsedDayPlan = await SDIDayPlanParser.parsePdfFile(primaryFile);
                } else if (fileName.endsWith('.xlsx') || fileName.endsWith('.xls') || fileName.endsWith('.csv')) {
                    parsedDayPlan = await SDIDayPlanParser.parseExcelFile(primaryFile);
                } else {
                    throw new Error("يرجى اختيار ملف PDF أو Excel (.xlsx, .xls, .csv).");
                }
            }

            parsedDayPlan = SDIDayPlanParser.mergeParsed(this.dayPlanData, parsedDayPlan);
            this.dayPlanData = parsedDayPlan;
            this.dayPlanFileName = displayFileName;
            const now = new Date();
            const timeStr = now.toLocaleTimeString(this.lang === 'ar' ? 'ar-AE' : 'en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
            this.dayPlanFileTime = `⚡ ${this.lang === 'ar' ? 'تم التحليل اللحظي:' : 'Real-Time Parsed:'} ${timeStr}`;

            localStorage.setItem('sdi_day_plan_data', JSON.stringify(this.dayPlanData));
            localStorage.setItem('sdi_day_plan_filename', this.dayPlanFileName);
            localStorage.setItem('sdi_day_plan_filetime', this.dayPlanFileTime);

            // اعتماد الحصص وتسجيل الحصص الإضافية يدوياً كـ (مشغول - Fixed) في المحرر التفاعلي
            this.applyPlanToSchedule('all', true);

            const syncDesc = isMultiple
                ? `رفع ${files.length} ملفات خطة اليوم وتثبيت الحصص الإضافية (${parsedDayPlan.instructors.length} مدرب)`
                : `رفع خطة اليوم "${primaryFile.name}" وتثبيت الحصص الإضافية (مشغول - Fixed) (${parsedDayPlan.instructors.length} مدرب)`;
            this.syncStateWithServer(syncDesc);

            this.switchTab('comparison');
            this.refresh();

            if (loadingModal) loadingModal.style.display = 'none';

            const comparison = SDIComparisonEngine.compare(this.instructors, this.dayPlanData);
            const extraCount = comparison.stats?.manualExtraSessions || 0;
            const msg = (this.lang === 'ar')
                ? `🎉 تم تحليل خطة اليوم (${displayFileName}) بنجاح! تم رصد ${parsedDayPlan.stats.totalSessions} حصة (${parsedDayPlan.stats.yardSessions} ساحة / ${parsedDayPlan.stats.roadSessions} شارع)، و ${extraCount} حصة زائدة مضافة يدوياً.`
                : `🎉 Day Plan (${displayFileName}) parsed! Found ${parsedDayPlan.stats.totalSessions} sessions (${parsedDayPlan.stats.yardSessions} Yard / ${parsedDayPlan.stats.roadSessions} Road), and ${extraCount} manual extra sessions.`;
            this.showToast(msg);

            const dpViolations = this.dailyLimitViolations().filter(v => v.source === 'DAY_PLAN');
            if (dpViolations.length > 0) {
                setTimeout(() => {
                    this.showToast(this.lang === 'ar'
                        ? `⚠️ مخالفة حد الحصتين: ${dpViolations.length} طالب له 3 حصص أو أكثر في اليوم في خطة اليوم. بقيت الحصص كلها كما هي دون حذف ويجب مراجعة المخالفة في قسم المقارنة.`
                        : `⚠️ Daily-limit violation: ${dpViolations.length} student(s) with 3+ sessions in one day in the Day Plan. All sessions kept as-is; review in the comparison section.`);
                }, 2200);
            }
            const otherDpWarnings = (parsedDayPlan.warnings || []).filter(w => w.type !== 'STUDENT_DAILY_LIMIT_EXCEEDED');
            if (otherDpWarnings.length > 0) {
                console.warn('[SDI Day Plan parse warnings]', otherDpWarnings);
                this.addSessionWarnings(otherDpWarnings, 'Day Plan');
                setTimeout(() => this.showToast(this.lang === 'ar'
                    ? `⚠️ ${otherDpWarnings.length} تنبيه تحليل في خطة اليوم — كلها في قائمة التحذيرات بتبويب المقارنة.`
                    : `⚠️ ${otherDpWarnings.length} Day Plan parse warning(s) — all listed in the warnings panel on the comparison tab.`), 3400);
            }
            if (parsedDayPlan.clearedSlices?.length > 0) {
                const clearedText = parsedDayPlan.clearedSlices
                    .map(m => `${m.instructorName || '#' + m.instructorId} (${m.date})`).join('، ');
                setTimeout(() => this.showToast(this.lang === 'ar'
                    ? `🧹 خطة مصححة خالية: مُسحت الخطة القديمة لـ ${clearedText}.`
                    : `🧹 Corrected empty plan: cleared the previous plan for ${clearedText}.`), 1200);
            }
        } catch (err) {
            if (loadingModal) loadingModal.style.display = 'none';
            console.error(err);
            alert((this.lang === 'ar' ? 'خطأ أثناء تحليل ملف خطة اليوم: ' : 'Error parsing Day Plan: ') + err.message);
        }
    }

    /* ================= التبديل بين التبويبات ================= */
    switchTab(tabId) {
        this.activeView = tabId;
        document.querySelectorAll('.tab-btn').forEach(btn => {
            const selected = btn.dataset.tab === tabId;
            btn.classList.toggle('active', selected);
            btn.setAttribute('aria-selected', selected ? 'true' : 'false');
            btn.tabIndex = selected ? 0 : -1;
        });

        const r1 = document.getElementById('view-report-1');
        const r2 = document.getElementById('view-report-2');
        const interactive = document.getElementById('view-interactive');
        const coding = document.getElementById('view-coding');
        const comparison = document.getElementById('view-comparison');
        const predicted = document.getElementById('view-predicted');

        if (r1) r1.style.display = (tabId === 'report1') ? 'block' : 'none';
        if (r2) r2.style.display = (tabId === 'report2') ? 'block' : 'none';
        if (interactive) interactive.style.display = (tabId === 'interactive') ? 'block' : 'none';
        if (coding) coding.style.display = (tabId === 'coding') ? 'block' : 'none';
        if (comparison) comparison.style.display = (tabId === 'comparison') ? 'block' : 'none';
        if (predicted) predicted.style.display = (tabId === 'predicted') ? 'block' : 'none';

        if (tabId === 'comparison') {
            this.renderComparisonView();
        }
        if (tabId === 'predicted') {
            this.renderPredictedFreeView();
        }
    }

    /* ================= أوامر الطباعة ================= */
    printReport(type) {
        // الطباعة من أي تبويب تُخرج المحتوى المقصود فقط: نعيد تصيير
        // التقريرين ثم نخفي كل العروض الأخرى (بما فيها التكويد/المقارنة)
        this.refresh();
        const views = {
            report1: document.getElementById('view-report-1'),
            report2: document.getElementById('view-report-2'),
            interactive: document.getElementById('view-interactive'),
            coding: document.getElementById('view-coding'),
            comparison: document.getElementById('view-comparison'),
            predicted: document.getElementById('view-predicted')
        };
        const show = type === 'all' ? ['report1', 'report2'] : [type];
        Object.entries(views).forEach(([key, el]) => {
            if (el) el.style.display = show.includes(key) ? 'block' : 'none';
        });
        const restore = () => this.switchTab(this.activeView);
        window.addEventListener('afterprint', restore, { once: true });
        setTimeout(() => {
            window.print();
            setTimeout(restore, 500);
        }, 100);
    }

    /* ================= تصدير إكسل ================= */
    async exportExcel() {
        try {
            await this.ensureVendor('xlsx');
        } catch (e) {
            this.showToast(`⚠️ ${this.t('vendorLoadFailed', { lib: 'Excel (XLSX)' })}`);
            return;
        }
        // النسب أرقام عشرية (0..1) بتنسيق % في Excel، لا نصوص
        const pct = v => (parseFloat(v) || 0) / 100;

        const stats = this.computeStats();
        const wb = XLSX.utils.book_new();

        // ورقة 1: لوحة المؤشرات
        const kpiRows = [
            ["لوحة المؤشرات الإحصائية - معهد الشارقة للسياقة"],
            ["ملخص سعة التشغيل وتوزيع الحصص التدريبية"],
            ["تطوير", "م/ محمود محمد"],
            ["تاريخ التصدير", new Date().toLocaleDateString('ar-AE')],
            [],
            ["المؤشر", "القيمة"],
            ["إجمالي السعة المتاحة", stats.totalCap],
            ["إجمالي الحصص المشغولة", stats.totalOcc],
            ["إجمالي الحصص الفارغة", stats.totalEmp],
            ["نسبة الإشغال الكلية", pct(stats.overallRate)],
            [],
            ["الفئة", "المشغول", "الفارغ", "نسبة الإشغال"],
            ["مركبة خفيفة - جير عادي (LMFM)", stats.categories.LMFM.occ, stats.categories.LMFM.emp, pct(stats.categories.LMFM.rate)],
            ["مركبة خفيفة - أوتوماتيك (LMFA)", stats.categories.LMFA.occ, stats.categories.LMFA.emp, pct(stats.categories.LMFA.rate)],
            ["دراجة نارية (MC)", stats.categories.MC.occ, stats.categories.MC.emp, pct(stats.categories.MC.rate)],
            ["شاحنة ثقيلة (HTFM)", stats.categories.HT.occ, stats.categories.HT.emp, pct(stats.categories.HT.rate)],
            ["باص ثقيل (HBFM)", (stats.categories.HB || stats.categories.LB) ? (stats.categories.HB || stats.categories.LB).occ : 0, (stats.categories.HB || stats.categories.LB) ? (stats.categories.HB || stats.categories.LB).emp : 0, pct((stats.categories.HB || stats.categories.LB) ? (stats.categories.HB || stats.categories.LB).rate : "0.0")]
        ];

        const ws1 = XLSX.utils.aoa_to_sheet(kpiRows);
        ['B10', 'D13', 'D14', 'D15', 'D16', 'D17'].forEach(addr => {
            if (ws1[addr]) ws1[addr].z = '0.0%';
        });
        XLSX.utils.book_append_sheet(wb, ws1, "لوحة المؤشرات");

        // ورقة 2: أداء المدربين
        const perfRows = [
            ["اسم المدرب", "كود الوردية", "الفئة", "السعة الكلية", "مشغولة", "فارغة", "معدل الإشغال"]
        ];
        stats.instructorStats.forEach(inst => {
            perfRows.push([
                inst.name,
                inst.shiftCode,
                inst.categoryAr,
                inst.cap,
                inst.occ,
                inst.emp,
                pct(inst.rate)
            ]);
        });

        const ws2 = XLSX.utils.aoa_to_sheet(perfRows);
        for (let r = 2; r <= perfRows.length; r++) {
            if (ws2[`G${r}`]) ws2[`G${r}`].z = '0.0%';
        }
        XLSX.utils.book_append_sheet(wb, ws2, "أداء المدربين");

        XLSX.writeFile(wb, `SDI_Schedule_Reports_${new Date().toISOString().split('T')[0]}.xlsx`);
        this.showToast("تم تصدير ملف الإكسل بنجاح.");
    }

    /* ================= الوضع الليلي / الفاتح ================= */
    toggleTheme() {
        this.theme = (this.theme === 'light') ? 'dark' : 'light';
        localStorage.setItem('sdi_theme', this.theme);
        this.applyTheme(this.theme);
    }

    applyTheme(theme) {
        if (theme === 'dark') {
            document.body.classList.add('dark-theme');
            const icon = document.getElementById('theme-icon');
            if (icon) icon.innerText = '☀️';
        } else {
            document.body.classList.remove('dark-theme');
            const icon = document.getElementById('theme-icon');
            if (icon) icon.innerText = '🌙';
        }
    }

    /* ================= التنبيهات ================= */
    showToast(message) {
        const container = document.getElementById('toast-container');
        if (!container) return;

        const toast = document.createElement('div');
        toast.className = 'toast';
        const icon = document.createElement('span');
        icon.textContent = 'ℹ️';
        const text = document.createElement('span');
        text.textContent = String(message ?? '');
        toast.append(icon, text);
        container.appendChild(toast);

        setTimeout(() => {
            toast.style.opacity = '0';
            setTimeout(() => toast.remove(), 300);
        }, 3200);
    }


    /* ================= 👥 المستخدم الحالي والصلاحيات ================= */
    roleLabel(role) {
        const labels = {
            ar: { admin: 'مدير', editor: 'محرر', viewer: 'مشاهد' },
            en: { admin: 'Admin', editor: 'Editor', viewer: 'Viewer' }
        };
        return (labels[this.lang] || labels.ar)[role] || role;
    }

    async loadCurrentUser() {
        try {
            const res = await fetch('/api/auth/me');
            if (res.status === 401) { window.location.replace('/login'); return; }
            if (!res.ok) return;
            const data = await res.json();
            this.currentUser = data.user;
            document.body.classList.toggle('role-viewer', data.user.role === 'viewer');
            document.body.classList.toggle('role-editor', data.user.role === 'editor');
            document.body.classList.toggle('role-admin', data.user.role === 'admin');
            const chip = document.getElementById('current-user-chip');
            if (chip) {
                chip.textContent = `👤 ${data.user.username} · ${this.roleLabel(data.user.role)}`;
                chip.style.display = '';
            }
            const show = (id, on) => {
                const el = document.getElementById(id);
                if (el) el.style.display = on ? '' : 'none';
            };
            show('manage-users-btn', data.user.role === 'admin');
            show('change-password-btn', true);
            show('logout-btn', true);
            const setText = (id, ar, en) => {
                const el = document.getElementById(id);
                if (el) el.textContent = this.lang === 'ar' ? ar : en;
            };
            setText('manage-users-text', 'المستخدمون', 'Users');
            setText('change-password-text', 'كلمة المرور', 'Password');
            setText('logout-text', 'خروج', 'Sign out');
        } catch (e) { /* الخادم غير متاح: شارة الاتصال تُظهر ذلك */ }
    }

    async logout() {
        try {
            await fetch('/api/auth/logout', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-SDI-Request': '1' },
                body: '{}'
            });
        } catch (e) { /* أكمل الخروج محليًا */ }
        window.location.replace('/login');
    }

    closeUsersModal() {
        this.hideModal(document.getElementById('users-modal'));
    }

    setUsersModalSize(size) {
        const card = document.getElementById('users-modal-card');
        if (card) card.className = 'sdi-modal-card modal-' + size;
    }

    openChangePasswordModal() {
        const isAr = this.lang === 'ar';
        document.getElementById('users-modal-title').textContent =
            isAr ? '🔑 تغيير كلمة المرور' : '🔑 Change password';
        this.setUsersModalSize('sm');
        document.getElementById('users-modal-body').innerHTML = `
            <div class="users-scroll"><div class="users-form-grid users-form-single">
                <label>${isAr ? 'كلمة المرور الحالية' : 'Current password'}
                    <input type="password" id="pw-current" class="form-control" autocomplete="current-password"></label>
                <label>${isAr ? 'كلمة المرور الجديدة (8 أحرف على الأقل)' : 'New password (at least 8 characters)'}
                    <input type="password" id="pw-new" class="form-control" autocomplete="new-password"></label>
                <label>${isAr ? 'تأكيد كلمة المرور الجديدة' : 'Confirm new password'}
                    <input type="password" id="pw-confirm" class="form-control" autocomplete="new-password"></label>
            </div>
            <p class="modal-note">${isAr
                ? 'بعد التغيير تُلغى جلساتك على الأجهزة الأخرى وتبقى جلستك هنا.'
                : 'Other sessions are revoked; this session stays signed in.'}</p></div>
            <div class="modal-footer">
                <button class="btn btn-outline" data-action="close-users-modal">${isAr ? 'إلغاء' : 'Cancel'}</button>
                <button class="btn btn-primary" data-action="password-change-submit">${isAr ? 'حفظ كلمة المرور' : 'Save password'}</button>
            </div>`;
        this.showModal(document.getElementById('users-modal'));
    }

    async submitChangePassword() {
        const isAr = this.lang === 'ar';
        const current = document.getElementById('pw-current')?.value || '';
        const next = document.getElementById('pw-new')?.value || '';
        const confirm = document.getElementById('pw-confirm')?.value || '';
        if (next.length < 8) {
            this.showToast(isAr ? '⚠️ كلمة المرور الجديدة 8 أحرف على الأقل.' : '⚠️ New password must be at least 8 characters.');
            return;
        }
        if (next !== confirm) {
            this.showToast(isAr ? '⚠️ تأكيد كلمة المرور غير مطابق.' : '⚠️ Password confirmation does not match.');
            return;
        }
        const res = await fetch('/api/auth/change-password', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-SDI-Request': '1' },
            body: JSON.stringify({ currentPassword: current, newPassword: next })
        });
        if (res.ok) {
            this.closeUsersModal();
            this.showToast(isAr ? '✅ تم تغيير كلمة المرور.' : '✅ Password changed.');
        } else {
            this.showToast(isAr ? '⚠️ كلمة المرور الحالية غير صحيحة.' : '⚠️ Current password is incorrect.');
        }
    }

    async openUsersModal() {
        const isAr = this.lang === 'ar';
        document.getElementById('users-modal-title').textContent =
            isAr ? '👥 إدارة المستخدمين والصلاحيات' : '👥 Users & permissions';
        this.setUsersModalSize('lg');
        const body = document.getElementById('users-modal-body');
        body.innerHTML = `<div class="users-scroll"><p class="users-loading">${isAr ? 'جارٍ التحميل…' : 'Loading…'}</p></div>`;
        this.showModal(document.getElementById('users-modal'));
        const res = await fetch('/api/users');
        if (!res.ok) {
            body.innerHTML = `<div class="users-scroll"><p class="users-loading">${isAr ? '⚠️ تعذر تحميل المستخدمين.' : '⚠️ Could not load users.'}</p></div>`;
            return;
        }
        const { users } = await res.json();
        const roleOptions = selected => ['admin', 'editor', 'viewer']
            .map(r => `<option value="${r}" ${r === selected ? 'selected' : ''}>${this.roleLabel(r)}</option>`)
            .join('');
        const rows = users.map(u => `
            <tr>
                <td><strong>${this.escapeHtml(u.username)}</strong>${u.disabled ? ` <span class="badge-three-plus">${isAr ? 'معطّل' : 'Disabled'}</span>` : ''}</td>
                <td><select class="form-control" id="role-${this.escapeHtml(u.username)}">${roleOptions(u.role)}</select></td>
                <td><input type="password" class="form-control" id="pw-${this.escapeHtml(u.username)}"
                    placeholder="${isAr ? 'كلمة مرور جديدة (اختياري)' : 'New password (optional)'}" autocomplete="new-password"></td>
                <td class="users-actions-cell">
                    <button class="btn btn-primary btn-sm" data-action="user-save" data-username="${this.escapeHtml(u.username)}">${isAr ? 'حفظ' : 'Save'}</button>
                    <button class="btn btn-outline btn-sm" data-action="user-toggle-disabled"
                        data-username="${this.escapeHtml(u.username)}" data-disabled="${u.disabled ? '0' : '1'}">
                        ${u.disabled ? (isAr ? 'تفعيل' : 'Enable') : (isAr ? 'تعطيل' : 'Disable')}</button>
                </td>
            </tr>`).join('');
        body.innerHTML = `
            <div class="users-scroll"><div class="users-table-wrap"><table class="users-table">
                <thead><tr>
                    <th>${isAr ? 'اسم المستخدم' : 'Username'}</th>
                    <th>${isAr ? 'الصلاحية' : 'Role'}</th>
                    <th>${isAr ? 'إعادة تعيين كلمة المرور' : 'Reset password'}</th>
                    <th></th>
                </tr></thead><tbody>${rows}</tbody>
            </table></div>
            <h4 class="modal-section-title">${isAr ? 'إضافة مستخدم' : 'Add user'}</h4>
            <div class="users-form-grid">
                <label>${isAr ? 'اسم المستخدم' : 'Username'}
                    <input id="new-user-name" class="form-control" autocapitalize="none" spellcheck="false"
                        placeholder="editor1"></label>
                <label>${isAr ? 'كلمة المرور (8+)' : 'Password (8+)'}
                    <input id="new-user-password" type="password" class="form-control" autocomplete="new-password"></label>
                <label>${isAr ? 'الصلاحية' : 'Role'}
                    <select id="new-user-role" class="form-control">${roleOptions('viewer')}</select></label>
                <button class="btn btn-success" data-action="user-create">${isAr ? 'إضافة' : 'Add'}</button>
            </div>
            <p class="modal-note">${isAr
                ? 'المدير: كل شيء + إدارة المستخدمين والمسح الكلي. المحرر: رفع وتعديل وطباعة دون مسح كلي. المشاهد: عرض وبحث وطباعة فقط. تغيير كلمة المرور أو الصلاحية أو التعطيل يلغي جلسات المستخدم فورًا.'
                : 'Admin: everything incl. user management and full wipe. Editor: upload/edit/print, no full wipe. Viewer: view/search/print only. Password, role, or disable changes revoke sessions immediately.'}</p></div>`;
    }

    async createUserFromModal() {
        const isAr = this.lang === 'ar';
        const res = await fetch('/api/users', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-SDI-Request': '1' },
            body: JSON.stringify({
                username: document.getElementById('new-user-name')?.value.trim(),
                password: document.getElementById('new-user-password')?.value,
                role: document.getElementById('new-user-role')?.value
            })
        });
        if (res.ok) {
            this.showToast(isAr ? '✅ أُضيف المستخدم.' : '✅ User added.');
            this.openUsersModal();
        } else {
            const data = await res.json().catch(() => ({}));
            this.showToast(`⚠️ ${data.detail || (isAr ? 'تعذرت الإضافة.' : 'Could not add user.')}`);
        }
    }

    async saveUserFromModal(username) {
        const isAr = this.lang === 'ar';
        const payload = { role: document.getElementById(`role-${username}`)?.value };
        const pw = document.getElementById(`pw-${username}`)?.value;
        if (pw) payload.password = pw;
        const res = await fetch(`/api/users/${encodeURIComponent(username)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-SDI-Request': '1' },
            body: JSON.stringify(payload)
        });
        if (res.ok) {
            this.showToast(isAr ? '✅ حُفظ المستخدم.' : '✅ User saved.');
            this.openUsersModal();
            this.loadCurrentUser();
        } else {
            const data = await res.json().catch(() => ({}));
            this.showToast(`⚠️ ${data.detail || (isAr ? 'تعذر الحفظ.' : 'Could not save.')}`);
        }
    }

    async toggleUserDisabled(username, disabled) {
        const isAr = this.lang === 'ar';
        const res = await fetch(`/api/users/${encodeURIComponent(username)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-SDI-Request': '1' },
            body: JSON.stringify({ disabled })
        });
        if (res.ok) {
            this.showToast(isAr ? '✅ تم التحديث.' : '✅ Updated.');
            this.openUsersModal();
        } else {
            const data = await res.json().catch(() => ({}));
            this.showToast(`⚠️ ${data.detail || (isAr ? 'تعذر التحديث.' : 'Could not update.')}`);
        }
    }

    /* ================= تفويض أحداث موحد (بدل onclick/on* المضمّنة، لعمل CSP صارمة) ================= */
    setupDelegatedEvents() {
        document.addEventListener('click', (e) => {
            const overlay = e.target.closest ? e.target.closest('[data-overlay-self-close]') : null;
            if (overlay && e.target === overlay) { overlay.style.display = 'none'; return; }
            // النقر على خلفية أي حوار يغلقه (نفس سلوك Esc)
            if (e.target.matches && e.target.matches('[role="dialog"][aria-modal="true"]')) {
                this.hideModal(e.target); return;
            }
            const el = e.target.closest ? e.target.closest('[data-action]') : null;
            if (!el) return;
            const a = el.dataset.action;
            const instId = el.dataset.instId;
            const slot = parseInt(el.dataset.slot, 10);
            const dayGroup = el.dataset.dayGroup;
            switch (a) {
                case 'show-share': this.showNetworkShareModal(); break;
                case 'close-share': this.closeNetworkShareModal(); break;
                case 'upload-availability': document.getElementById('universal-file-input')?.click(); break;
                case 'upload-dayplan': document.getElementById('dayplan-file-input')?.click(); break;
                case 'upload-free-slots': document.getElementById('free-slots-file-input')?.click(); break;
                case 'toggle-language': this.toggleLanguage(); break;
                case 'logout': this.logout(); break;
                case 'manage-users': this.openUsersModal(); break;
                case 'change-password': this.openChangePasswordModal(); break;
                case 'close-users-modal': this.closeUsersModal(); break;
                case 'user-create': this.createUserFromModal(); break;
                case 'user-save': this.saveUserFromModal(el.dataset.username); break;
                case 'user-toggle-disabled': this.toggleUserDisabled(el.dataset.username, el.dataset.disabled === '1'); break;
                case 'password-change-submit': this.submitChangePassword(); break;
                case 'toggle-theme': this.toggleTheme(); break;
                case 'switch-tab': this.switchTab(el.dataset.tabTarget); break;
                case 'export-excel': this.exportExcel(); break;
                case 'export-comparison-excel': this.exportComparisonExcel(); break;
                case 'export-threeway-excel': this.exportThreeWayExcel(); break;
                case 'print-report': this.printReport(el.dataset.printType); break;
                case 'print-compact': this.printCompactEmptySlots(); break;
                case 'print-comparison': this.printComparisonReport(); break;
                case 'open-reset': this.openResetModal(); break;
                case 'close-reset': this.closeResetModal(); break;
                case 'reset-choice': this.executeZeroReset(el.dataset.resetType); break;
                case 'reset-all-data': this.resetAllData(); break;
                case 'copy': this.copyToClipboard(el.dataset.copyTarget); break;
                case 'close-slot-modal': this.closeSlotModal(); break;
                case 'close-instructor-modal': this.closeInstructorModal(); break;
                case 'delete-instructor-modal': this.deleteInstructorFromModal(); break;
                case 'close-overlay': {
                    const o = document.getElementById(el.dataset.overlayId);
                    if (o) o.style.display = 'none';
                    break;
                }
                case 'open-instructor-edit': this.openInstructorModal('edit', instId); break;
                case 'open-instructor-create': this.openInstructorModal('create'); break;
                case 'select-instructor': this.selectInstructor(instId); break;
                case 'apply-single-slot': this.applySingleSlotToSchedule(instId, slot); break;
                case 'toggle-slot': this.toggleSlot(instId, slot, dayGroup); break;
                case 'toggle-slot-location': this.toggleSlotLocation(instId, slot, dayGroup); break;
                case 'toggle-slot-class-type': this.toggleSlotClassType(instId, slot, dayGroup); break;
                case 'toggle-slot-fixed': this.toggleSlotFixed(instId, slot, dayGroup); break;
                case 'open-slot-modal': this.openSlotModal(instId, slot, dayGroup); break;
                case 'toggle-sat-thu': this.toggleSatThu(instId, slot, el.dataset.status); break;
                case 'set-shift-all': this.setShiftAllSlots(instId, el.dataset.status); break;
                case 'set-period-filter': this.setPeriodFilter(el.dataset.value); break;
                case 'toggle-coding-collapse': this.toggleCodingFormCollapse(); break;
                case 'clear-inline-form': this.clearInlineForm(); break;
                case 'clear-tab4-form': this.clearTab4Form(); break;
                case 'quick-switch-shift': this.quickSwitchShift(instId, el.dataset.value); break;
                case 'populate-coding': this.populateCodingForm(instId); break;
                case 'open-instructor-schedule': this.openInstructorInSchedule(instId); break;
                case 'delete-instructor-quick': this.deleteInstructorQuick(instId); break;
                case 'load-default-dayplan': this.loadDefaultDayPlanSample(); break;
                case 'set-comparison-filter': this.setComparisonFilter(el.dataset.value); break;
                case 'apply-plan': this.applyPlanToSchedule(instId); break;
                case 'set-threeway-filter': this.setThreeWayFilter(el.dataset.value); break;
                case 'toggle-warnings': this.warningsPanelOpen = !this.warningsPanelOpen; this.renderComparisonView(); break;
                case 'clear-warnings': this.clearWarnings(); break;
                case 'clear-student-search':
                    this.studentSearchQuery = ''; this.studentSearchSubmitted = false;
                    this.renderComparisonView();
                    document.getElementById('student-search-input')?.focus();
                    break;
            }
        });
        document.addEventListener('change', (e) => {
            const el = e.target.closest ? e.target.closest('[data-change]') : null;
            if (!el) return;
            switch (el.dataset.change) {
                case 'slot-location': this.handleSlotModalLocationChange(); break;
                case 'slot-type': this.handleSlotModalTypeChange(); break;
                case 'modal-preview': this.updateModalCodePreview(); break;
                case 'inline-preview': this.updateInlinePreview(); break;
                case 'tab4-preview': this.updateTab4Preview(); break;
                case 'instructor-shift': this.changeInstructorShift(el.dataset.instId, el.value); break;
                case 'comparison-day': this.setComparisonDay(el.value); break;
                case 'comparison-instructor': this.setComparisonInstructor(el.value); break;
                case 'threeway-date': this.setThreeWayDate(el.value); break;
            }
        });
        document.addEventListener('input', (e) => {
            const el = e.target.closest ? e.target.closest('[data-input]') : null;
            if (!el) return;
            if (el.dataset.input === 'modal-preview') this.updateModalCodePreview();
            else if (el.dataset.input === 'inline-preview') this.updateInlinePreview();
            else if (el.dataset.input === 'tab4-preview') this.updateTab4Preview();
        });
        document.addEventListener('submit', (e) => {
            const form = e.target.closest ? e.target.closest('[data-form]') : null;
            if (!form) return;
            e.preventDefault();
            switch (form.dataset.form) {
                case 'slot-details': this.saveSlotModal(); break;
                case 'instructor-modal': this.saveInstructorFromModal(); break;
                case 'instructor-inline': this.saveInstructorFromInline(); break;
                case 'instructor-tab4': this.saveInstructorFromTab4(); break;
                case 'student-search': {
                    const input = document.getElementById('student-search-input');
                    this.studentSearchQuery = input ? input.value : '';
                    this.studentSearchSubmitted = true;
                    this.renderComparisonView();
                    document.getElementById('student-search-input')?.focus();
                    break;
                }
            }
        });
        // تلميح الحصة عند التمرير (بدل onmouseenter/onmousemove/onmouseleave)
        document.addEventListener('mouseover', (e) => {
            const direct = e.target.closest ? e.target.closest('[data-slot-tooltip]') : null;
            const proxy = e.target.closest ? e.target.closest('[data-slot-tooltip-proxy]') : null;
            if (direct) this.showSlotTooltip(e, direct);
            else if (proxy && proxy.parentElement) {
                this.showSlotTooltip(e, proxy.parentElement.querySelector('.slot-day-btn-interactive'));
            }
        });
        document.addEventListener('mousemove', (e) => this.moveSlotTooltip(e));
        document.addEventListener('mouseout', (e) => {
            if (e.target.closest && e.target.closest('[data-slot-tooltip],[data-slot-tooltip-proxy]')) {
                this.hideSlotTooltip();
            }
        });
        // أسهم لوحة المفاتيح على التبويبات (roving tabindex)
        document.addEventListener('keydown', (e) => {
            const tab = e.target.closest ? e.target.closest('[role="tab"]') : null;
            if (!tab || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
            const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
            const idx = tabs.indexOf(tab);
            const rtl = document.documentElement.dir === 'rtl';
            let next = idx;
            if (e.key === 'Home') next = 0;
            else if (e.key === 'End') next = tabs.length - 1;
            else {
                const delta = (e.key === 'ArrowRight' ? 1 : -1) * (rtl ? -1 : 1);
                next = (idx + delta + tabs.length) % tabs.length;
            }
            e.preventDefault();
            tabs[next].focus();
            this.switchTab(tabs[next].dataset.tab);
        });
        // حبس التركيز داخل النافذة المفتوحة (Tab) — Esc يُعالج في setupEventListeners
        document.addEventListener('keydown', (e) => {
            if (e.key !== 'Tab') return;
            const open = document.querySelector('[role="dialog"][aria-modal="true"]:not([style*="display: none"])');
            if (!open || open.style.display === 'none') return;
            const focusables = Array.from(open.querySelectorAll(
                'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
            )).filter(el => el.offsetParent !== null);
            if (!focusables.length) return;
            const first = focusables[0], last = focusables[focusables.length - 1];
            if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
            else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
        });
    }

    /* ================= نوافذ: فتح/إغلاق مع إدارة تركيز ================= */
    showModal(modal) {
        if (!modal) return;
        this._lastFocusedBeforeModal = document.activeElement;
        modal.style.display = 'flex';
        const target = modal.querySelector('input:not([type="hidden"]), select, button:not(.modal-close-btn), .modal-close-btn');
        if (target) target.focus();
    }

    hideModal(modal) {
        if (!modal || modal.style.display === 'none') return;
        modal.style.display = 'none';
        if (this._lastFocusedBeforeModal && document.contains(this._lastFocusedBeforeModal)) {
            this._lastFocusedBeforeModal.focus();
        }
        this._lastFocusedBeforeModal = null;
    }

    /* ================= تحميل كسول لمكتبات vendor عند أول استخدام فعلي ================= */
    ensureVendor(kind) {
        const libs = {
            pdf: { src: 'vendor/pdf-shim.mjs?v=20261224h', type: 'module', ready: () => typeof window !== 'undefined' && !!window.pdfjsLib },
            xlsx: { src: 'vendor/xlsx.full.min.js?v=20261224h', ready: () => typeof XLSX !== 'undefined' },
            chart: { src: 'vendor/chart.umd.js?v=20261224h', ready: () => typeof Chart !== 'undefined' }
        };
        const lib = libs[kind];
        if (!lib) return Promise.reject(new Error(`Unknown vendor library: ${kind}`));
        if (lib.ready()) return Promise.resolve();
        if (!this._vendorPromises[kind]) {
            this._vendorPromises[kind] = new Promise((resolve, reject) => {
                const script = document.createElement('script');
                if (lib.type) script.type = lib.type;
                script.src = lib.src;
                script.onload = () => lib.ready() ? resolve() : reject(new Error(lib.src));
                script.onerror = () => { delete this._vendorPromises[kind]; reject(new Error(lib.src)); };
                document.head.appendChild(script);
            });
        }
        return this._vendorPromises[kind];
    }

    async ensureVendorForFiles(files) {
        const kinds = new Set();
        (files || []).forEach(f => {
            const n = String(f.name || '').toLowerCase();
            if (n.endsWith('.pdf')) kinds.add('pdf');
            else if (/\.(xlsx|xls|csv)$/.test(n)) kinds.add('xlsx');
        });
        for (const kind of kinds) await this.ensureVendor(kind);
    }

    /* ================= فحص حجم وتوقيع الملفات المرفوعة قبل التحليل ================= */
    async validateUploadFiles(files) {
        for (const file of (files || [])) {
            let bytes = [];
            try {
                bytes = new Uint8Array(await file.slice(0, 8).arrayBuffer());
            } catch (e) { /* يُعامل كتوقيع غير مطابق أدناه */ }
            const check = checkUploadSignature(file.name, file.size, bytes);
            if (!check.ok) {
                const key = check.reason === 'too-large' ? 'fileTooLarge'
                    : (check.reason === 'unsupported' ? 'fileUnsupportedType' : 'fileSignatureMismatch');
                const repl = { name: file.name, ext: check.ext || '', maxMb: check.maxMb || 10 };
                const fill = (lang) => {
                    let txt = (typeof SDI_TRANSLATIONS !== 'undefined' && SDI_TRANSLATIONS[lang] && SDI_TRANSLATIONS[lang][key]) || key;
                    Object.keys(repl).forEach(k => { txt = txt.replace(new RegExp(`\\{${k}\\}`, 'g'), repl[k]); });
                    return txt;
                };
                const msg = this.t(key, repl);
                this.addSessionWarnings([{ messageAr: fill('ar'), messageEn: fill('en') }], 'Upload');
                this.showToast(`⚠️ ${msg}`);
                return false;
            }
        }
        return true;
    }

    /* ================= قائمة تحذيرات دائمة قابلة للطي (تبويب المقارنة) ================= */
    addSessionWarnings(warnings, source) {
        (warnings || []).forEach(w => {
            if (!w) return;
            const item = typeof w === 'string'
                ? { messageAr: w, messageEn: w, source: source || '' }
                : { messageAr: w.messageAr || w.messageEn || '', messageEn: w.messageEn || w.messageAr || '', source: source || w.source || '' };
            if (!item.messageAr && !item.messageEn) return;
            const key = `${item.source}|${item.messageAr}`;
            this.dismissedWarningKeys.delete(key);
            if (!this.sessionWarnings.some(x => `${x.source}|${x.messageAr}` === key)) {
                this.sessionWarnings.push(item);
            }
        });
        this.announceWarnings();
    }

    collectWarnings() {
        const all = [];
        const push = (list, source) => (list || []).forEach(w => {
            if (!w) return;
            all.push({
                messageAr: w.messageAr || w.messageEn || '',
                messageEn: w.messageEn || w.messageAr || '',
                source: source || w.source || ''
            });
        });
        (this.instructors || []).forEach(i => push(i.parseWarnings, 'Availability'));
        if (this.dayPlanData) push(this.dayPlanData.warnings, 'Day Plan');
        if (this.freeSlotsData) push(this.freeSlotsData.warnings, 'Free Slots');
        push(this.dailyLimitViolations(), '3+');
        push(this.sessionWarnings, '');
        const seen = new Set();
        return all.filter(w => {
            const key = `${w.source}|${w.messageAr}`;
            if (!w.messageAr || seen.has(key) || this.dismissedWarningKeys.has(key)) return false;
            seen.add(key);
            return true;
        });
    }

    clearWarnings() {
        this.collectWarnings().forEach(w => this.dismissedWarningKeys.add(`${w.source}|${w.messageAr}`));
        this.sessionWarnings = [];
        this.renderComparisonView();
        this.announceWarnings();
    }

    announceWarnings() {
        const live = document.getElementById('warnings-live');
        if (!live) return;
        const count = this.collectWarnings().length;
        live.textContent = count > 0 ? this.t('warningsAnnounce', { count }) : '';
    }

    renderWarningsPanelHtml() {
        const isAr = this.lang === 'ar';
        const warnings = this.collectWarnings();
        const items = warnings.map(w => `
            <li>${w.source ? `<span class="warnings-source">${this.escapeHtml(w.source)}:</span> ` : ''}${this.escapeHtml(isAr ? w.messageAr : w.messageEn)}</li>`).join('');
        return `
        <section class="warnings-panel no-print" role="region" aria-label="${this.escapeHtml(this.t('warningsPanelTitle'))}">
            <div class="warnings-panel-header">
                <strong>⚠️ ${this.escapeHtml(this.t('warningsPanelTitle'))}</strong>
                <span class="warnings-count-badge">${this.escapeHtml(this.t('warningsPanelCount', { count: warnings.length }))}</span>
                <span style="flex:1"></span>
                <button type="button" class="btn btn-outline btn-sm" data-action="toggle-warnings"
                    aria-expanded="${this.warningsPanelOpen ? 'true' : 'false'}" aria-controls="warnings-panel-body">
                    ${this.escapeHtml(this.t('btnToggleWarnings'))} ${this.warningsPanelOpen ? '▲' : '▼'}
                </button>
                <button type="button" class="btn btn-outline btn-sm" data-action="clear-warnings" ${warnings.length ? '' : 'disabled'}>
                    ${this.escapeHtml(this.t('btnClearWarnings'))}
                </button>
            </div>
            <div id="warnings-panel-body" ${this.warningsPanelOpen ? '' : 'hidden'}>
                <p style="font-size:12.5px;color:#92400e;margin-top:8px;">${this.escapeHtml(this.t('warningsPanelHint'))}</p>
                ${warnings.length
                    ? `<ul class="warnings-list">${items}</ul>`
                    : `<p style="margin-top:8px;">✅ ${this.escapeHtml(this.t('warningsPanelEmpty'))}</p>`}
            </div>
        </section>`;
    }

    /* ================= بحث طالب برقم القيد عبر التقارير الثلاثة ================= */
    renderStudentSearchHtml() {
        const isAr = this.lang === 'ar';
        let resultsHtml = '';
        if (this.studentSearchSubmitted) {
            let threeWayRows = [];
            if (this.freeSlotsData && typeof SDIThreeWayComparison !== 'undefined') {
                try {
                    threeWayRows = SDIThreeWayComparison.compare(
                        this.instructors, this.dayPlanData, this.freeSlotsData).rows || [];
                } catch (e) { threeWayRows = []; }
            }
            const result = searchStudentSessions(this.studentSearchQuery, {
                instructors: this.instructors,
                dayPlanData: this.dayPlanData,
                freeSlotsData: this.freeSlotsData,
                threeWayRows
            });
            if (result.tooShort) {
                resultsHtml = `<p role="status">⚠️ ${this.escapeHtml(this.t('studentSearchTooShort'))}</p>`;
            } else if (!result.rows.length) {
                resultsHtml = `<p role="status">ℹ️ ${this.escapeHtml(this.t('studentSearchNoResults', { query: result.query }))}</p>`;
            } else {
                const shown = result.rows.slice(0, 200);
                const sourceLabel = s => this.t(s === 'Availability' ? 'sourceAvailability'
                    : (s === 'Day Plan' ? 'sourceDayPlan' : 'sourceFreeSlots'));
                const rowsHtml = shown.map(r => `
                    <tr class="${r.isThreePlusDay ? 'student-row-three-plus' : ''}">
                        <td><bdi>${this.escapeHtml(r.studentId)}</bdi></td>
                        <td>${this.escapeHtml(r.studentName || '—')}</td>
                        <td>${this.escapeHtml(r.instructorName || '—')}<br><small>#${this.escapeHtml(r.instructorId)}</small></td>
                        <td>${this.escapeHtml(r.date || '—')}<br><small>${this.escapeHtml(r.day || '')}</small></td>
                        <td>${this.escapeHtml(r.slot)}${r.time ? `<br><small>${this.escapeHtml(r.time)}</small>` : ''}${r.course ? `<br><small>${this.escapeHtml(r.course)}</small>` : ''}</td>
                        <td>${this.escapeHtml(sourceLabel(r.source))}</td>
                        <td>${this.escapeHtml((isAr ? r.classificationAr : r.classificationEn) || this.t('matchNotAvailable'))}
                            ${r.isThreePlusDay ? `<br><span class="badge-three-plus">${this.escapeHtml(this.t('badgeThreePlusDay'))} (${this.escapeHtml(r.dayCount)})</span>` : ''}</td>
                    </tr>`).join('');
                resultsHtml = `
                    <p role="status" style="font-weight:700;">${this.escapeHtml(this.t('studentSearchResultsCount', { count: result.total }))}</p>
                    ${result.total > shown.length ? `<p>${this.escapeHtml(this.t('studentSearchTruncated', { shown: shown.length, count: result.total }))}</p>` : ''}
                    <div class="student-search-results">
                    <table class="comparison-table">
                        <thead><tr>
                            <th scope="col">${this.escapeHtml(this.t('colStudentId'))}</th>
                            <th scope="col">${this.escapeHtml(this.t('colStudentName'))}</th>
                            <th scope="col">${this.escapeHtml(this.t('colInstructor'))}</th>
                            <th scope="col">${this.escapeHtml(this.t('colDateDay'))}</th>
                            <th scope="col">${this.escapeHtml(this.t('colSlotTime'))}</th>
                            <th scope="col">${this.escapeHtml(this.t('colSource'))}</th>
                            <th scope="col">${this.escapeHtml(this.t('colMatchStatus'))}</th>
                        </tr></thead>
                        <tbody>${rowsHtml}</tbody>
                    </table></div>`;
            }
        }
        return `
        <section class="student-search-card no-print" role="region" aria-label="${this.escapeHtml(this.t('studentSearchTitle'))}">
            <h3 style="margin:0;">🔎 ${this.escapeHtml(this.t('studentSearchTitle'))}</h3>
            <p style="font-size:12.5px;color:var(--text-secondary);margin-top:4px;">${this.escapeHtml(this.t('studentSearchHint'))}</p>
            <form class="student-search-form" data-form="student-search">
                <div class="form-group">
                    <label for="student-search-input">${this.escapeHtml(this.t('studentSearchLabel'))}</label>
                    <input type="search" id="student-search-input" class="form-control" inputmode="numeric"
                        autocomplete="off" placeholder="${this.escapeHtml(this.t('studentSearchPlaceholder'))}"
                        value="${this.escapeHtml(this.studentSearchQuery)}">
                </div>
                <button type="submit" class="btn btn-primary">${this.escapeHtml(this.t('btnStudentSearch'))}</button>
                <button type="button" class="btn btn-outline" data-action="clear-student-search">${this.escapeHtml(this.t('btnStudentSearchClear'))}</button>
            </form>
            <div aria-live="polite">${resultsHtml}</div>
        </section>`;
    }

    setupEventListeners() {
        this.setupDelegatedEvents();
        // 1. الاستماع لرفع ملف جدول الإتاحة (Availability)
        const fileInput = document.getElementById('universal-file-input');
        if (fileInput) {
            fileInput.addEventListener('click', (e) => {
                e.target.value = ''; // تصفير القيمة لضمان التقاط نفس الملف عند تكرار اختياره
            });
            fileInput.addEventListener('change', (e) => {
                if (e.target.files.length > 0) {
                    const file = e.target.files[0];
                    e.target.value = '';
                    this.handleUploadedFile(file);
                }
            });
        }

        // 2. الاستماع لرفع ملف أو عدة ملفات لخطة اليوم (Instructor Day Plan)
        const dayPlanInput = document.getElementById('dayplan-file-input');
        if (dayPlanInput) {
            dayPlanInput.addEventListener('click', (e) => {
                e.target.value = '';
            });
            dayPlanInput.addEventListener('change', (e) => {
                if (e.target.files && e.target.files.length > 0) {
                    const files = Array.from(e.target.files);
                    e.target.value = '';
                    this.handleUploadedDayPlanFile(files);
                }
            });
        }

        const freeSlotsInput = document.getElementById('free-slots-file-input');
        if (freeSlotsInput) {
            freeSlotsInput.addEventListener('click', (e) => { e.target.value = ''; });
            freeSlotsInput.addEventListener('change', (e) => {
                if (e.target.files && e.target.files.length > 0) {
                    const files = Array.from(e.target.files);
                    e.target.value = '';
                    this.handleUploadedFreeSlotsFile(files);
                }
            });
        }

        // 3. دعم السحب والإفلات الكامل (Drag & Drop) في أي مكان بالمتصفح مع توجيه ذكي
        const dropOverlay = document.getElementById('drag-drop-overlay');
        let dragCounter = 0;

        if (dropOverlay) {
            dropOverlay.addEventListener('click', (e) => {
                if (e.target === dropOverlay || e.target.classList.contains('modal-close-btn')) {
                    dropOverlay.style.display = 'none';
                    dragCounter = 0;
                }
            });
        }

        window.addEventListener('dragenter', (e) => {
            // فقط ملفات النظام
            if (e.dataTransfer && e.dataTransfer.types && (Array.from(e.dataTransfer.types).includes('Files') || e.dataTransfer.types.includes('Files'))) {
                e.preventDefault();
                dragCounter++;
                if (dropOverlay) dropOverlay.style.display = 'flex';
            }
        });

        window.addEventListener('dragleave', (e) => {
            e.preventDefault();
            dragCounter--;
            if (dragCounter <= 0 || e.clientX <= 0 || e.clientY <= 0 || e.clientX >= window.innerWidth || e.clientY >= window.innerHeight) {
                dragCounter = 0;
                if (dropOverlay) dropOverlay.style.display = 'none';
            }
        });

        window.addEventListener('dragover', (e) => {
            if (e.dataTransfer && e.dataTransfer.types && (Array.from(e.dataTransfer.types).includes('Files') || e.dataTransfer.types.includes('Files'))) {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'copy';
            }
        });

        window.addEventListener('drop', (e) => {
            e.preventDefault();
            dragCounter = 0;
            if (dropOverlay) dropOverlay.style.display = 'none';

            if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                const droppedFiles = Array.from(e.dataTransfer.files);
                
                // فصل ملفات خطة اليوم عن ملفات جدول الإتاحة
                const dayPlanFiles = [];
                const scheduleFiles = [];
                const freeSlotsFiles = [];

                droppedFiles.forEach(f => {
                    const lower = f.name.toLowerCase();
                    const isExplicitSchedule = lower.includes('avail') || lower.includes('إتاحة') || lower.includes('جدول');
                    const isExplicitDayPlan = lower.includes('day') || lower.includes('plan') || lower.includes('خطة') || lower.includes('يوم');
                    
                    if (lower.includes('free') || lower.includes('slots')) {
                        freeSlotsFiles.push(f);
                    } else if (isExplicitDayPlan || (!isExplicitSchedule && this.activeView === 'comparison')) {
                        dayPlanFiles.push(f);
                    } else {
                        scheduleFiles.push(f);
                    }
                });

                if (freeSlotsFiles.length > 0) {
                    this.handleUploadedFreeSlotsFile(freeSlotsFiles);
                }
                if (dayPlanFiles.length > 0) {
                    this.handleUploadedDayPlanFile(dayPlanFiles);
                }
                if (scheduleFiles.length > 0) {
                    if (scheduleFiles.length > 1) {
                        const extra = scheduleFiles.slice(1);
                        const repl = { count: extra.length, names: extra.map(f => f.name).join(', ') };
                        const fill = (lang) => {
                            let txt = (typeof SDI_TRANSLATIONS !== 'undefined' && SDI_TRANSLATIONS[lang] && SDI_TRANSLATIONS[lang].extraAvailabilityIgnored) || '';
                            Object.keys(repl).forEach(k => { txt = txt.replace(new RegExp(`\\{${k}\\}`, 'g'), repl[k]); });
                            return txt;
                        };
                        const msg = this.t('extraAvailabilityIgnored', repl);
                        this.addSessionWarnings([{ messageAr: fill('ar'), messageEn: fill('en') }], 'Availability');
                        this.showToast(`⚠️ ${msg}`);
                    }
                    this.handleUploadedFile(scheduleFiles[0]);
                }
            }
        });

        // زر Escape لإلغاء أي نافذة أو طبقة منبثقة فوراً
        window.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                if (dropOverlay) { dropOverlay.style.display = 'none'; dragCounter = 0; }
                const loadingModal = document.getElementById('parsing-loading-modal');
                if (loadingModal) loadingModal.style.display = 'none';
                try { this.closeSlotModal?.(); } catch (err) {}
                try { this.closeInstructorModal?.(); } catch (err) {}
                try { this.closeResetModal?.(); } catch (err) {}
                try { this.closeNetworkShareModal?.(); } catch (err) {}
                try { this.closeUsersModal?.(); } catch (err) {}
            }
        });
    }
}

let app;
function initApp() {
    try {
        if (!window.app) {
            window.app = new SDIReportApp();
            app = window.app;
            console.log('✅ [SDI System] Application initialized successfully.');
        }
    } catch (err) {
        console.error('❌ [SDI System] Initialization error:', err);
        try {
            console.warn('[SDI System] Recovering with clean defaults...');
            localStorage.removeItem('sdi_instructors_custom');
            localStorage.removeItem('sdi_day_plan_data');
            window.app = new SDIReportApp();
            app = window.app;
        } catch (retryErr) {
            console.error('[SDI System] Critical recovery failed:', retryErr);
        }
    }
}

if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initApp);
    } else {
        initApp();
    }
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        SDIReportApp, escapeHtmlValue, normalizeStudentId, allocateHeavyCapacity, heavyCapacityNote,
        checkUploadSignature, searchStudentSessions, SDI_MAX_UPLOAD_BYTES
    };
}
