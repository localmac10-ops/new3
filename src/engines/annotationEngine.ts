import type { HighlightObject, InkObject, NoteObject, PageRef, Rect, TextLine } from '../types/pdf';
import { intersects, pageRotation, rectFromPoints, unionRects, type Point } from '../core/coordinates';
import { newId } from '../store/documentStore';

export const INK_TENSION = 6;
export const NOTE_SIZE = 20;
export const HIGHLIGHT_COLORS = ['#FFE066', '#B2F2BB', '#A5D8FF', '#FFC9C9'];
export const INK_COLORS = ['#E5283C', '#1C4ED8', '#111827', '#15803D'];

/** Smooth path through points (Catmull-Rom as cubic Beziers). Flat x,y pairs in, SVG or PDF operators out. */
export function inkPath(pts: number[], tension: number, format: 'svg' | 'pdf'): string {
  const f = (n: number) => n.toFixed(2);
  const n = pts.length / 2;
  const P = (i: number) => {
    const k = Math.min(Math.max(i, 0), n - 1) * 2;
    return [pts[k], pts[k + 1]];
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

export function makeInk(page: PageRef, points: Point[], color: string, width: number): InkObject {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const pad = width / 2 + 1;
  const box = rectFromPoints({ x: Math.min(...xs) - pad, y: Math.min(...ys) - pad }, { x: Math.max(...xs) + pad, y: Math.max(...ys) + pad });
  return {
    id: newId(), pageId: page.id, kind: 'ink', rot: pageRotation(page), rect: box, color, width,
    strokes: [points.flatMap((p) => [p.x - box.x, p.y - box.y])],
  };
}

/** Snaps a drag to the text lines under it. Without text it marks the dragged area. */
export function makeHighlight(page: PageRef, drag: Rect, lines: TextLine[], color: string): HighlightObject {
  const hits = lines.filter((l) => intersects(l.rect, drag));
  const vertical = (l: TextLine) => l.rot % 180 !== 0;
  const rects = hits.map((l) => {
    const r = l.rect;
    if (hits.length > 1) return r; // several lines: take them whole
    if (vertical(l)) {
      const y = Math.max(r.y, drag.y);
      return { ...r, y, h: Math.min(r.y + r.h, drag.y + drag.h) - y };
    }
    const x = Math.max(r.x, drag.x);
    return { ...r, x, w: Math.min(r.x + r.w, drag.x + drag.w) - x };
  });
  const final = rects.length ? rects : [drag];
  return { id: newId(), pageId: page.id, kind: 'highlight', rot: pageRotation(page), rect: unionRects(final), rects: final, color };
}

export function makeNote(page: PageRef, at: Point, color: string): NoteObject {
  return {
    id: newId(), pageId: page.id, kind: 'note', rot: pageRotation(page), color, text: '',
    rect: { x: at.x - NOTE_SIZE / 2, y: at.y - NOTE_SIZE / 2, w: NOTE_SIZE, h: NOTE_SIZE },
  };
}
