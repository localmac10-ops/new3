import { PDFDocument } from 'pdf-lib';
import type { Rotation, ScanFilter } from '../types/pdf';
import { clampCanvasSize, getProfile } from './deviceTier';
import { disposeCanvas } from './canvasPool';
import { isFullQuad, quadRect, quadSize, turnQuad, type Quad } from './docDetect';
import { jpegOrientation } from './imageOps';
import { isNative } from './native';
import { canvasToBlob } from './pdfLoader';
import { savePdf } from './pdfOps';
import { encodeResult, runImagePrep, runPageFind, takePixels } from '../workers/imagePrep';
import { WorkerCrashed, type JobContext } from '../workers/jobQueue';

export type PaperSize = 'a4' | 'letter' | 'fit';
export const PAPER: Record<'a4' | 'letter', [number, number]> = { a4: [595.28, 841.89], letter: [612, 792] };
const MARGIN = 18;
const MAX_SCAN_PIXELS = 6_000_000;
/** Long side of the small copy in which the page is looked for. Enough to place a corner within a pixel or two of the full photo's hundredth. */
const DETECT_SIDE = 320;

export interface ScanEdit {
  filter: ScanFilter;
  turn: Rotation;
  /** The four corners of the page in the turned image. What lies between them is pulled straight. */
  quad: Quad;
}

export interface ScanPage {
  id: string;
  /** Untouched capture (JPEG), so every edit can be changed later. */
  original: Blob;
  edit: ScanEdit;
  /** Turned, straightened and filtered result shown and exported. */
  result: Blob;
  url: string;
}

export async function openCamera(): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error(isNative() ? 'Live camera is not available on this device. Choose images instead.' : 'Live camera is not available in this browser.');
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 2560 }, height: { ideal: 1920 } },
    });
  } catch (err) {
    const denied = (err as Error).name === 'NotAllowedError';
    // In the Android app "Take photo" needs the same permission, so it is no way round a refusal.
    if (denied && isNative()) throw new Error('Redline may not use the camera. Allow it in Android settings under Apps, Redline, Permissions, or choose images instead.');
    throw new Error(denied ? 'Camera permission was refused. Use "Take photo" instead.' : 'No camera could be opened. Use "Take photo" instead.');
  }
}

export function closeCamera(stream: MediaStream | null): void {
  stream?.getTracks().forEach((t) => t.stop());
}

/** Draws a video frame or photo to a canvas inside the device's pixel budget. */
function drawBounded(source: CanvasImageSource, w: number, h: number): HTMLCanvasElement {
  const size = clampCanvasSize(w, h, Math.min(getProfile().maxCanvasPixels, MAX_SCAN_PIXELS));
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

/** The picture at the size the page finder works on. */
function shrunk(source: CanvasImageSource, w: number, h: number): ImageData {
  const k = Math.min(1, DETECT_SIDE / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * k));
  canvas.height = Math.max(1, Math.round(h * k));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (ctx) {
    // Averaging on the way down keeps print and wood grain from turning into speckle.
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  }
  return takePixels(canvas);
}

/**
 * The sheet the camera sees right now, for the outline drawn over the picture. The shot itself is searched again
 * at capture, so a miss here costs nothing: null also stands for "could not look".
 */
export async function findPageLive(video: HTMLVideoElement): Promise<Quad | null> {
  if (!video.videoWidth) return null;
  try {
    return await runPageFind(shrunk(video, video.videoWidth, video.videoHeight));
  } catch (err) {
    console.warn(err);
    return null;
  }
}

/**
 * Looks for the sheet of paper in a capture and gives its corners in the image turned by `turn`.
 * Null when no sheet stands out clearly: the whole photo is then the page.
 */
export async function detectPage(original: Blob, turn: Rotation = 0): Promise<Quad | null> {
  const bmp = await createImageBitmap(original);
  let small: ImageData;
  try {
    small = shrunk(bmp, bmp.width, bmp.height);
  } finally {
    bmp.close();
  }
  let quad: Quad | null = null;
  try {
    quad = await runPageFind(small);
  } catch (err) {
    // Looking for the page is a convenience. If the worker dies over it, the photo is kept whole.
    if (!(err instanceof WorkerCrashed)) throw err;
    console.warn(err);
  }
  for (let done = 0; quad && done < turn; done += 90) quad = turnQuad(quad);
  return quad;
}

/** Turns, straightens and filters a capture, always starting from the untouched original. If the image worker crashes, it runs once more at half the pixels. */
export async function renderScan(original: Blob, edit: ScanEdit): Promise<Blob> {
  const maxPixels = Math.min(getProfile().maxCanvasPixels, MAX_SCAN_PIXELS);
  try {
    return await drawScan(original, edit, maxPixels);
  } catch (err) {
    if (!(err instanceof WorkerCrashed)) throw err;
    return drawScan(original, edit, maxPixels / 2);
  }
}

async function drawScan(original: Blob, { filter, turn, quad }: ScanEdit, maxPixels: number): Promise<Blob> {
  if (filter === 'original' && turn === 0 && isFullQuad(quad)) return original;
  const bmp = await createImageBitmap(original);
  const [fullW, fullH] = turn % 180 === 0 ? [bmp.width, bmp.height] : [bmp.height, bmp.width];
  // A cut along the image's own sides is drawn in one step. A slanted one needs the whole turned image, which the worker then pulls straight.
  const box = quadRect(quad);
  const cut = box ?? { x: 0, y: 0, w: 1, h: 1 };
  const size = clampCanvasSize(fullW * cut.w, fullH * cut.h, maxPixels);
  const canvas = document.createElement('canvas');
  canvas.width = size.w;
  canvas.height = size.h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.scale(size.w / (fullW * cut.w), size.h / (fullH * cut.h));
    ctx.translate(fullW / 2 - cut.x * fullW, fullH / 2 - cut.y * fullH);
    ctx.rotate((turn * Math.PI) / 180);
    ctx.drawImage(bmp, -bmp.width / 2, -bmp.height / 2);
  }
  bmp.close();
  if (box && filter === 'original') return encodeAndFree(canvas, 0.92);
  if (box) return encodeResult(await runImagePrep(takePixels(canvas), { op: 'SCAN_FILTER', filter }), 'image/jpeg', 0.85);
  const flat = quadSize(quad, size.w, size.h);
  const out = clampCanvasSize(flat.w, flat.h, maxPixels);
  const done = await runImagePrep(takePixels(canvas), { op: 'SCAN_WARP', filter, quad, outWidth: out.w, outHeight: out.h });
  return encodeResult(done, 'image/jpeg', filter === 'original' ? 0.92 : 0.85);
}

/** One image per page. A4 and Letter turn sideways for wide images. */
export async function imagesToPdf(images: Blob[], paper: PaperSize, job: JobContext): Promise<Uint8Array<ArrayBuffer>> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  await job.each(images, async (blob, i) => {
    job.detail(`Image ${i + 1}`);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    // PDF viewers ignore the rotation tag of a phone photo, so a tagged photo is redrawn upright.
    // A file that only claims to be a JPEG is redrawn too.
    const asIs = blob.type === 'image/jpeg' && bytes[0] === 0xff && bytes[1] === 0xd8 && jpegOrientation(bytes) === 1;
    const jpeg = asIs ? bytes : new Uint8Array(await (await normalizePhoto(blob)).arrayBuffer());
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
