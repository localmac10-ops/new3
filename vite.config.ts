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
      const version = (pkg: string) => JSON.parse(readFileSync(`node_modules/${pkg}/package.json`, 'utf8')).version as string;
      // These files keep their names between releases, so the service worker needs to know when they changed.
      const runtime = `pdfjs ${version('pdfjs-dist')}, tesseract ${version('tesseract.js')}/${version('tesseract.js-core')}`;
      this.emitFile({ type: 'asset', fileName: 'asset-manifest.json', source: JSON.stringify({ runtime, assets: [...built, ...decoders] }) });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), offlineShell()],
  worker: { format: 'es' },
  build: {
    target: ['es2020', 'chrome87', 'safari15'],
    chunkSizeWarningLimit: 1400,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'pdfjs', test: /node_modules[\\/]pdfjs-dist/ },
            { name: 'pdf-lib', test: /node_modules[\\/](pdf-lib|@pdf-lib|pako|tslib)/ },
            { name: 'tesseract', test: /node_modules[\\/]tesseract\.js/ },
            { name: 'jszip', test: /node_modules[\\/]jszip/ },
            { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ },
          ],
        },
      },
    },
  },
});
