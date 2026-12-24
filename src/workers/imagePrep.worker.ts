/// <reference lib="webworker" />
import { applyScanFilter, extractSignature, grayToRgba, prepareForOcr } from '../core/imageOps';
import type { ImagePrepRequest, ImagePrepResponse, SignatureCutoutRequest } from '../types/workers';

const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = ({ data: req }: MessageEvent<ImagePrepRequest | SignatureCutoutRequest>) => {
  const { id, width, height, rgbaBuffer } = req;
  const reply = (r: ImagePrepResponse, transfer: Transferable[] = []) => scope.postMessage(r, transfer);
  try {
    const rgba = new Uint8ClampedArray(rgbaBuffer);
    if (req.op === 'OCR_PREPROCESS') {
      const { gray, skewAngleDeg, otsuThreshold } = prepareForOcr(rgba, width, height, req);
      grayToRgba(gray, rgba);
      reply({ id, ok: true, width, height, rgbaBuffer, skewAngleDeg, otsuThreshold }, [rgbaBuffer]);
    } else if (req.op === 'SCAN_FILTER') {
      applyScanFilter(rgba, width, height, req.filter);
      reply({ id, ok: true, width, height, rgbaBuffer }, [rgbaBuffer]);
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
