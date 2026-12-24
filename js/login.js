'use strict';
/* صفحة تسجيل الدخول: عربي/إنجليزي، جلسة كوكي HttpOnly من الخادم. */
(function () {
    const TEXT = {
        ar: {
            title: 'تسجيل الدخول',
            sub: 'نظام تحليل وتقارير الحصص الرسمية — معهد الشارقة للسياقة',
            user: 'اسم المستخدم', pass: 'كلمة المرور', submit: 'دخول',
            lang: '🌐 English',
            invalid: 'اسم المستخدم أو كلمة المرور غير صحيحة.',
            blocked: 'محاولات فاشلة كثيرة؛ انتظر قليلًا ثم حاول مجددًا.',
            unavailable: 'خدمة الدخول غير متاحة مؤقتًا؛ حاول بعد قليل.',
            docTitle: 'تسجيل الدخول - نظام تقارير الحصص الرسمية (SDI)'
        },
        en: {
            title: 'Sign in',
            sub: 'Official Schedule Reports System — Sharjah Driving Institute',
            user: 'Username', pass: 'Password', submit: 'Sign in',
            lang: '🌐 عربي',
            invalid: 'Invalid username or password.',
            blocked: 'Too many failed attempts; wait a little and try again.',
            unavailable: 'Sign-in is temporarily unavailable; try again shortly.',
            docTitle: 'Sign in - Official Schedule Reports System (SDI)'
        }
    };
    let lang = localStorage.getItem('sdi_lang') || 'ar';
    const $ = id => document.getElementById(id);

    function applyLang() {
        const t = TEXT[lang];
        document.documentElement.lang = lang;
        document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
        document.title = t.docTitle;
        $('login-title').textContent = t.title;
        $('login-sub').textContent = t.sub;
        $('login-user-label').textContent = t.user;
        $('login-pass-label').textContent = t.pass;
        $('login-submit').textContent = t.submit;
        $('login-lang').textContent = t.lang;
    }
    applyLang();

    $('login-lang').addEventListener('click', () => {
        lang = lang === 'ar' ? 'en' : 'ar';
        localStorage.setItem('sdi_lang', lang);
        applyLang();
    });

    // إن كانت الجلسة صالحة أصلًا، ادخل مباشرة
    fetch('/api/auth/me').then(res => {
        if (res.ok) window.location.replace('/');
    }).catch(() => { /* ابقَ في صفحة الدخول */ });

    $('login-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const errorEl = $('login-error');
        errorEl.style.display = 'none';
        $('login-submit').disabled = true;
        try {
            const res = await fetch('/api/auth/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    username: $('login-username').value.trim(),
                    password: $('login-password').value
                })
            });
            if (res.ok) {
                window.location.replace('/');
                return;
            }
            errorEl.textContent = res.status === 429 ? TEXT[lang].blocked
                : res.status === 503 ? TEXT[lang].unavailable
                : TEXT[lang].invalid;
            errorEl.style.display = 'block';
        } catch (err) {
            errorEl.textContent = TEXT[lang].unavailable;
            errorEl.style.display = 'block';
        } finally {
            $('login-submit').disabled = false;
        }
    });
})();
