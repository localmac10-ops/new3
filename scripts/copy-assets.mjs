// Copies runtime binaries out of node_modules into public/ so nothing is ever fetched from a CDN.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const nm = (...p) => join(root, 'node_modules', ...p);
const pub = (...p) => join(root, 'public', ...p);

rmSync(pub('tesseract'), { recursive: true, force: true });
rmSync(pub('pdfjs'), { recursive: true, force: true });
mkdirSync(pub('tesseract'), { recursive: true });

// tesseract.js 7.0.0 accepts models as { code, data }, but then joins `data` where it needs `code`.
// Redline passes models that way so they work offline, so that one word is corrected in the copy.
const worker = readFileSync(nm('tesseract.js', 'dist', 'worker.min.js'), 'utf8').split('"string"==typeof t?t:t.data');
if (worker.length !== 2) throw new Error('tesseract.js changed: check whether the language code fix in copy-assets.mjs is still needed.');
writeFileSync(pub('tesseract', 'worker.min.js'), worker.join('"string"==typeof t?t:t.code'));
// LSTM-only cores: tesseract.js picks the best one the CPU supports.
for (const variant of ['', '-simd', '-relaxedsimd']) {
  const file = `tesseract-core${variant}-lstm.wasm.js`;
  cpSync(nm('tesseract.js-core', file), pub('tesseract', file));
}
for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
  cpSync(nm('pdfjs-dist', dir), pub('pdfjs', dir), { recursive: true });
}
