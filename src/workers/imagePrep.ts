import type { ImagePrepOp, ImagePrepResponse } from '../types/workers';
import { disposeCanvas } from '../core/canvasPool';

export type ImagePrepResult = Extract<ImagePrepResponse, { ok: true }>;

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, { resolve(r: ImagePrepResult): void; reject(e: Error): void }>();

function failAll(err: Error): void {
  worker?.terminate();
  worker = null;
  for (const p of pending.values()) p.reject(err);
  pending.clear();
}

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('./imagePrep.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<ImagePrepResponse>) => {
      const p = pending.get(e.data.id);
      pending.delete(e.data.id);
      if (e.data.ok) p?.resolve(e.data);
      else p?.reject(new Error(e.data.error));
    };
    worker.onerror = () => failAll(new Error('Image processing crashed. The page may be too large for this device.'));
  }
  return worker;
}

/** Pixels move to the worker and back without copies. Aborting kills the worker mid-page. */
export function runImagePrep(img: ImageData, op: ImagePrepOp, signal?: AbortSignal): Promise<ImagePrepResult> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const id = nextId++;
    const onAbort = () => failAll(new DOMException('Cancelled', 'AbortError') as Error);
    signal?.addEventListener('abort', onAbort, { once: true });
    const done = () => signal?.removeEventListener('abort', onAbort);
    pending.set(id, {
      resolve: (r) => { done(); resolve(r); },
      reject: (e) => { done(); reject(e); },
    });
    const buffer = img.data.buffer as ArrayBuffer;
    getWorker().postMessage({ ...op, id, width: img.width, height: img.height, buffer }, [buffer]);
  });
}

/** Reads the pixels and frees the canvas in the same step. */
export function takePixels(canvas: HTMLCanvasElement): ImageData {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('The browser is out of canvas memory. Close other tabs and try again.');
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
  disposeCanvas(canvas);
  return data;
}
