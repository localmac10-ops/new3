/* Pure typed-array image math. Runs in imagePrep.worker.ts and in unit tests. */
import type { ScanFilter } from '../types/pdf';

type Bytes = Uint8Array | Uint8ClampedArray;

export function toGray(rgba: Bytes): Uint8Array {
  const out = new Uint8Array(rgba.length / 4);
  for (let i = 0, j = 0; j < out.length; i += 4, j++) {
    out[j] = (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8;
  }
  return out;
}

/** Writes gray values back as opaque RGBA pixels. */
export function grayToRgba(gray: Uint8Array, rgba: Uint8ClampedArray): Uint8ClampedArray {
  for (let i = 0, j = 0; j < gray.length; i += 4, j++) {
    rgba[i] = rgba[i + 1] = rgba[i + 2] = gray[j];
    rgba[i + 3] = 255;
  }
  return rgba;
}

export function histogram(gray: Bytes): Uint32Array {
  const h = new Uint32Array(256);
  for (let i = 0; i < gray.length; i++) h[gray[i]]++;
  return h;
}

/** Stretches the 2nd..98th percentile to full range, in place. */
export function stretchContrast(gray: Uint8Array): Uint8Array {
  const h = histogram(gray);
  const cut = gray.length * 0.02;
  let lo = 0;
  let hi = 255;
  for (let n = 0; lo < 255 && (n += h[lo]) <= cut; ) lo++;
  for (let n = 0; hi > 0 && (n += h[hi]) <= cut; ) hi--;
  if (hi - lo < 30) return gray; // blank or nearly blank page: stretching would only amplify noise
  const lut = new Uint8Array(256);
  for (let v = 0; v < 256; v++) lut[v] = Math.max(0, Math.min(255, Math.round(((v - lo) * 255) / (hi - lo))));
  for (let i = 0; i < gray.length; i++) gray[i] = lut[gray[i]];
  return gray;
}

/** Otsu threshold. `separation` (0..1) says how clearly the page splits into ink and paper. */
export function otsu(gray: Bytes): { threshold: number; separation: number } {
  const h = histogram(gray);
  const total = gray.length;
  let sum = 0;
  let sumSq = 0;
  for (let v = 0; v < 256; v++) {
    sum += v * h[v];
    sumSq += v * v * h[v];
  }
  let best = -1;
  let first = 127;
  let last = 127;
  let wB = 0;
  let sumB = 0;
  for (let v = 0; v < 256; v++) {
    wB += h[v];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += v * h[v];
    const d = sumB / wB - (sum - sumB) / wF;
    const between = wB * wF * d * d;
    if (between > best) {
      best = between;
      first = last = v;
    } else if (between === best) last = v;
  }
  const mean = sum / total;
  const variance = sumSq / total - mean * mean;
  return {
    threshold: (first + last) >> 1,
    separation: variance > 0 ? Math.max(0, best) / (total * total) / variance : 0,
  };
}

export function binarize(gray: Uint8Array, threshold: number): Uint8Array {
  for (let i = 0; i < gray.length; i++) gray[i] = gray[i] > threshold ? 255 : 0;
  return gray;
}

/**
 * Skew in degrees, positive when text lines run downhill (clockwise).
 * Scores each candidate angle by how sharply ink bunches into rows.
 */
export function estimateSkew(gray: Bytes, w: number, h: number, threshold: number, maxAngle = 5): number {
  const step = Math.max(1, Math.ceil(Math.max(w, h) / 900));
  const xs: number[] = [];
  const ys: number[] = [];
  for (let y = 0; y < h; y += step) {
    for (let x = 0; x < w; x += step) {
      if (gray[y * w + x] <= threshold) {
        xs.push(x / step);
        ys.push(y / step);
      }
    }
  }
  const cells = (w / step) * (h / step);
  // Too little ink to judge, or a photo / dark page rather than text.
  if (xs.length < 60 || xs.length > cells * 0.5) return 0;
  const every = Math.max(1, Math.floor(xs.length / 40000));
  const bins = new Float64Array(Math.ceil((w + h) / step) * 2 + 4);
  const offset = bins.length >> 1;
  const score = (deg: number) => {
    bins.fill(0);
    const t = Math.tan((deg * Math.PI) / 180);
    for (let i = 0; i < xs.length; i += every) bins[Math.round(ys[i] - xs[i] * t) + offset]++;
    let s = 0;
    for (let i = 1; i < bins.length; i++) s += (bins[i] - bins[i - 1]) ** 2;
    return s;
  };
  const search = (from: number, to: number, inc: number) => {
    let best = 0;
    let bestScore = -1;
    for (let a = from; a <= to + 1e-9; a += inc) {
      const s = score(a);
      if (s > bestScore) [best, bestScore] = [a, s];
    }
    return best;
  };
  const coarse = search(-maxAngle, maxAngle, 0.5);
  const fine = search(Math.max(-maxAngle, coarse - 0.5), Math.min(maxAngle, coarse + 0.5), 0.1);
  // A flat page must beat zero clearly, or noise would tilt it.
  return Math.abs(fine) < 0.25 || score(fine) < score(0) * 1.05 ? 0 : Math.round(fine * 10) / 10;
}

/** Rotates around the centre so that lines skewed by `deg` become level. White fills the corners. */
export function rotateGray(gray: Uint8Array, w: number, h: number, deg: number): Uint8Array {
  const out = new Uint8Array(gray.length).fill(255);
  const rad = (deg * Math.PI) / 180;
  const [cos, sin] = [Math.cos(rad), Math.sin(rad)];
  const [cx, cy] = [w / 2, h / 2];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const sx = (x - cx) * cos - (y - cy) * sin + cx;
      const sy = (x - cx) * sin + (y - cy) * cos + cy;
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      if (x0 < 0 || y0 < 0 || x0 >= w - 1 || y0 >= h - 1) continue;
      const [fx, fy] = [sx - x0, sy - y0];
      const i = y0 * w + x0;
      out[y * w + x] =
        (gray[i] * (1 - fx) + gray[i + 1] * fx) * (1 - fy) + (gray[i + w] * (1 - fx) + gray[i + w + 1] * fx) * fy;
    }
  }
  return out;
}

/** Maps a point in the levelled image back to the original image. */
export function undoDeskew(x: number, y: number, w: number, h: number, deg: number): { x: number; y: number } {
  const rad = (deg * Math.PI) / 180;
  const [cos, sin] = [Math.cos(rad), Math.sin(rad)];
  const [dx, dy] = [x - w / 2, y - h / 2];
  return { x: dx * cos - dy * sin + w / 2, y: dx * sin + dy * cos + h / 2 };
}

/** Smaller tilts do not hurt recognition, but turning the page would blur it. */
const MIN_DESKEW_DEG = 0.7;

/**
 * Grayscale, contrast stretch, then deskew and Otsu as asked. Even when asked, only clearly two-tone pages are turned
 * to pure black and white, and only then is `otsuThreshold` set.
 */
export function prepareForOcr(rgba: Bytes, w: number, h: number, { applyOtsu, applyDeskew }: { applyOtsu: boolean; applyDeskew: boolean }): { gray: Uint8Array; skewAngleDeg: number; otsuThreshold?: number } {
  let gray = stretchContrast(toGray(rgba));
  const { threshold, separation } = otsu(gray);
  const measured = applyDeskew ? estimateSkew(gray, w, h, threshold) : 0;
  const skewAngleDeg = Math.abs(measured) >= MIN_DESKEW_DEG ? measured : 0;
  if (skewAngleDeg !== 0) gray = rotateGray(gray, w, h, skewAngleDeg);
  // Uneven light makes one global threshold destroy text, so those pages stay gray.
  if (!applyOtsu || separation <= 0.82) return { gray, skewAngleDeg };
  return { gray: binarize(gray, threshold), skewAngleDeg, otsuThreshold: threshold };
}

/** Bradley adaptive threshold: compares each pixel with the mean of its neighbourhood. */
function adaptiveBw(gray: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(gray.length);
  const sums = new Uint32Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += gray[y * w + x];
      sums[(y + 1) * (w + 1) + x + 1] = sums[y * (w + 1) + x + 1] + row;
    }
  }
  const r = Math.max(8, Math.round(Math.max(w, h) / 40));
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(w, x + r + 1);
      const s = sums[y1 * (w + 1) + x1] - sums[y0 * (w + 1) + x1] - sums[y1 * (w + 1) + x0] + sums[y0 * (w + 1) + x0];
      out[y * w + x] = gray[y * w + x] * (x1 - x0) * (y1 - y0) < s * 0.86 ? 0 : 255;
    }
  }
  return out;
}

/**
 * Divides every pixel by the brightness of the paper around it, so shadows and lamp falloff disappear, in place.
 * The paper is measured on a coarse grid. Dark areas narrower than about a tenth of the page count as print, not shadow.
 */
export function levelLight(rgba: Uint8ClampedArray, w: number, h: number): Uint8ClampedArray {
  const gray = toGray(rgba);
  const tile = Math.max(8, Math.ceil(Math.max(w, h) / 48));
  const [cols, rows] = [Math.ceil(w / tile), Math.ceil(h / tile)];
  let paper = new Float32Array(cols * rows);
  const hist = new Uint32Array(256);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      hist.fill(0);
      const [x1, y1] = [Math.min(w, (c + 1) * tile), Math.min(h, (r + 1) * tile)];
      for (let y = r * tile; y < y1; y++) for (let x = c * tile; x < x1; x++) hist[gray[y * w + x]]++;
      const cut = (x1 - c * tile) * (y1 - r * tile) * 0.1;
      let v = 255;
      for (let n = 0; v > 0 && (n += hist[v]) <= cut; ) v--;
      paper[r * cols + c] = v;
    }
  }
  /** Combines each grid cell with its neighbours. */
  const spread = (reach: number, start: number, join: (a: number, b: number) => number, mean = false) => {
    const out = new Float32Array(paper.length);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        let [v, n] = [start, 0];
        for (let y = Math.max(0, r - reach); y <= Math.min(rows - 1, r + reach); y++) {
          for (let x = Math.max(0, c - reach); x <= Math.min(cols - 1, c + reach); x++, n++) v = join(v, paper[y * cols + x]);
        }
        out[r * cols + c] = mean ? v / n : v;
      }
    }
    paper = out;
  };
  spread(2, 0, Math.max);
  spread(2, 255, Math.min);
  spread(1, 0, (a, b) => a + b, true);
  // Anything much darker than the rest of the page is a dark picture. Lighting it up would wash it out.
  const floor = Math.max(1, paper.reduce((a, b) => Math.max(a, b), 0) * 0.35);
  for (let y = 0; y < h; y++) {
    const gy = Math.min(rows - 1, Math.max(0, (y + 0.5) / tile - 0.5));
    const r0 = Math.floor(gy);
    const [top, below, fy] = [r0 * cols, Math.min(rows - 1, r0 + 1) * cols, gy - r0];
    for (let x = 0; x < w; x++) {
      const gx = Math.min(cols - 1, Math.max(0, (x + 0.5) / tile - 0.5));
      const c0 = Math.floor(gx);
      const [c1, fx] = [Math.min(cols - 1, c0 + 1), gx - c0];
      const light = (paper[top + c0] * (1 - fx) + paper[top + c1] * fx) * (1 - fy) + (paper[below + c0] * (1 - fx) + paper[below + c1] * fx) * fy;
      const gain = 255 / Math.max(floor, light);
      const i = (y * w + x) * 4;
      rgba[i] *= gain;
      rgba[i + 1] *= gain;
      rgba[i + 2] *= gain;
    }
  }
  return rgba;
}

export function applyScanFilter(rgba: Uint8ClampedArray, w: number, h: number, filter: ScanFilter): Uint8ClampedArray {
  if (filter === 'original') return rgba;
  levelLight(rgba, w, h);
  if (filter === 'magic') {
    // Per-channel stretch: removes the lamp tint and makes the paper white.
    for (let c = 0; c < 3; c++) {
      const hist = new Uint32Array(256);
      for (let i = c; i < rgba.length; i += 4) hist[rgba[i]]++;
      const px = rgba.length / 4;
      let lo = 0;
      let hi = 255;
      for (let n = 0; lo < 120 && (n += hist[lo]) <= px * 0.01; ) lo++;
      for (let n = 0; hi > 120 && (n += hist[hi]) <= px * 0.08; ) hi--;
      const k = 255 / Math.max(1, hi - lo);
      for (let i = c; i < rgba.length; i += 4) rgba[i] = (rgba[i] - lo) * k;
    }
    return rgba;
  }
  const gray = toGray(rgba);
  // On a blank page Otsu would split the paper's own grain, so ink must also be clearly darker than paper.
  return grayToRgba(binarize(gray, Math.min(otsu(gray).threshold, 215)), rgba);
}

/** Brighter pixels are paper, never ink. */
const PAPER_LUMINANCE = 210;

/** Turns paper transparent, keeps the ink colour and crops to the signature. Null when no ink is found. */
export function extractSignature(rgba: Uint8ClampedArray, w: number, h: number): { rgba: Uint8ClampedArray; w: number; h: number } | null {
  const gray = toGray(rgba);
  // Dividing by the local paper brightness removes shadows before thresholding.
  const ink = adaptiveBw(gray, w, h);
  const { threshold } = otsu(gray);
  let [x0, y0, x1, y1] = [w, h, -1, -1];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const on = ink[i] === 0 && gray[i] <= PAPER_LUMINANCE && gray[i] <= threshold + 25;
      const soft = on ? Math.min(255, 110 + (threshold + 25 - gray[i]) * 3) : 0;
      rgba[i * 4 + 3] = soft;
      if (soft > 0) {
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
        y0 = Math.min(y0, y);
        y1 = Math.max(y1, y);
      }
    }
  }
  if (x1 - x0 < 8 || y1 - y0 < 4) return null;
  const [cw, ch] = [x1 - x0 + 1, y1 - y0 + 1];
  const out = new Uint8ClampedArray(cw * ch * 4);
  for (let y = 0; y < ch; y++) {
    const from = ((y + y0) * w + x0) * 4;
    out.set(rgba.subarray(from, from + cw * 4), y * cw * 4);
  }
  return { rgba: out, w: cw, h: ch };
}

/* ---------- Crop box of a scan, in fractions of the upright image ---------- */

export interface CropBox { x: number; y: number; w: number; h: number }
export const FULL_CROP: CropBox = { x: 0, y: 0, w: 1, h: 1 };
export type CropCorner = 'tl' | 'tr' | 'bl' | 'br';
const MIN_CROP = 0.1;

/** Moves one corner; the opposite one stays. The box never leaves the image or collapses. */
export function dragCorner(c: CropBox, corner: CropCorner, x: number, y: number): CropBox {
  const [right, bottom] = [c.x + c.w, c.y + c.h];
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  const [x0, x1] = corner[1] === 'l' ? [clamp(x, 0, right - MIN_CROP), right] : [c.x, clamp(x, c.x + MIN_CROP, 1)];
  const [y0, y1] = corner[0] === 't' ? [clamp(y, 0, bottom - MIN_CROP), bottom] : [c.y, clamp(y, c.y + MIN_CROP, 1)];
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** The same cut after the image turned 90 degrees clockwise. */
export function turnCrop(c: CropBox): CropBox {
  return { x: 1 - (c.y + c.h), y: c.x, w: c.h, h: c.w };
}

/** The EXIF rotation tag of a JPEG, 1 to 8. 1 means upright, and also stands for "no tag". */
export function jpegOrientation(jpeg: Uint8Array): number {
  const v = new DataView(jpeg.buffer, jpeg.byteOffset, jpeg.byteLength);
  if (jpeg.length < 4 || v.getUint16(0) !== 0xffd8) return 1;
  // Walk the segments up to the image data. The tag lives in the first APP1 segment that starts with "Exif".
  for (let p = 2; p + 4 <= jpeg.length && jpeg[p] === 0xff && jpeg[p + 1] !== 0xda; p += 2 + v.getUint16(p + 2)) {
    if (jpeg[p + 1] !== 0xe1 || p + 18 > jpeg.length || v.getUint32(p + 4) !== 0x45786966) continue;
    const tiff = p + 10;
    const little = v.getUint16(tiff) === 0x4949;
    const dir = tiff + v.getUint32(tiff + 4, little);
    if (dir + 2 > jpeg.length) return 1;
    const entries = v.getUint16(dir, little);
    for (let e = dir + 2; e + 12 <= jpeg.length && e < dir + 2 + entries * 12; e += 12) {
      if (v.getUint16(e, little) !== 0x0112) continue;
      const turn = v.getUint16(e + 8, little);
      return turn >= 1 && turn <= 8 ? turn : 1;
    }
    return 1;
  }
  return 1;
}
