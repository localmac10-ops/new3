import { PDFDocument } from 'pdf-lib';
import type { ScanFilter } from '../types/workers';
import { clampCanvasSize, getProfile } from '../core/deviceTier';
import { disposeCanvas } from '../core/canvasPool';
import { canvasToBlob } from '../core/pdfLoader';
import { savePdf } from '../core/pdfOps';
import { runImagePrep, takePixels } from '../workers/imagePrep';
import type { JobContext } from '../workers/jobQueue';

export type PaperSize = 'a4' | 'letter' | 'fit';
export const PAPER: Record<'a4' | 'letter', [number, number]> = { a4: [595.28, 841.89], letter: [612, 792] };
const MARGIN = 18;

export interface ScanPage {
  id: string;
  /** Untouched capture (JPEG), so the filter can be changed later. */
  original: Blob;
  filter: ScanFilter | 'none';
  /** Filtered result shown and exported. */
  result: Blob;
  url: string;
}

export async function openCamera(): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('Live camera is not available in this browser.');
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 2560 }, height: { ideal: 1920 } },
    });
  } catch (err) {
    const denied = (err as Error).name === 'NotAllowedError';
    throw new Error(denied ? 'Camera permission was refused. Use "Take photo" instead.' : 'No camera could be opened. Use "Take photo" instead.');
  }
}

export function closeCamera(stream: MediaStream | null): void {
  stream?.getTracks().forEach((t) => t.stop());
}

/** Draws a video frame or photo to a canvas inside the device's pixel budget. */
function drawBounded(source: CanvasImageSource, w: number, h: number): HTMLCanvasElement {
  const size = clampCanvasSize(w, h, Math.min(getProfile().maxCanvasPixels, 6_000_000));
  const canvas = document.createElement('canvas');
  canvas.width = size.w;
  canvas.height = size.h;
  canvas.getContext('2d')?.drawImage(source, 0, 0, size.w, size.h);
  return canvas;
}

async function encodeAndFree(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  try {
    return await canvasToBlob(canvas, 'image/jpeg', quality);
  } finally {
    disposeCanvas(canvas);
  }
}

export function captureFrame(video: HTMLVideoElement): Promise<Blob> {
  if (!video.videoWidth) return Promise.reject(new Error('The camera is still starting.'));
  return encodeAndFree(drawBounded(video, video.videoWidth, video.videoHeight), 0.92);
}

/** Decodes any image the browser knows (honouring EXIF rotation) into a bounded JPEG. */
export async function normalizePhoto(file: Blob): Promise<Blob> {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => null);
  if (!bmp) throw new Error('This image could not be opened.');
  const canvas = drawBounded(bmp, bmp.width, bmp.height);
  bmp.close();
  return encodeAndFree(canvas, 0.92);
}

export async function filterScan(original: Blob, filter: ScanFilter | 'none'): Promise<Blob> {
  if (filter === 'none') return original;
  const bmp = await createImageBitmap(original);
  const canvas = drawBounded(bmp, bmp.width, bmp.height);
  bmp.close();
  const r = await runImagePrep(takePixels(canvas), { op: 'scan', filter });
  const out = document.createElement('canvas');
  out.width = r.width;
  out.height = r.height;
  out.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(r.buffer), r.width, r.height), 0, 0);
  return encodeAndFree(out, 0.85);
}

/** One image per page. A4 and Letter turn sideways for wide images. */
export async function imagesToPdf(images: Blob[], paper: PaperSize, job: JobContext): Promise<Uint8Array<ArrayBuffer>> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  await job.each(images, async (blob, i) => {
    job.detail(`Image ${i + 1}`);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const jpeg = blob.type === 'image/jpeg' ? bytes : new Uint8Array(await (await normalizePhoto(blob)).arrayBuffer());
    const img = await doc.embedJpg(jpeg);
    if (paper === 'fit') {
      const k = Math.min(1, 842 / Math.max(img.width, img.height));
      const page = doc.addPage([img.width * k, img.height * k]);
      page.drawImage(img, { x: 0, y: 0, width: img.width * k, height: img.height * k });
      return;
    }
    const [short, long] = PAPER[paper];
    const [pw, ph] = img.width > img.height ? [long, short] : [short, long];
    const k = Math.min((pw - MARGIN * 2) / img.width, (ph - MARGIN * 2) / img.height);
    const [w, h] = [img.width * k, img.height * k];
    doc.addPage([pw, ph]).drawImage(img, { x: (pw - w) / 2, y: (ph - h) / 2, width: w, height: h });
  });
  return savePdf(doc);
}
