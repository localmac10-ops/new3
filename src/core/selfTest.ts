/** Checks that Redline works without a connection, by doing the work instead of guessing. */
import type { OcrLang } from '../types/workers';
import { startOcr, stopOcr } from '../workers/ocr';
import { deleteBlob, getBytes, getModel, listModels, putBlob } from './storage';
import { isNative } from './native';

export interface SelfCheck {
  label: string;
  ok: boolean;
  detail: string;
  /** Not needed for Redline to work offline: when it is not `ok`, that is a note, not a failure. */
  optional?: boolean;
}

export const OCR_MODELS = ['/tessdata/eng.traineddata.gz', '/tessdata/hin.traineddata.gz'];
const FONTS = ['/fonts/NotoSans-Regular.ttf', '/fonts/NotoSansDevanagari-Regular.ttf'];
const OCR_ENGINE = ['worker.min.js', 'tesseract-core-relaxedsimd-lstm.wasm.js', 'tesseract-core-simd-lstm.wasm.js', 'tesseract-core-lstm.wasm.js'].map((f) => `/tesseract/${f}`);

// No cache storage (an insecure address, a private window that blocks it) counts as nothing stored.
const cached = async (url: string) => typeof caches !== 'undefined' && Boolean(await caches.match(url, { ignoreVary: true }).catch(() => undefined));

async function missing(urls: string[]): Promise<string[]> {
  const out = [];
  for (const u of urls) if (!(await cached(u))) out.push(u);
  return out;
}

/** Android app: fetches a file of the app package to the end. True when it really arrived. */
async function answers(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok || !res.body) return false;
    // A server that sends the start page for a missing file must not pass.
    if (!url.endsWith('.html') && res.headers.get('content-type')?.includes('text/html')) return false;
    const reader = res.body.getReader();
    let bytes = 0;
    for (let part = await reader.read(); !part.done; part = await reader.read()) bytes += part.value.length;
    return bytes > 0;
  } catch {
    return false;
  }
}

/** The files that did not answer. Six at a time: they are local, so this takes a moment, not a download. */
async function unanswered(urls: string[]): Promise<string[]> {
  const gone: string[] = [];
  let next = 0;
  const lane = async () => {
    while (next < urls.length) {
      const url = urls[next++];
      if (!(await answers(url))) gone.push(url);
    }
  };
  await Promise.all(Array.from({ length: 6 }, lane));
  return gone;
}

async function check(label: string, run: () => Promise<string>): Promise<SelfCheck> {
  try {
    return { label, ok: true, detail: await run() };
  } catch (err) {
    return { label, ok: false, detail: (err as Error).message };
  }
}

/** Languages whose model is already on this device. */
export async function storedLanguages(): Promise<OcrLang[]> {
  const have = new Set(await listModels());
  return (['eng', 'hin'] as const).filter((l) => have.has(`/tessdata/${l}.traineddata.gz`));
}

/** In a browser: models in IndexedDB, engine in the service worker cache. In the Android app all of it ships in the package. */
export async function ocrPackReady(): Promise<boolean> {
  if (isNative()) return (await unanswered([...OCR_MODELS, ...OCR_ENGINE])).length === 0;
  const have = new Set(await listModels());
  if (!OCR_MODELS.every((m) => have.has(m))) return false;
  // tesseract.js loads one core, picked for this CPU.
  const gone = await missing(OCR_ENGINE);
  return !gone.includes(OCR_ENGINE[0]) && gone.length < OCR_ENGINE.length - 1;
}

/** Starts the engine once, which pulls exactly the files this CPU needs through the service worker. */
export async function downloadOcrPack(step: (text: string) => void): Promise<void> {
  await startOcr('eng+hin', step);
  stopOcr();
  for (const f of FONTS) await getModel(f);
}

/** Android app: there is no cache to ask. Every build file and font is read from the app package instead. */
async function appFilesInPackage(): Promise<string> {
  const res = await fetch('/asset-manifest.json', { cache: 'no-store' }).catch(() => null);
  if (!res?.ok) throw new Error('The file list is missing from the app. Install Redline again.');
  const list = ['/index.html', ...((await res.json()) as { assets: string[] }).assets];
  const gone = await unanswered(list);
  if (gone.length) throw new Error(`${gone.length} of ${list.length} files are missing from the app. Install Redline again.`);
  return `Read all ${list.length} files from the app.`;
}

/** Android app: nothing to download, so the proof is an engine that starts with both languages. */
async function ocrStarts(): Promise<string> {
  if (!(await ocrPackReady())) throw new Error('OCR files are missing from the app. Install Redline again.');
  await startOcr('eng+hin', () => undefined);
  stopOcr();
  return 'Started the engine with Hindi and English.';
}

export async function runSelfTest(): Promise<SelfCheck[]> {
  const native = isNative();
  return [
    native ? await check('App files in place', appFilesInPackage) : await check('App files stored', async () => {
      if (!navigator.serviceWorker?.controller) throw new Error('The offline helper is not active yet. Reload once while online.');
      const res = await caches.match('/asset-manifest.json') ?? await fetch('/asset-manifest.json').catch(() => null);
      if (!res?.ok) throw new Error('The file list is missing. Reload once while online.');
      const list = ((await res.json()) as { assets: string[] }).assets;
      const gone = await missing(['/index.html', ...list]);
      if (gone.length) throw new Error(`${gone.length} of ${list.length + 1} files are not stored yet.`);
      return `All ${list.length + 1} files are on this device.`;
    }),
    await check('Documents can be saved', async () => {
      const key = `self-test-${Date.now()}`;
      const data = crypto.getRandomValues(new Uint8Array(4096));
      await putBlob(key, data);
      try {
        const back = await getBytes(key);
        if (back.length !== data.length || back.some((b, i) => b !== data[i])) throw new Error('Storage returned different data.');
      } finally {
        await deleteBlob(key);
      }
      return 'Wrote 4 KB, read it back and compared it.';
    }),
    await check('PDF engine works', async () => {
      const { PDFDocument, StandardFonts } = await import('pdf-lib');
      const { openWithPdfjs, closePdfjs, linesOfPdfPage } = await import('./pdfLoader');
      const made = await PDFDocument.create();
      made.addPage([200, 100]).drawText('self test', { x: 20, y: 40, size: 18, font: await made.embedFont(StandardFonts.Helvetica) });
      const doc = await openWithPdfjs(await made.save());
      try {
        const text = (await linesOfPdfPage(await doc.getPage(1))).map((l) => l.text).join(' ');
        if (!text.includes('self test')) throw new Error('A test page could not be read back.');
      } finally {
        await closePdfjs(doc);
      }
      return 'Created a page and read its text back.';
    }),
    // In a browser the OCR pack is an extra download. Without it everything but OCR still works offline.
    native ? await check('OCR works', ocrStarts) : {
      optional: true, label: 'OCR pack (optional)',
      ...(await ocrPackReady().catch(() => false)
        ? { ok: true, detail: 'Hindi and English are on this device. OCR works offline too.' }
        : { ok: false, detail: 'Not downloaded. Everything else works offline. OCR needs a connection until you get the pack below.' }),
    },
  ];
}
