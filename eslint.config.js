'use strict';
/**
 * Lightweight ESLint flat config. Intentionally small: it catches real
 * mistakes (undefined names, redeclarations, unreachable code) without
 * drowning the legacy browser code in style errors. Lint runs in CI as
 * non-blocking until the pre-existing warning count reaches zero
 * (see README "Lint debt"); new code should not add warnings.
 */

const nodeGlobals = {
    require: 'readonly', module: 'writable', exports: 'writable',
    process: 'readonly', console: 'readonly', Buffer: 'readonly',
    __dirname: 'readonly', __filename: 'readonly',
    setTimeout: 'readonly', clearTimeout: 'readonly',
    setInterval: 'readonly', clearInterval: 'readonly',
    setImmediate: 'readonly', URL: 'readonly', fetch: 'readonly'
};

const browserGlobals = {
    window: 'readonly', document: 'readonly', navigator: 'readonly',
    localStorage: 'readonly', sessionStorage: 'readonly',
    console: 'readonly', setTimeout: 'readonly', clearTimeout: 'readonly',
    setInterval: 'readonly', clearInterval: 'readonly',
    fetch: 'readonly', WebSocket: 'readonly', FileReader: 'readonly',
    Blob: 'readonly', URL: 'readonly', CustomEvent: 'readonly',
    Event: 'readonly', alert: 'readonly', confirm: 'readonly',
    prompt: 'readonly', location: 'readonly', history: 'readonly',
    getComputedStyle: 'readonly', requestAnimationFrame: 'readonly',
    // Vendored libraries + app modules exposed as globals by <script> tags
    XLSX: 'readonly', Chart: 'readonly', pdfjsLib: 'readonly',
    SDIPdfParser: 'readonly', SDIDayPlanParser: 'readonly',
    SDIFreeSlotsParser: 'readonly', SDIThreeWayComparison: 'readonly',
    SDIComparisonEngine: 'readonly',
    SDIBalancePrediction: 'readonly',
    SDIMasterRoster: 'readonly', LM_TIME_SLOTS: 'readonly'
};

const baseRules = {
    'no-undef': 'warn',
    'no-unused-vars': ['warn', { args: 'none', caughtErrors: 'none' }],
    // builtinGlobals off: browser modules declare the same names they
    // expose as globals for sibling <script> files.
    'no-redeclare': ['error', { builtinGlobals: false }],
    'no-dupe-keys': 'error',
    'no-unreachable': 'error',
    'valid-typeof': 'error',
    'use-isnan': 'error',
    'no-constant-condition': ['warn', { checkLoops: false }],
    'no-fallthrough': 'warn'
};

module.exports = [
    {
        ignores: ['node_modules/**', 'vendor/**', 'data/**', 'backups/**',
            'test-results/**', 'playwright-report/**']
    },
    {
        files: ['server.js', 'db.js', 'scripts/**/*.js', 'tests/**/*.js',
            'eslint.config.js', 'playwright.config.js',
            'install-service.js', 'uninstall-service.js'],
        languageOptions: {
            ecmaVersion: 2022,
            sourceType: 'commonjs',
            globals: nodeGlobals
        },
        rules: baseRules
    },
    {
        // Playwright evaluate callbacks run in the browser page.
        files: ['tests/e2e/**/*.js'],
        languageOptions: {
            ecmaVersion: 2022,
            sourceType: 'commonjs',
            globals: { ...nodeGlobals, window: 'readonly', document: 'readonly' }
        },
        rules: baseRules
    },
    {
        files: ['js/**/*.js'],
        languageOptions: {
            ecmaVersion: 2022,
            sourceType: 'script',
            globals: { ...browserGlobals, module: 'readonly' }
        },
        rules: baseRules
    }
];
