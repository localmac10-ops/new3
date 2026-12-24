import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OcrPageResult, OcrWorkerRequest, OcrWorkerResponse } from '../types/workers';
import { placeWords } from '../core/ocrEngine';

/** Stands in for Tesseract, so only the message handling is under test. The browser tests run the real one. */
const engine = { recognize: vi.fn(), terminate: vi.fn(async () => undefined) };
const createWorker = vi.fn();
vi.mock('tesseract.js', () => ({ default: { createWorker, OEM: { LSTM_ONLY: 1 } } }));

const scope = { postMessage: vi.fn<(r: OcrWorkerResponse) => void>(), close: vi.fn(), onmessage: async (_: { data: OcrWorkerRequest }) => {} };
const send = async (data: OcrWorkerRequest) => {
  scope.postMessage.mockClear();
  await scope.onmessage({ data });
  return scope.postMessage.mock.calls.map(([r]) => r);
};
const init: OcrWorkerRequest = { id: '1', op: 'INIT', lang: 'eng+hin', langBuffers: { hin: new ArrayBuffer(2), eng: new ArrayBuffer(1) } };
const read: OcrWorkerRequest = { id: '2', op: 'RECOGNIZE_PAGE', pageNumber: 5, pngBuffer: new ArrayBuffer(3) };
const word = (text: string, x0: number, confidence = 90) => ({ text, confidence, bbox: { x0, y0: 10, x1: x0 + 20, y1: 34 } });

describe('OCR worker messages', () => {
  beforeEach(async () => {
    vi.resetAllMocks();
    createWorker.mockResolvedValue(engine);
    vi.stubGlobal('self', scope);
    vi.resetModules();
    await import('../workers/ocr.worker');
  });

  it('starts with the models it was sent, English first', async () => {
    expect(await send(init)).toEqual([{ id: '1', op: 'READY' }]);
    expect(createWorker.mock.calls[0][0]).toEqual([{ code: 'eng', data: new Uint8Array(1) }, { code: 'hin', data: new Uint8Array(2) }]);
  });

  it('reports progress, then the words with their lines', async () => {
    await send(init);
    engine.recognize.mockImplementation(async () => {
      const { logger } = createWorker.mock.calls[0][2];
      logger({ status: 'loading language traineddata', progress: 1 });
      logger({ status: 'recognizing text', progress: 0.42 });
      const line = (words: object[]) => ({ words, baseline: { x0: 0, y0: 30, x1: 90, y1: 32 }, bbox: { x0: 0, y0: 8, x1: 90, y1: 36 } });
      return { data: { text: 'Amount due\nRs', confidence: 88, blocks: [{ paragraphs: [{ lines: [line([word('Amount', 0), word('~', 25, 3), word('due', 50)]), line([word('Rs', 0)])] }] }] } };
    });
    const [progress, result, ...rest] = await send(read);
    expect(rest).toEqual([]);
    expect(progress).toEqual({ id: '2', op: 'PROGRESS', pageNumber: 5, percent: 42, status: 'recognizing text' });
    expect(result).toMatchObject({ id: '2', op: 'PAGE_RESULT', pageNumber: 5, fullText: 'Amount due\nRs', confidence: 88 });
    const { words } = result as OcrPageResult;
    expect(words.map((w) => [w.text, w.line, w.baselineY, w.lineHeight])).toEqual([['Amount', 0, 31, 28], ['due', 0, 31, 28], ['Rs', 1, 31, 28]]);

    // Without skew the baseline stays where it was read. With skew it turns about the middle of the page.
    const flat = placeWords(words, 200, 100, 0);
    expect(flat.map((l) => l.map((w) => w.text))).toEqual([['Amount', 'due'], ['Rs']]);
    expect(flat[0][1]).toEqual({ text: 'due', x0: 50, y0: 31, x1: 70, y1: 31, height: 28 });
    const [turned] = placeWords(words, 200, 100, 2)[0];
    expect(turned.y1 - turned.y0).toBeCloseTo(20 * Math.sin((2 * Math.PI) / 180));
  });

  it('answers errors with their id, also the plain strings Tesseract rejects with', async () => {
    expect(await send(read)).toEqual([{ id: '2', op: 'ERROR', error: 'The OCR engine is not running.' }]);
    createWorker.mockRejectedValue('no such core');
    expect(await send(init)).toEqual([{ id: '1', op: 'ERROR', error: 'no such core' }]);
  });

  it('stops the engine and itself', async () => {
    await send(init);
    expect(await send({ id: '3', op: 'TERMINATE' })).toEqual([]);
    expect(engine.terminate).toHaveBeenCalled();
    expect(scope.close).toHaveBeenCalled();
  });
});
