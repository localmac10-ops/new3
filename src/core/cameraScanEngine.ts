import { PDFDocument } from 'pdf-lib';
import type { Rotation, ScanFilter } from '../types/pdf';
import { clampCanvasSize, getProfile } from './deviceTier';
import { disposeCanvas } from './canvasPool';
import { FULL_QUAD, isFullQuad, quadRect, quadSize, turnQuad, type Quad } from './docDetect';
import { jpegOrientation } from './imageOps';
import { isNative } from './native';
import { canvasToBlob } from './pdfLoader';
import { savePdf } from './pdfOps';
import { encodeResult, runFrameFind, runFrameScan, runImagePrep, runPageFind, takePixels } from '../workers/imagePrep';
import { WorkerCrashed, type JobContext } from '../workers/jobQueue';

export type PaperSize = 'a4' | 'letter' | 'fit';
export const PAPER: Record<'a4' | 'letter', [number, number]> = { a4: [595.28, 841.89], letter: [612, 792] };
/** White around a photo that was not cut to a sheet: its content can run to the very edge, where a printer does not reach. */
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

/** The cameras whose light was switched on from here. */
const lit = new WeakSet<MediaStream>();
const torchOf = (on: boolean) => ({ advanced: [{ torch: on } as MediaTrackConstraintSet] });

/** Whether this camera has a light that can be switched from here. Phones say so on the back camera; some only once the picture runs. */
export function hasTorch(stream: MediaStream): boolean {
  try {
    return (stream.getVideoTracks()[0]?.getCapabilities?.() as { torch?: boolean } | undefined)?.torch === true;
  } catch {
    return false; // a camera that cannot say counts as one without a light
  }
}

/** Switches the camera's light. Rejects when the camera refuses. */
export async function setTorch(stream: MediaStream, on: boolean): Promise<void> {
  const track = stream.getVideoTracks()[0];
  if (!track) throw new Error('No camera is running.');
  await track.applyConstraints(torchOf(on));
  if (on) lit.add(stream);
  else lit.delete(stream);
}

export function closeCamera(stream: MediaStream | null): void {
  if (stream && lit.delete(stream)) {
    // Stopping the camera puts its light out on every phone. It is also asked for by name: if that fails, the stop below has done it.
    stream.getVideoTracks()[0]?.applyConstraints(torchOf(false)).catch(() => undefined);
  }
  stream?.getTracks().forEach((t) => t.stop());
}

const AUTO_KEY = 'redline_scan_auto';

/** Whether the camera shoots by itself once a page holds still. On until the user switches it off. */
export function autoShotWanted(): boolean {
  try {
    return localStorage.getItem(AUTO_KEY) !== 'off';
  } catch {
    return true; // storage blocked: the choice lasts for this session only
  }
}

export function rememberAutoShot(on: boolean): void {
  try {
    localStorage.setItem(AUTO_KEY, on ? 'on' : 'off');
  } catch {
    // storage blocked: the choice lasts for this session only
  }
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
 * False once handing a camera frame to the image worker has failed: the browser cannot do it. From then on the
 * pixels are read on the page that shows the camera, which works everywhere but makes that page stutter on a slow phone.
 */
let framesGoToWorker = typeof VideoFrame === 'function';
/** A worker that was stopped (another job was cancelled) or crashed says nothing about what the browser can do. */
const isOutage = (err: unknown) => err instanceof WorkerCrashed || (err as Error).name === 'AbortError';

/** The frame the video shows now, to hand to the worker. Null where that is not possible, or where the frame is not the picture the video shows. */
function frameOf(video: HTMLVideoElement): VideoFrame | null {
  if (!framesGoToWorker) return null;
  try {
    const frame = new VideoFrame(video);
    if (frame.displayWidth === video.videoWidth && frame.displayHeight === video.videoHeight) return frame;
    frame.close();
  } catch (err) {
    console.warn(err);
  }
  return null;
}

let looking = false;

/**
 * The sheet the camera sees right now, for the outline drawn over the picture. The shot itself is searched again
 * at capture, so a miss here costs nothing: null also stands for "could not look". Undefined means the last look
 * has not been answered yet: looks never queue up behind a worker that is busy.
 */
export async function findPageLive(video: HTMLVideoElement): Promise<Quad | null | undefined> {
  if (looking) return undefined;
  if (!video.videoWidth) return null;
  looking = true;
  try {
    const frame = frameOf(video);
    if (frame) {
      try {
        return await runFrameFind(frame, DETECT_SIDE);
      } catch (err) {
        if (isOutage(err)) throw err;
        console.warn(err);
        framesGoToWorker = false;
      } finally {
        frame.close();
      }
    }
    return await runPageFind(shrunk(video, video.videoWidth, video.videoHeight));
  } catch (err) {
    console.warn(err);
    return null;
  } finally {
    looking = false;
  }
}

/* ---------- A shot from the live camera ---------- */

/** Long side of the small picture shown in the strip until the page is ready. */
const THUMB_SIDE = 256;

/** What the camera hands over at the shutter. */
export interface Shot {
  /** A small picture of the frame, to show at once. */
  thumb: string;
  /** The frame itself, where the image worker can take it as it is. Kept until the page is made, so a worker that fails does not cost the shot. */
  frame: VideoFrame | null;
  /** Everywhere else the frame as a JPEG. Encoding it starts at the shutter. */
  jpeg: Promise<Blob> | null;
  width: number;
  height: number;
}

/** One frame is held for a shot at a time: a camera hands out only a few, and stalls when they are not given back. */
let frameHeld = false;

/** Takes the picture the video shows now. The careful work on it is `prepareShot`. */
export function grabShot(video: HTMLVideoElement): Shot {
  const [w, h] = [video.videoWidth, video.videoHeight];
  if (!w) throw new Error('The camera is still starting.');
  const frame = frameHeld ? null : frameOf(video);
  const size = clampCanvasSize(w, h, Math.min(getProfile().maxCanvasPixels, MAX_SCAN_PIXELS));
  const k = Math.min(1, THUMB_SIDE / Math.max(w, h));
  const small = document.createElement('canvas');
  small.width = Math.max(1, Math.round(w * k));
  small.height = Math.max(1, Math.round(h * k));
  small.getContext('2d')?.drawImage(frame ?? video, 0, 0, small.width, small.height);
  const thumb = small.toDataURL('image/jpeg', 0.8);
  disposeCanvas(small);
  if (frame) frameHeld = true;
  const jpeg = frame ? null : encodeAndFree(drawBounded(video, w, h), 0.92);
  // Looked at only when its turn comes. A failure is reported then, not as one nobody was waiting for.
  jpeg?.catch(() => undefined);
  return { thumb, frame, jpeg, width: size.w, height: size.h };
}

/** Gives back what a shot holds. Needed for a shot that is never prepared; harmless after one that was. */
export function dropShot(shot: Shot): void {
  if (!shot.frame) return;
  shot.frame.close();
  shot.frame = null;
  frameHeld = false;
}

/**
 * Makes the page from a shot: the sheet found in it is cut out, pulled straight and filtered. A sheet-less shot
 * is kept whole. With a frame all of it happens in the image worker; if that fails, the frame is done the long way.
 */
export async function prepareShot(shot: Shot, filter: ScanFilter): Promise<Pick<ScanPage, 'original' | 'edit' | 'result'>> {
  try {
    if (shot.frame && framesGoToWorker) {
      const maxPixels = Math.min(getProfile().maxCanvasPixels, MAX_SCAN_PIXELS);
      try {
        const made = await runFrameScan(shot.frame.clone(), { width: shot.width, height: shot.height, side: DETECT_SIDE, maxPixels, filter });
        return { original: made.original, edit: { filter, turn: 0, quad: made.quad ?? FULL_QUAD }, result: made.result };
      } catch (err) {
        if ((err as Error).name === 'AbortError') throw err;
        console.warn(err);
        if (!isOutage(err)) framesGoToWorker = false;
      }
    }
    const original = await (shot.jpeg ?? encodeAndFree(drawBounded(shot.frame!, shot.frame!.displayWidth, shot.frame!.displayHeight), 0.92));
    return preparePhoto(original, filter);
  } finally {
    dropShot(shot);
  }
}

/** Makes the page from a photo: a sheet of paper found in it is cut out and pulled straight. Without one the whole photo is the page. */
export async function preparePhoto(original: Blob, filter: ScanFilter): Promise<Pick<ScanPage, 'original' | 'edit' | 'result'>> {
  const edit: ScanEdit = { filter, turn: 0, quad: (await detectPage(original)) ?? FULL_QUAD };
  return { original, edit, result: await renderScan(original, edit) };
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

/** A picture for one page of the PDF. */
export interface PageImage {
  blob: Blob;
  /** Cut to the edges of a sheet of paper. Such a picture fills the page; any other keeps a white margin. */
  sheet: boolean;
}

/**
 * Where a picture of `iw` by `ih` pixels goes on A4 or Letter, in points: the paper turns sideways for a wide
 * picture, and the picture keeps its shape, centred. A sheet goes right to the paper's edges.
 */
export function placeOnPaper(iw: number, ih: number, paper: 'a4' | 'letter', sheet: boolean): { page: [number, number]; x: number; y: number; w: number; h: number } {
  const [short, long] = PAPER[paper];
  const [pw, ph] = iw > ih ? [long, short] : [short, long];
  const margin = sheet ? 0 : MARGIN;
  const k = Math.min((pw - margin * 2) / iw, (ph - margin * 2) / ih);
  const [w, h] = [iw * k, ih * k];
  return { page: [pw, ph], x: (pw - w) / 2, y: (ph - h) / 2, w, h };
}

/** One image per page. A4 and Letter turn sideways for wide images. */
export async function imagesToPdf(images: (Blob | PageImage)[], paper: PaperSize, job: JobContext): Promise<Uint8Array<ArrayBuffer>> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  await job.each(images, async (image, i) => {
    job.detail(`Image ${i + 1}`);
    const { blob, sheet } = image instanceof Blob ? { blob: image, sheet: false } : image;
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
    const { page, x, y, w, h } = placeOnPaper(img.width, img.height, paper, sheet);
    doc.addPage(page).drawImage(img, { x, y, width: w, height: h });
  });
  return savePdf(doc);
}
