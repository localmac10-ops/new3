import type { NumberPosition, PageNumbering, Watermark } from '../types/pdf';

export const DEFAULT_WATERMARK: Watermark = {
  text: 'CONFIDENTIAL', size: 64, opacity: 0.15, angle: 45, color: '#E5283C', tiled: false,
};
export const DEFAULT_NUMBERING: PageNumbering = {
  format: '{n} / {total}', position: 'bc', size: 10, start: 1, skipFirst: false, color: '#374151',
};
const MARGIN = 28;

export function numberLabel(n: PageNumbering, index: number, count: number): string | null {
  if (n.skipFirst && index === 0) return null;
  const offset = n.skipFirst ? 1 : 0;
  return n.format
    .replaceAll('{n}', String(n.start + index - offset))
    .replaceAll('{total}', String(n.start + count - 1 - offset));
}

/** Text anchor in display points, y down. */
export function numberAnchor(pos: NumberPosition, w: number, h: number, size: number): { x: number; y: number; align: 0 | 0.5 | 1 } {
  const align = pos[1] === 'l' ? 0 : pos[1] === 'c' ? 0.5 : 1;
  return { x: align === 0 ? MARGIN : align === 1 ? w - MARGIN : w / 2, y: pos[0] === 't' ? MARGIN + size * 0.7 : h - MARGIN, align };
}

/** Watermark centres in display points. */
export function watermarkCentres(wm: Watermark, w: number, h: number): { x: number; y: number }[] {
  if (!wm.tiled) return [{ x: w / 2, y: h / 2 }];
  const stepX = Math.max(140, wm.text.length * wm.size * 0.75);
  const stepY = Math.max(110, wm.size * 3.2);
  const out = [];
  for (let row = 0, y = stepY / 2; y < h + stepY / 2; y += stepY, row++) {
    for (let x = row % 2 ? 0 : stepX / 2; x < w + stepX / 2; x += stepX) out.push({ x, y });
  }
  return out;
}
