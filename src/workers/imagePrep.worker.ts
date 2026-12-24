/// <reference lib="webworker" />
import { applyScanFilter, extractSignature, prepareForOcr } from '../core/imageOps';
import type { ImagePrepRequest, ImagePrepResponse } from '../types/workers';

const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = (e: MessageEvent<ImagePrepRequest>) => {
  const { id, width, height, buffer } = e.data;
  const reply = (r: ImagePrepResponse, transfer: Transferable[] = []) => scope.postMessage(r, transfer);
  try {
    const rgba = new Uint8ClampedArray(buffer);
    if (e.data.op === 'ocr') {
      const { gray, angle } = prepareForOcr(rgba, width, height);
      const out = gray.buffer as ArrayBuffer;
      reply({ id, ok: true, width, height, buffer: out, angle }, [out]);
    } else if (e.data.op === 'scan') {
      applyScanFilter(rgba, width, height, e.data.filter);
      reply({ id, ok: true, width, height, buffer, angle: 0 }, [buffer]);
    } else {
      const sig = extractSignature(rgba, width, height);
      if (!sig) throw new Error('No ink found. Sign with a dark pen on plain white paper and fill the frame.');
      const out = sig.rgba.buffer as ArrayBuffer;
      reply({ id, ok: true, width: sig.w, height: sig.h, buffer: out, angle: 0 }, [out]);
    }
  } catch (err) {
    reply({ id, ok: false, error: (err as Error).message });
  }
};
