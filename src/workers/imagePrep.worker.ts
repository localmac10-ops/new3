/// <reference lib="webworker" />
import { applyScanFilter, extractSignature, grayToRgba, prepareForOcr } from '../core/imageOps';
import { findPage, warpQuad } from '../core/docDetect';
import type { ImagePrepRequest, ImagePrepResponse, PageFindRequest, PageFindResponse, ScanWarpRequest, SignatureCutoutRequest } from '../types/workers';

const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = ({ data: req }: MessageEvent<ImagePrepRequest | SignatureCutoutRequest | ScanWarpRequest | PageFindRequest>) => {
  const { id, width, height, rgbaBuffer } = req;
  const reply = (r: ImagePrepResponse | PageFindResponse, transfer: Transferable[] = []) => scope.postMessage(r, transfer);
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
      const out = applyScanFilter(warpQuad(rgba, width, height, req.quad, outWidth, outHeight), outWidth, outHeight, req.filter).buffer as ArrayBuffer;
      reply({ id, ok: true, width: outWidth, height: outHeight, rgbaBuffer: out }, [out]);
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
