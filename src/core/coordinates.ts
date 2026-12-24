import type { PageRef, Rect, Rotation, ViewBox } from '../types/pdf';

/** Affine matrix in PDF order: x' = a*x + c*y + e, y' = b*x + d*y + f. */
export type Matrix = [number, number, number, number, number, number];
export interface Point {
  x: number;
  y: number;
}

/** Applies `inner` first, then `outer`. */
export function multiply(outer: Matrix, inner: Matrix): Matrix {
  const [a, b, c, d, e, f] = outer;
  const [g, h, i, j, k, l] = inner;
  return [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j, a * k + c * l + e, b * k + d * l + f];
}

export function apply(m: Matrix, x: number, y: number): Point {
  return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] };
}

export function invert(m: Matrix): Matrix {
  const [a, b, c, d, e, f] = m;
  const det = a * d - b * c;
  if (det === 0) throw new Error('Matrix is not invertible');
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}

export function normalizeRotation(deg: number): Rotation {
  return ((((Math.round(deg / 90) * 90) % 360) + 360) % 360) as Rotation;
}

export function pageRotation(page: PageRef): Rotation {
  return normalizeRotation(page.baseRotation + page.rotation);
}

/** Page size in points as the reader sees it. */
export function displaySize(view: ViewBox, rotation: Rotation): { w: number; h: number } {
  const w = view[2] - view[0];
  const h = view[3] - view[1];
  return rotation % 180 === 0 ? { w, h } : { w: h, h: w };
}

/** PDF user space to display points (origin top-left, y down). */
export function pdfToDisplay(view: ViewBox, rotation: Rotation): Matrix {
  const [x0, y0, x1, y1] = view;
  switch (rotation) {
    case 0: return [1, 0, 0, -1, -x0, y1];
    case 90: return [0, 1, 1, 0, -y0, -x0];
    case 180: return [-1, 0, 0, 1, x1, -y0];
    case 270: return [0, -1, -1, 0, y1, x1];
  }
}

export function displayToPdf(view: ViewBox, rotation: Rotation): Matrix {
  return invert(pdfToDisplay(view, rotation));
}

/** Bounding box of a rectangle after a transform. */
export function mapRect(m: Matrix, r: Rect): Rect {
  const p = apply(m, r.x, r.y);
  const q = apply(m, r.x + r.w, r.y + r.h);
  return { x: Math.min(p.x, q.x), y: Math.min(p.y, q.y), w: Math.abs(p.x - q.x), h: Math.abs(p.y - q.y) };
}

/** Width and height of a rect as read in orientation `rot`. */
export function visualSize(rect: Rect, rot: Rotation): { w: number; h: number } {
  return rot % 180 === 0 ? { w: rect.w, h: rect.h } : { w: rect.h, h: rect.w };
}

/**
 * Upright local frame (origin bottom-left, y up, visualSize units) to PDF user space.
 * Drawing in this frame always looks upright on a page shown with rotation `rot`.
 */
export function localToPdf(rect: Rect, rot: Rotation): Matrix {
  const { x, y, w, h } = rect;
  switch (rot) {
    case 0: return [1, 0, 0, 1, x, y];
    case 90: return [0, 1, -1, 0, x + w, y];
    case 180: return [-1, 0, 0, -1, x + w, y + h];
    case 270: return [0, -1, 1, 0, x, y + h];
  }
}

/** Same frame with y down and origin top-left, mapped to display points. Used by the SVG overlay. */
export function localToDisplay(rect: Rect, rot: Rotation, view: ViewBox, rotation: Rotation): Matrix {
  const flip: Matrix = [1, 0, 0, -1, 0, visualSize(rect, rot).h];
  return multiply(pdfToDisplay(view, rotation), multiply(localToPdf(rect, rot), flip));
}

export function rectFromPoints(a: Point, b: Point): Rect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
}

export function intersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

export function unionRects(rects: Rect[]): Rect {
  const x0 = Math.min(...rects.map((r) => r.x));
  const y0 = Math.min(...rects.map((r) => r.y));
  const x1 = Math.max(...rects.map((r) => r.x + r.w));
  const y1 = Math.max(...rects.map((r) => r.y + r.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function contains(r: Rect, p: Point, pad = 0): boolean {
  return p.x >= r.x - pad && p.x <= r.x + r.w + pad && p.y >= r.y - pad && p.y <= r.y + r.h + pad;
}

export function clampRect(r: Rect, view: ViewBox): Rect {
  const w = Math.min(r.w, view[2] - view[0]);
  const h = Math.min(r.h, view[3] - view[1]);
  return {
    x: Math.min(Math.max(r.x, view[0]), view[2] - w),
    y: Math.min(Math.max(r.y, view[1]), view[3] - h),
    w,
    h,
  };
}
