/// <reference lib="webworker" />
/**
 * Recognises one page at a time with Tesseract. The engine runs in a worker of its own below this one,
 * so TERMINATE is heard, and stops it, even in the middle of a page.
 * Every engine file is served from this origin; the models arrive with INIT.
 */
import Tesseract from 'tesseract.js';
import type { OcrPageResult, OcrWorkerRequest, OcrWorkerResponse } from '../types/workers';

const scope = self as unknown as DedicatedWorkerGlobalScope;
const reply = (r: OcrWorkerResponse) => scope.postMessage(r);

let engine: Tesseract.Worker | null = null;
let onProgress: (m: Tesseract.LoggerMessage) => void = () => undefined;

async function init({ lang, langBuffers }: Extract<OcrWorkerRequest, { op: 'INIT' }>): Promise<void> {
  const models = lang.split('+').map((code) => ({ code, data: new Uint8Array(langBuffers[code]) }));
  engine = await Tesseract.createWorker(models, Tesseract.OEM.LSTM_ONLY, {
    workerPath: '/tesseract/worker.min.js',
    corePath: '/tesseract',
    workerBlobURL: false,
    cacheMethod: 'none', // the app already keeps the models
    logger: (m) => onProgress(m),
    errorHandler: () => undefined, // the failed call rejects as well, and that is reported
  });
}

async function recognizePage({ id, pageNumber, pngBuffer }: Extract<OcrWorkerRequest, { op: 'RECOGNIZE_PAGE' }>): Promise<OcrPageResult> {
  if (!engine) throw new Error('The OCR engine is not running.');
  onProgress = (m) => {
    if (m.status === 'recognizing text') reply({ id, op: 'PROGRESS', pageNumber, percent: Math.round(m.progress * 100), status: m.status });
  };
  const { data } = await engine.recognize(new Blob([pngBuffer], { type: 'image/png' }), {}, { text: true, blocks: true });
  const lines = (data.blocks ?? []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines));
  const words = lines.flatMap((l, line) => l.words
    .filter((w) => w.text.trim() && w.confidence > 25)
    .map(({ text, bbox, confidence }) => ({
      text, bbox, confidence, line, baselineY: (l.baseline.y0 + l.baseline.y1) / 2, lineHeight: l.bbox.y1 - l.bbox.y0,
    })));
  return { id, op: 'PAGE_RESULT', pageNumber, fullText: data.text, confidence: data.confidence, words };
}

scope.onmessage = async ({ data: req }: MessageEvent<OcrWorkerRequest>) => {
  if (req.op === 'TERMINATE') {
    void engine?.terminate();
    scope.close(); // also ends an engine that is still starting
    return;
  }
  try {
    if (req.op === 'INIT') {
      await init(req);
      reply({ id: req.id, op: 'READY' });
    } else {
      reply(await recognizePage(req));
    }
  } catch (err) {
    // Tesseract rejects with plain strings.
    reply({ id: req.id, op: 'ERROR', error: err instanceof Error ? err.message : String(err) });
  }
};
