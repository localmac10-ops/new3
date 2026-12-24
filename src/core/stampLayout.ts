import type { NumberPosition, StampConfig } from '../types/pdf';

const MARGIN = 28;

/** `{n}` is the page number, `{total}` the last number. Null where no number belongs. */
export function numberLabel(s: StampConfig, index: number, count: number): string | null {
  if (!hasNumbers(s) || (s.pageNumberSkipFirst && index === 0)) return null;
  const offset = s.pageNumberSkipFirst ? 1 : 0;
  return s.pageNumberFormat
    .replaceAll('{n}', String(s.pageNumberStart + index - offset))
    .replaceAll('{total}', String(s.pageNumberStart + count - 1 - offset));
}

export const hasNumbers = (s: StampConfig) => (s.pageNumberPosition ?? 'none') !== 'none';

/** Text anchor in display points, y down. */
export function numberAnchor(pos: NumberPosition, w: number, h: number, size: number): { x: number; y: number; align: 0.5 | 1 } {
  const align = pos === 'bottom-center' ? 0.5 : 1;
  return { x: align === 1 ? w - MARGIN : w / 2, y: pos === 'top-right' ? MARGIN + size * 0.7 : h - MARGIN, align };
}

/** Watermark centres in display points. */
export function watermarkCentres(s: StampConfig, w: number, h: number): { x: number; y: number }[] {
  if (!s.watermarkTiled) return [{ x: w / 2, y: h / 2 }];
  const stepX = Math.max(140, (s.watermarkText ?? '').length * s.watermarkSizePt * 0.75);
  const stepY = Math.max(110, s.watermarkSizePt * 3.2);
  const out = [];
  for (let row = 0, y = stepY / 2; y < h + stepY / 2; y += stepY, row++) {
    for (let x = row % 2 ? 0 : stepX / 2; x < w + stepX / 2; x += stepX) out.push({ x, y });
  }
  return out;
}
