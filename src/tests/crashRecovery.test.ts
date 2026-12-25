import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OcrWorkerRequest } from '../types/workers';
import { ocrDocument } from '../core/ocrEngine';
import { stopOcr } from '../workers/ocr';
import { job, refs, textOf, textPdf } from './helpers';

const PIXELS = 4_000_000;
const rendered: { page: number; maxPixels: number }[] = [];
vi.mock('../core/deviceTier', async (original) => ({
  ...(await original<typeof import('../core/deviceTier')>()),
  getProfile: () => ({ maxCanvasPixels: PIXELS, recommendedBatchSize: 2 }),
}));
vi.mock('../core/storage', async (original) => ({ ...(await original<typeof import('../core/storage')>()), getModel: async () => new Uint8Array(1) }));
vi.mock('../core/pdfLoader', async (original) => ({
  ...(await original<typeof import('../core/pdfLoader')>()),
  getPdfPage: async (p: { sourcePageIndex: number }) => p.sourcePageIndex,
  renderPage: async (page: number, { maxPixels }: { maxPixels: number }) => {
    rendered.push({ page, maxPixels });
    return { canvas: null, scale: 1 };
  },
}));
vi.mock('../workers/imagePrep', () => ({
  takePixels: () => null,
  runImagePrep: async () => ({ width: 600, height: 800, skewAngleDeg: 0 }),
  encodeResult: async () => new Blob(['png']),
}));

/** Stands in for the OCR worker. Pages listed in `crashes` kill it that many times before they are read. With -1 it never answers. */
const crashes = new Map<number, number>();
let spawned = 0;
class FakeWorker {
  onmessage: (e: { data: unknown }) => void = () => undefined;
  onerror: () => void = () => undefined;
  constructor() {
    spawned++;
  }
  postMessage(req: OcrWorkerRequest) {
    if (req.op === 'TERMINATE') return;
    setTimeout(() => {
      if (req.op === 'INIT') return this.onmessage({ data: { id: req.id, op: 'READY' } });
      const left = crashes.get(req.pageNumber) ?? 0;
      if (left < 0) return;
      if (left > 0) {
        crashes.set(req.pageNumber, left - 1);
        return this.onerror();
      }
      const word = { text: `word${req.pageNumber}`, bbox: { x0: 50, y0: 50, x1: 150, y1: 70 }, confidence: 90, line: 0, baselineY: 70, lineHeight: 20 };
      this.onmessage({ data: { id: req.id, op: 'PAGE_RESULT', pageNumber: req.pageNumber, fullText: word.text, confidence: 90, words: [word] } });
    });
  }
}

const read = async (count: number, signal = job.signal) => {
  const bytes = await (await textPdf(Array.from({ length: count }, () => ' '))).save();
  const targets = Array.from({ length: count }, (_, i) => i);
  return ocrDocument(bytes, refs('a', count), targets, { language: 'eng', dpi: 190, skipTextPages: false }, { ...job, signal });
};

describe('reading long documents on weak devices', () => {
  beforeEach(() => {
    vi.stubGlobal('Worker', FakeWorker);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    rendered.length = 0;
    crashes.clear();
    spawned = 0;
  });
  afterEach(() => {
    stopOcr();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('starts a fresh engine for every batch', async () => {
    const out = await read(5);
    expect(out).toMatchObject({ pagesDone: 5, pagesFailed: [] });
    expect(spawned).toBe(3); // two pages, two pages, one page
  });

  it('reads a page again with half the pixels after a crash, then uses smaller batches', async () => {
    crashes.set(2, 1);
    const out = await read(4);
    expect(out).toMatchObject({ pagesDone: 4, pagesFailed: [] });
    expect(await textOf(out.bytes)).toEqual(['word1', 'word2', 'word3', 'word4']);
    expect(rendered).toEqual([[0, PIXELS], [1, PIXELS], [1, PIXELS / 2], [2, PIXELS], [3, PIXELS]].map(([page, maxPixels]) => ({ page, maxPixels })));
    expect(spawned).toBe(4); // pages 1 and 2, page 2 again, page 3, page 4
  });

  it('names a page that keeps failing and keeps the others', async () => {
    crashes.set(2, 9);
    const out = await read(3);
    expect(out).toMatchObject({ pagesDone: 2, pagesFailed: [2] });
    expect(await textOf(out.bytes)).toEqual(['word1', '', 'word3']);
  });

  it('reports the crash when nothing could be read', async () => {
    crashes.set(1, 9);
    await expect(read(1)).rejects.toThrow(/crashed/);
  });

  it('does not try again after a cancel', async () => {
    const own = new AbortController();
    crashes.set(1, -1);
    const running = read(3, own.signal);
    await vi.waitFor(() => expect(rendered.length).toBe(1));
    own.abort(new DOMException('Cancelled', 'AbortError'));
    await expect(running).rejects.toThrow('Cancelled');
    expect(rendered.length).toBe(1);
  });
});
