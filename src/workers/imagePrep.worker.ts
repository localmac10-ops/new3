/// <reference lib="webworker" />
import { applyScanFilter, extractSignature, grayToRgba, prepareForOcr } from '../core/imageOps';
import { findPage, flattenQuad, quadSize } from '../core/docDetect';
import type { FrameFindRequest, FrameScanRequest, FrameScanResponse, ImagePrepRequest, ImagePrepResponse, PageFindRequest, PageFindResponse, ScanWarpRequest, SignatureCutoutRequest } from '../types/workers';

const scope = self as unknown as DedicatedWorkerGlobalScope;
type FrameRequest = FrameFindRequest | FrameScanRequest;
type Reply = ImagePrepResponse | PageFindResponse | FrameScanResponse;
const reply = (r: Reply, transfer: Transferable[] = []) => scope.postMessage(r, transfer);

/** A picture drawn `w` by `h` pixels on a canvas of this worker's own, ready to be read. */
function drawn(source: CanvasImageSource, w: number, h: number): { canvas: OffscreenCanvas; ctx: OffscreenCanvasRenderingContext2D } {
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('This device is out of image memory. Close other apps and try again.');
  // Averaging on the way down keeps print and wood grain from turning into speckle.
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, w, h);
  return { canvas, ctx };
}

function jpeg(rgba: Uint8ClampedArray, w: number, h: number, quality: number): Promise<Blob> {
  const canvas = new OffscreenCanvas(w, h);
  canvas.getContext('2d')?.putImageData(new ImageData(rgba as Uint8ClampedArray<ArrayBuffer>, w, h), 0, 0);
  return canvas.convertToBlob({ type: 'image/jpeg', quality });
}

/** The sheet in a picture, looked for on a copy `side` pixels long. */
function pageIn(source: CanvasImageSource, w: number, h: number, side: number) {
  const k = Math.min(1, side / Math.max(w, h));
  const [sw, sh] = [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))];
  return findPage(drawn(source, sw, sh).ctx.getImageData(0, 0, sw, sh).data, sw, sh);
}

/** The steps a photo from a file goes through on the page that shows it and here, for a camera frame all in one place. */
async function scanFrame({ id, frame, width, height, side, maxPixels, filter }: FrameScanRequest): Promise<FrameScanResponse> {
  const full = drawn(frame, width, height);
  frame.close();
  const original = await full.canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 });
  const quad = pageIn(full.canvas, width, height, side);
  if (!quad && filter === 'original') return { id, ok: true, original, result: original, quad };
  let page = { rgba: full.ctx.getImageData(0, 0, width, height).data as Uint8ClampedArray, w: width, h: height };
  if (quad) {
    const flat = quadSize(quad, width, height);
    const k = Math.min(1, Math.sqrt(maxPixels / (flat.w * flat.h)));
    page = flattenQuad(page.rgba, width, height, quad, Math.max(1, Math.floor(flat.w * k)), Math.max(1, Math.floor(flat.h * k)));
  }
  const result = await jpeg(applyScanFilter(page.rgba, page.w, page.h, filter), page.w, page.h, filter === 'original' ? 0.92 : 0.85);
  return { id, ok: true, original, result, quad };
}

scope.onmessage = ({ data: req }: MessageEvent<ImagePrepRequest | SignatureCutoutRequest | ScanWarpRequest | PageFindRequest | FrameRequest>) => {
  if (req.op === 'FIND_PAGE_IN_FRAME' || req.op === 'SCAN_FRAME') {
    const { id, frame } = req;
    void (async () => {
      try {
        if (req.op === 'SCAN_FRAME') reply(await scanFrame(req));
        else reply({ id, ok: true, quad: pageIn(frame, frame.displayWidth, frame.displayHeight, req.side) });
      } catch (err) {
        reply({ id, ok: false, error: (err as Error).message });
      } finally {
        // A camera hands out only a few frames at a time. One kept here would stall it.
        frame.close();
      }
    })();
    return;
  }
  const { id, width, height, rgbaBuffer } = req;
  try {
    const rgba = new Uint8ClampedArray(rgbaBuffer);
    if (req.op === 'OCR_PREPROCESS') {
      const { gray, skewAngleDeg, otsuThreshold } = prepareForOcr(rgba, width, height, req);
      grayToRgba(gray, rgba);
      reply({ id, ok: true, width, height, rgbaBuffer, skewAngleDeg, otsuThreshold }, [rgbaBuffer]);
    } else if (req.op === 'SCAN_FILTER') {
      applyScanFilter(rgba, width, height, req.filter);
      reply({ id, ok: true, width, height, rgbaBuffer }, [rgbaBuffer]);
    } else if (req.op === 'SCAN_WARP') {
      const { outWidth, outHeight } = req;
      const flat = flattenQuad(rgba, width, height, req.quad, outWidth, outHeight);
      const out = applyScanFilter(flat.rgba, flat.w, flat.h, req.filter).buffer as ArrayBuffer;
      reply({ id, ok: true, width: flat.w, height: flat.h, rgbaBuffer: out }, [out]);
    } else if (req.op === 'FIND_PAGE') {
      reply({ id, ok: true, quad: findPage(rgba, width, height) });
    } else {
      const sig = extractSignature(rgba, width, height);
      if (!sig) throw new Error('No ink found. Sign with a dark pen on plain white paper and fill the frame.');
      const out = sig.rgba.buffer as ArrayBuffer;
      reply({ id, ok: true, width: sig.w, height: sig.h, rgbaBuffer: out }, [out]);
    }
  } catch (err) {
    reply({ id, ok: false, error: (err as Error).message });
  }
};
