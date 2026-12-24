/**
 * Owner of the single Tesseract worker. tesseract.js already runs its engine in a dedicated Web Worker,
 * so this module only manages that worker's life: local paths, one language set at a time, hard cancel.
 * Every file it needs is served from this origin; models come out of IndexedDB.
 */
import Tesseract from 'tesseract.js';
import { getModel } from '../core/storage';
import { undoDeskew } from '../core/imageOps';
import type { OcrLanguage } from '../types/pdf';
import type { OcrPageResult, OcrWord } from '../types/workers';

let worker: Tesseract.Worker | null = null;
let loaded: OcrLanguage | null = null;

/** In 'eng+hin' English must lead: with Hindi first, Tesseract drops digits ("48213" came back as "4823"). */
export async function startOcr(language: OcrLanguage, onStatus: (text: string) => void): Promise<void> {
  if (worker && loaded === language) return;
  await stopOcr();
  onStatus('Loading language model');
  const data: { code: string; data: Uint8Array }[] = [];
  for (const code of language.split('+')) data.push({ code, data: await getModel(`/tessdata/${code}.traineddata.gz`) });
  onStatus('Starting OCR engine');
  worker = await Tesseract.createWorker(data, Tesseract.OEM.LSTM_ONLY, {
    workerPath: '/tesseract/worker.min.js',
    corePath: '/tesseract',
    workerBlobURL: false,
    cacheMethod: 'none', // the model bytes above are already the cache
  });
  loaded = language;
}

export async function stopOcr(): Promise<void> {
  const w = worker;
  worker = null;
  loaded = null;
  await w?.terminate();
}

/** Recognises one prepared grayscale page. */
export async function recognize(
  gray: ArrayBuffer, width: number, height: number, angle: number, signal: AbortSignal,
): Promise<OcrPageResult> {
  if (!worker) throw new Error('The OCR engine is not running.');
  // PGM: a header plus raw gray bytes. Leptonica reads it directly, so no PNG encoding is needed.
  const pgm = new Blob([`P5\n${width} ${height}\n255\n`, gray]);
  let onAbort = () => {};
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => {
      void stopOcr();
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    const { data } = await Promise.race([worker.recognize(pgm, {}, { text: true, blocks: true }), aborted]);
    const lines: OcrWord[][] = [];
    for (const block of data.blocks ?? []) {
      for (const par of block.paragraphs) {
        for (const line of par.lines) {
          const words = line.words
            .filter((w) => w.text.trim() && w.confidence > 25)
            .map((w): OcrWord => {
              const bottom = Math.min(w.bbox.y1, (line.baseline.y0 + line.baseline.y1) / 2);
              const a = undoDeskew(w.bbox.x0, bottom, width, height, angle);
              const b = undoDeskew(w.bbox.x1, bottom, width, height, angle);
              return {
                text: w.text, x0: a.x, y0: a.y, x1: b.x, y1: b.y,
                height: line.bbox.y1 - line.bbox.y0, confidence: w.confidence,
              };
            });
          if (words.length) lines.push(words);
        }
      }
    }
    return { lines, text: data.text, confidence: data.confidence };
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}
