import type { ImagePrepRequest, ImagePrepResponse, SignatureCutoutRequest } from '../types/workers';
import { disposeCanvas } from '../core/canvasPool';
import { canvasToBlob } from '../core/pdfLoader';
import { isNative } from '../core/native';
import { WorkerCrashed } from './jobQueue';

export type ImagePrepResult = Extract<ImagePrepResponse, { ok: true }>;
type Request = ImagePrepRequest | SignatureCutoutRequest;
/** What to do with the pixels. `runImagePrep` adds the pixels themselves. */
type Task = Request extends infer R ? (R extends Request ? Omit<R, 'id' | 'width' | 'height' | 'rgbaBuffer'> : never) : never;

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<string, { resolve(r: ImagePrepResult): void; reject(e: Error): void }>();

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
    worker.onerror = () => failAll(new WorkerCrashed('Image processing crashed. The page may be too large for this device.'));
  }
  return worker;
}

/** Pixels move to the worker and back without copies. Aborting kills the worker mid-page. */
export function runImagePrep(img: ImageData, task: Task, signal?: AbortSignal): Promise<ImagePrepResult> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const id = String(nextId++);
    const onAbort = () => failAll(new DOMException('Cancelled', 'AbortError') as Error);
    signal?.addEventListener('abort', onAbort, { once: true });
    const done = () => signal?.removeEventListener('abort', onAbort);
    pending.set(id, {
      resolve: (r) => { done(); resolve(r); },
      reject: (e) => { done(); reject(e); },
    });
    const rgbaBuffer = img.data.buffer as ArrayBuffer;
    getWorker().postMessage({ ...task, id, width: img.width, height: img.height, rgbaBuffer } as Request, [rgbaBuffer]);
  });
}

/** Reads the pixels and frees the canvas in the same step. */
export function takePixels(canvas: HTMLCanvasElement): ImageData {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error(isNative() ? 'Redline is out of image memory. Close other apps and try again.' : 'The browser is out of canvas memory. Close other tabs and try again.');
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
  disposeCanvas(canvas);
  return data;
}

/** Encodes a worker's answer and frees the canvas used for it. */
export async function encodeResult(r: ImagePrepResult, type: 'image/png' | 'image/jpeg', quality?: number): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = r.width;
  canvas.height = r.height;
  canvas.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(r.rgbaBuffer), r.width, r.height), 0, 0);
  try {
    return await canvasToBlob(canvas, type, quality);
  } finally {
    disposeCanvas(canvas);
  }
}
