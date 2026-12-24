# Vendored browser libraries

These files are served as-is by `server.js`; they are **not** npm
dependencies (the app never `require`s them), so they are not declared in
`package.json`. Update them by downloading the official release, replacing
the file, and updating the table below (version + SHA-256).

| File | Library | Version | Official source | SHA-256 |
|---|---|---|---|---|
| `pdf.min.mjs` | PDF.js (legacy build) | 6.5.438 | npm `pdfjs-dist@6.5.438`, `legacy/build/pdf.min.mjs` | `522ad2c83bc8a0010e7f0cc60d0892b77c8d2bf2c9702dc12288311d94270f42` |
| `pdf.worker.min.mjs` | PDF.js worker (legacy build) | 6.5.438 | npm `pdfjs-dist@6.5.438`, `legacy/build/pdf.worker.min.mjs` | `b4c8353ded0d88d2e2009574a29eb4e0c3ff7e942ecdf51ef5f71566a9667f31` |
| `pdf-shim.mjs` | local shim (see below) | — | this repo | — |
| `pdfjs-LICENSE.txt` | PDF.js license (Apache-2.0) | 6.5.438 | npm package `LICENSE` | — |
| `xlsx.full.min.js` | SheetJS Community | 0.20.3 | https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js | `cc015130aa8521e7f088f88898eba949ccdcbfb38df0bd129b44b7273c3a6f41` |
| `chart.umd.js` | Chart.js | 4.5.1 | (pre-existing; not loaded by `index.html` — candidate for removal) | `ecc3cd1eeb8c34d2178e3f59fd63ec5a3d84358c11730af0b9958dc886d7652a` |

History: PDF.js was 3.11.174 (`pdf.min.js` UMD) and SheetJS was 0.18.5
(the last version published to npm; newer Community releases are only on
the official SheetJS CDN). Both were upgraded 2026-12-24 and re-verified
against the original AV/DP1/DP2/FREE reports (11/172, 11/91, 11/404
occupied, 19/12 comparison 63/13/4/0/0).

## Loading PDF.js (ESM shim)

PDF.js 6.x ships ESM only — there is no global/UMD build. `index.html`
must load the shim as a module instead of the old classic script:

```html
<script type="module" src="vendor/pdf-shim.mjs"></script>
<script src="vendor/xlsx.full.min.js"></script>
```

`pdf-shim.mjs` imports `pdf.min.mjs`, sets
`GlobalWorkerOptions.workerSrc` to `vendor/pdf.worker.min.mjs`
(resolved relative to the shim), exposes `window.pdfjsLib`, and fires a
`pdfjs-ready` event on `window`. Module scripts are deferred, so
`window.pdfjsLib` is set before any user-triggered upload; anything that
needs it during initial page load must wait for `pdfjs-ready`.

The parsers (`js/pdfParser.js`, `js/dayPlanParser.js`,
`js/freeSlotsParser.js`) must set the worker to the `.mjs` file:

```js
lib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.mjs';
```

(the old `vendor/pdf.worker.min.js` no longer exists).

SheetJS still exposes the global `XLSX` exactly as before; no code
changes are needed for it.
