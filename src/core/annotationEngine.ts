import type { AnnotationOverlay, PageDescriptor, PdfRect, TextLine } from '../types/pdf';
import { intersects, pageRotation, unionRects, type Point } from './coordinates';
import { newId } from '../store/documentStore';

export const INK_TENSION = 6;
export const NOTE_SIZE = 20;
export const HIGHLIGHT_COLORS = ['#FFE066', '#B2F2BB', '#A5D8FF', '#FFC9C9'];
export const INK_COLORS = ['#E5283C', '#1C4ED8', '#111827', '#15803D'];

/** Smooth path through points (Catmull-Rom as cubic Beziers). SVG or PDF operators out. */
export function inkPath(pts: Point[], tension: number, format: 'svg' | 'pdf'): string {
  const f = (n: number) => n.toFixed(2);
  const n = pts.length;
  const P = (i: number) => {
    const { x, y } = pts[Math.min(Math.max(i, 0), n - 1)];
    return [x, y];
  };
  const op = format === 'svg'
    ? (cmd: string, ...v: number[]) => `${{ m: 'M', l: 'L', c: 'C' }[cmd]}${v.map(f).join(' ')}`
    : (cmd: string, ...v: number[]) => `${v.map(f).join(' ')} ${cmd}`;
  const [x0, y0] = P(0);
  const out = [op('m', x0, y0)];
  if (n === 1) out.push(op('l', x0 + 0.01, y0)); // a tap still leaves a dot
  for (let i = 0; i < n - 1; i++) {
    const [ax, ay] = P(i - 1);
    const [bx, by] = P(i);
    const [cx, cy] = P(i + 1);
    const [dx, dy] = P(i + 2);
    out.push(op('c', bx + (cx - ax) / tension, by + (cy - ay) / tension, cx - (dx - bx) / tension, cy - (dy - by) / tension, cx, cy));
  }
  if (format === 'pdf') out.push('S');
  return out.join(' ');
}

/** Drops points closer than `min` so a long stroke stays small in undo history. */
export function thinPoints(points: Point[], min: number): Point[] {
  const out: Point[] = [];
  for (const p of points) {
    const q = out[out.length - 1];
    if (!q || Math.hypot(p.x - q.x, p.y - q.y) >= min) out.push(p);
  }
  return out;
}

export function makeInk(page: PageDescriptor, points: Point[], colorHex: string, strokeWidthPt: number, opacity: number): AnnotationOverlay {
  return { id: newId(), pageId: page.id, kind: 'ink', rot: pageRotation(page), points, colorHex, strokeWidthPt, opacity };
}

/** Snaps a drag to the text lines under it. Without text it marks the dragged area. */
export function makeHighlight(page: PageDescriptor, drag: PdfRect, lines: TextLine[], colorHex: string, opacity: number): AnnotationOverlay {
  const hits = lines.filter((l) => intersects(l.rect, drag));
  const vertical = (l: TextLine) => l.rot % 180 !== 0;
  const rects = hits.map((l) => {
    const r = l.rect;
    if (hits.length > 1) return r; // several lines: take them whole
    if (vertical(l)) {
      const y = Math.max(r.y, drag.y);
      return { ...r, y, height: Math.min(r.y + r.height, drag.y + drag.height) - y };
    }
    const x = Math.max(r.x, drag.x);
    return { ...r, x, width: Math.min(r.x + r.width, drag.x + drag.width) - x };
  });
  const final = rects.length ? rects : [drag];
  return { id: newId(), pageId: page.id, kind: 'highlight', rot: pageRotation(page), rect: unionRects(final), lineRects: final, colorHex, opacity };
}

export function makeNote(page: PageDescriptor, at: Point, colorHex: string): AnnotationOverlay {
  return {
    id: newId(), pageId: page.id, kind: 'note', rot: pageRotation(page), colorHex, opacity: 1, noteText: '',
    rect: { x: at.x - NOTE_SIZE / 2, y: at.y - NOTE_SIZE / 2, width: NOTE_SIZE, height: NOTE_SIZE },
  };
}
