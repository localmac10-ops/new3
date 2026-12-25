import { readdirSync, readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/** Browser-enforced privacy: with this policy the page cannot talk to any other origin. */
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:",
  "media-src 'self' blob:",
  "font-src 'self' blob: data:",
  "connect-src 'self' blob: data:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

/** Emits the CSP tag and the asset list the service worker warms for Airplane Mode. */
function offlineShell(): Plugin {
  return {
    name: 'redline-offline-shell',
    apply: 'build',
    transformIndexHtml: () => [
      { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP }, injectTo: 'head-prepend' },
    ],
    generateBundle(_options, bundle) {
      const built = Object.keys(bundle).filter((f) => f.startsWith('assets/') && !f.endsWith('.map')).map((f) => `/${f}`);
      // pdf.js decoders, fonts and character maps: a PDF opened in Airplane Mode may need any of them.
      const decoders = readdirSync('public/pdfjs', { recursive: true, withFileTypes: true })
        .filter((f) => f.isFile() && !/LICENSE/.test(f.name))
        .map((f) => `/${f.parentPath.replaceAll('\\', '/').replace('public/', '')}/${f.name}`);
      // Unicode fonts too: the first Hindi or rupee edit may happen in Airplane Mode.
      const fonts = readdirSync('public/fonts').filter((f) => f.endsWith('.ttf')).map((f) => `/fonts/${f}`);
      const version = (pkg: string) => JSON.parse(readFileSync(`node_modules/${pkg}/package.json`, 'utf8')).version as string;
      // These files keep their names between releases, so the service worker needs to know when they changed.
      const runtime = `pdfjs ${version('pdfjs-dist')}, tesseract ${version('tesseract.js')}/${version('tesseract.js-core')}`;
      this.emitFile({ type: 'asset', fileName: 'asset-manifest.json', source: JSON.stringify({ runtime, assets: [...built, ...decoders, ...fonts] }) });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), offlineShell()],
  worker: {
    format: 'es',
    rolldownOptions: { output: { codeSplitting: { groups: [{ name: 'ocr-engine', test: /node_modules[\\/]tesseract\.js/ }] } } },
  },
  build: {
    target: ['es2020', 'chrome87', 'safari15'],
    chunkSizeWarningLimit: 1400,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'pdf-render', test: /node_modules[\\/]pdfjs-dist/ },
            // Before fontkit, so that pako, which both use, does not drag fontkit in with every edit.
            { name: 'pdf-edit', test: /node_modules[\\/](pdf-lib|@pdf-lib[\\/](standard-fonts|upng)|pako|tslib)/ },
            { name: 'fontkit-chunk', test: /node_modules[\\/](@pdf-lib[\\/]fontkit|regenerator-runtime)/ },
            { name: 'zip-chunk', test: /node_modules[\\/]jszip/ },
            { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ },
          ],
        },
      },
    },
  },
});
