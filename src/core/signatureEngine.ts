import type { PageDescriptor, SavedSignature, SignaturePlacement } from '../types/pdf';
import { clampRect, pageRotation, type Point } from './coordinates';
import { SIGNATURE_VIEW } from './docContent';
import { newId } from '../store/documentStore';
import { canvasToBlob } from './pdfLoader';
import { disposeCanvas } from './canvasPool';
import { clampCanvasSize } from './deviceTier';
import { runImagePrep, takePixels } from '../workers/imagePrep';

export interface InkPoint extends Point {
  t: number;
}

const MAX_WIDTH = 4.6;
const MIN_WIDTH = 1.1;

/** Pen width per point: fast strokes get thin, slow ones thick, ends taper. */
export function strokeWidths(pts: InkPoint[]): number[] {
  let w = (MAX_WIDTH + MIN_WIDTH) / 2;
  return pts.map((p, i) => {
    const q = pts[Math.max(0, i - 1)];
    const speed = Math.hypot(p.x - q.x, p.y - q.y) / Math.max(1, p.t - q.t);
    const target = Math.max(MIN_WIDTH, MAX_WIDTH / (1 + speed * 1.6));
    w += (target - w) * 0.35; // follow slowly, so width never jumps
    const edge = Math.min(i, pts.length - 1 - i);
    return w * Math.min(1, 0.35 + edge * 0.22);
  });
}

/** Closed outline of one stroke as quadratic Beziers through edge midpoints. `k` scales the result. */
export function strokeOutline(pts: InkPoint[], k = 1): string {
  const f = (n: number) => (n * k).toFixed(2);
  if (pts.length === 0) return '';
  if (pts.length < 3) {
    const { x, y } = pts[0];
    const r = MAX_WIDTH / 2;
    return `M${f(x - r)} ${f(y)}A${f(r)} ${f(r)} 0 1 0 ${f(x + r)} ${f(y)}A${f(r)} ${f(r)} 0 1 0 ${f(x - r)} ${f(y)}Z`;
  }
  const widths = strokeWidths(pts);
  const left: Point[] = [];
  const right: Point[] = [];
  pts.forEach((p, i) => {
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(pts.length - 1, i + 1)];
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const [nx, ny] = [(-(b.y - a.y) / len) * (widths[i] / 2), ((b.x - a.x) / len) * (widths[i] / 2)];
    left.push({ x: p.x + nx, y: p.y + ny });
    right.push({ x: p.x - nx, y: p.y - ny });
  });
  const ring = [...left, ...right.reverse()];
  const mid = (i: number) => {
    const [a, b] = [ring[i % ring.length], ring[(i + 1) % ring.length]];
    return `${f((a.x + b.x) / 2)} ${f((a.y + b.y) / 2)}`;
  };
  let d = `M${mid(0)}`;
  for (let i = 1; i <= ring.length; i++) {
    const c = ring[i % ring.length];
    d += `Q${f(c.x)} ${f(c.y)} ${mid(i)}`;
  }
  return `${d}Z`;
}

/** Crops to the ink and merges all strokes into one path. */
export function vectorSignature(strokes: InkPoint[][], strokeColorHex: string, name: string): SavedSignature | null {
  const all = strokes.flat();
  if (all.length < 4) return null;
  const pad = MAX_WIDTH;
  const x0 = Math.min(...all.map((p) => p.x)) - pad;
  const y0 = Math.min(...all.map((p) => p.y)) - pad;
  const w = Math.max(...all.map((p) => p.x)) + pad - x0;
  const h = Math.max(...all.map((p) => p.y)) + pad - y0;
  const svgPathData = strokes.map((s) => strokeOutline(s.map((p) => ({ ...p, x: p.x - x0, y: p.y - y0 })), SIGNATURE_VIEW / w)).join('');
  return { id: newId(), name, kind: 'vector', svgPathData, aspectRatio: w / h, strokeColorHex, createdAt: Date.now() };
}

/** Turns a photo of a signature on paper into a transparent, cropped PNG. */
export async function photoSignature(file: Blob, name: string): Promise<SavedSignature> {
  const bmp = await createImageBitmap(file).catch(() => null);
  if (!bmp) throw new Error('This image could not be opened.');
  const size = clampCanvasSize(bmp.width, bmp.height, 1_200_000);
  const canvas = document.createElement('canvas');
  canvas.width = size.w;
  canvas.height = size.h;
  canvas.getContext('2d')?.drawImage(bmp, 0, 0, size.w, size.h);
  bmp.close();
  const r = await runImagePrep(takePixels(canvas), { op: 'signature' });
  const out = document.createElement('canvas');
  out.width = r.width;
  out.height = r.height;
  out.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(r.buffer), r.width, r.height), 0, 0);
  const blob = await canvasToBlob(out, 'image/png');
  disposeCanvas(out);
  const pngDataUrl = await new Promise<string>((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result as string);
    fr.onerror = () => reject(new Error('This image could not be read.'));
    fr.readAsDataURL(blob);
  });
  return { id: newId(), name, kind: 'image', pngDataUrl, aspectRatio: r.width / r.height, strokeColorHex: '#111827', createdAt: Date.now() };
}

export function placeSignature(page: PageDescriptor, at: Point, sig: SavedSignature): SignaturePlacement {
  const rot = pageRotation(page);
  const across = 150;
  const up = across / sig.aspectRatio;
  const [width, height] = rot % 180 === 0 ? [across, up] : [up, across];
  return {
    id: newId(), pageId: page.id, signatureId: sig.id, rot, kind: sig.kind, svgPathData: sig.svgPathData, pngDataUrl: sig.pngDataUrl,
    rect: clampRect({ x: at.x - width / 2, y: at.y - height / 2, width, height }, page.view),
    strokeColorHex: sig.strokeColorHex, strokeWidthPt: 0,
  };
}
