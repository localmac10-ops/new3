import type { OcrLanguage } from '../types/pdf';
import type { OcrPageResult, OcrWorkerRequest, OcrWorkerResponse } from '../types/workers';
import { getModel } from '../core/storage';
import { WorkerCrashed } from './jobQueue';

type Reply = Exclude<OcrWorkerResponse, { op: 'PAGE_RESULT' }> | OcrPageResult;

let worker: Worker | null = null;
let loaded: OcrLanguage | null = null;
let nextId = 1;
const pending = new Map<string, { resolve(r: Reply): void; reject(e: Error): void; onProgress?(percent: number): void }>();

/** Ends the worker, mid-page if need be. Whatever still waits for it fails with `reason`. */
export function stopOcr(reason: Error = new DOMException('Cancelled', 'AbortError') as Error): void {
  worker?.postMessage({ id: String(nextId++), op: 'TERMINATE' } satisfies OcrWorkerRequest);
  worker = null;
  loaded = null;
  for (const p of pending.values()) p.reject(reason);
  pending.clear();
}

function spawn(): Worker {
  const w = new Worker(new URL('./ocr.worker.ts', import.meta.url), { type: 'module' });
  w.onmessage = ({ data }: MessageEvent<Reply>) => {
    const p = pending.get(data.id);
    if (data.op === 'PROGRESS') {
      p?.onProgress?.(data.percent);
      return;
    }
    pending.delete(data.id);
    if (data.op === 'ERROR') p?.reject(new Error(data.error));
    else p?.resolve(data);
  };
  w.onerror = () => {
    if (w === worker) stopOcr(new WorkerCrashed('Text recognition crashed. The page may be too large for this device.'));
  };
  return w;
}

/** Buffers move to the worker without copies. */
function ask(w: Worker, req: OcrWorkerRequest, transfer: ArrayBuffer[], signal?: AbortSignal, onProgress?: (percent: number) => void): Promise<Reply> {
  return new Promise<Reply>((resolve, reject) => {
    signal?.throwIfAborted();
    const onAbort = () => stopOcr(signal?.reason as Error);
    signal?.addEventListener('abort', onAbort, { once: true });
    const done = () => signal?.removeEventListener('abort', onAbort);
    pending.set(req.id, {
      resolve: (r) => { done(); resolve(r); },
      reject: (e) => { done(); reject(e); },
      onProgress,
    });
    w.postMessage(req, transfer);
  });
}

/** In 'eng+hin' English must lead: with Hindi first, Tesseract drops digits ("48213" came back as "4823"). */
export async function startOcr(lang: OcrLanguage, onStatus: (text: string) => void, signal?: AbortSignal): Promise<void> {
  if (worker && loaded === lang) return;
  stopOcr();
  onStatus('Loading language model');
  const langBuffers: Record<string, ArrayBuffer> = {};
  for (const code of lang.split('+')) langBuffers[code] = (await getModel(`/tessdata/${code}.traineddata.gz`)).buffer;
  signal?.throwIfAborted();
  onStatus('Starting OCR engine');
  const w = spawn();
  worker = w;
  try {
    await ask(w, { id: String(nextId++), op: 'INIT', lang, langBuffers }, Object.values(langBuffers), signal);
  } catch (err) {
    if (w === worker) stopOcr();
    throw err;
  }
  loaded = lang;
}

/** Recognises one prepared page. Word boxes are in the pixels of that image. */
export async function recognizePage(pageNumber: number, pngBuffer: ArrayBuffer, signal: AbortSignal, onProgress: (percent: number) => void): Promise<OcrPageResult> {
  if (!worker) throw new Error('The OCR engine is not running.');
  return await ask(worker, { id: String(nextId++), op: 'RECOGNIZE_PAGE', pageNumber, pngBuffer }, [pngBuffer], signal, onProgress) as OcrPageResult;
}
