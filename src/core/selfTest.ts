/** Checks that Redline works without a connection, by doing the work instead of guessing. */
import type { OcrLang } from '../types/workers';
import { deleteBlob, getBytes, getModel, listModels, putBlob } from './storage';

export interface SelfCheck {
  label: string;
  ok: boolean;
  detail: string;
}

export const OCR_MODELS = ['/tessdata/eng.traineddata.gz', '/tessdata/hin.traineddata.gz'];
const FONTS = ['/fonts/NotoSans-Regular.ttf', '/fonts/NotoSansDevanagari-Regular.ttf'];
const OCR_ENGINE = ['worker.min.js', 'tesseract-core-relaxedsimd-lstm.wasm.js', 'tesseract-core-simd-lstm.wasm.js', 'tesseract-core-lstm.wasm.js'].map((f) => `/tesseract/${f}`);

const cached = async (url: string) => Boolean(await caches.match(url, { ignoreVary: true }));

async function missing(urls: string[]): Promise<string[]> {
  const out = [];
  for (const u of urls) if (!(await cached(u))) out.push(u);
  return out;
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

export async function ocrPackReady(): Promise<boolean> {
  const have = new Set(await listModels());
  if (!OCR_MODELS.every((m) => have.has(m))) return false;
  // tesseract.js loads one core, picked for this CPU.
  const gone = await missing(OCR_ENGINE);
  return !gone.includes(OCR_ENGINE[0]) && gone.length < OCR_ENGINE.length - 1;
}

/** Starts the engine once, which pulls exactly the files this CPU needs through the service worker. */
export async function downloadOcrPack(step: (text: string) => void): Promise<void> {
  const { startOcr, stopOcr } = await import('../workers/ocr.worker');
  await startOcr(['hin', 'eng'], step);
  await stopOcr();
  for (const f of FONTS) await getModel(f);
}

export async function runSelfTest(): Promise<SelfCheck[]> {
  return [
    await check('App files stored', async () => {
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
    await check('OCR pack stored', async () => {
      if (!(await ocrPackReady())) throw new Error('Not downloaded. Get it below to use OCR offline.');
      return 'Hindi and English are on this device.';
    }),
  ];
}
