// PDF.js 6.x is ESM-only (no UMD/global build). This shim restores the
// global the parsers expect: load it from index.html with
//   <script type="module" src="vendor/pdf-shim.mjs"></script>
// It sets window.pdfjsLib and points the worker at the vendored .mjs worker.
// Module scripts are deferred, so window.pdfjsLib is ready before any
// user-triggered upload; code that needs it at load time should listen for
// the 'pdfjs-ready' event on window.
import * as pdfjsLib from './pdf.min.mjs';

pdfjsLib.GlobalWorkerOptions.workerSrc =
    new URL('./pdf.worker.min.mjs', import.meta.url).href;

window.pdfjsLib = pdfjsLib;
window.dispatchEvent(new CustomEvent('pdfjs-ready'));

export default pdfjsLib;
