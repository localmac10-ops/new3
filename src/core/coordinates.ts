import type { PageDescriptor, PdfRect, Rotation, ViewBox } from '../types/pdf';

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

export function pageRotation(page: PageDescriptor): Rotation {
  return normalizeRotation(page.baseRotation + page.rotation);
}

/** Page size in points as the reader sees it. */
export function displaySize({ widthPt: w, heightPt: h }: Pick<PageDescriptor, 'widthPt' | 'heightPt'>, rotation: Rotation): { w: number; h: number } {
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
export function mapRect(m: Matrix, r: PdfRect): PdfRect {
  const p = apply(m, r.x, r.y);
  const q = apply(m, r.x + r.width, r.y + r.height);
  return { x: Math.min(p.x, q.x), y: Math.min(p.y, q.y), width: Math.abs(p.x - q.x), height: Math.abs(p.y - q.y) };
}

/** Width and height of a rect as read in orientation `rot`. */
export function visualSize(rect: PdfRect, rot: Rotation): { w: number; h: number } {
  return rot % 180 === 0 ? { w: rect.width, h: rect.height } : { w: rect.height, h: rect.width };
}

/**
 * Upright local frame (origin bottom-left, y up, visualSize units) to PDF user space.
 * Drawing in this frame always looks upright on a page shown with rotation `rot`.
 */
export function localToPdf(rect: PdfRect, rot: Rotation): Matrix {
  const { x, y, width: w, height: h } = rect;
  switch (rot) {
    case 0: return [1, 0, 0, 1, x, y];
    case 90: return [0, 1, -1, 0, x + w, y];
    case 180: return [-1, 0, 0, -1, x + w, y + h];
    case 270: return [0, -1, 1, 0, x, y + h];
  }
}

/** Same frame with y down and origin top-left, mapped to display points. Used by the SVG overlay. */
export function localToDisplay(rect: PdfRect, rot: Rotation, view: ViewBox, rotation: Rotation): Matrix {
  const flip: Matrix = [1, 0, 0, -1, 0, visualSize(rect, rot).h];
  return multiply(pdfToDisplay(view, rotation), multiply(localToPdf(rect, rot), flip));
}

export function rectFromPoints(a: Point, b: Point): PdfRect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
}

export function intersects(a: PdfRect, b: PdfRect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

export function unionRects(rects: PdfRect[]): PdfRect {
  const x0 = Math.min(...rects.map((r) => r.x));
  const y0 = Math.min(...rects.map((r) => r.y));
  const x1 = Math.max(...rects.map((r) => r.x + r.width));
  const y1 = Math.max(...rects.map((r) => r.y + r.height));
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

export function contains(r: PdfRect, p: Point, pad = 0): boolean {
  return p.x >= r.x - pad && p.x <= r.x + r.width + pad && p.y >= r.y - pad && p.y <= r.y + r.height + pad;
}

export function clampRect(r: PdfRect, view: ViewBox): PdfRect {
  const w = Math.min(r.width, view[2] - view[0]);
  const h = Math.min(r.height, view[3] - view[1]);
  return {
    x: Math.min(Math.max(r.x, view[0]), view[2] - w),
    y: Math.min(Math.max(r.y, view[1]), view[3] - h),
    width: w,
    height: h,
  };
}
