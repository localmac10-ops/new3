import type { PageRef, Rect, TextLine, TextObject } from '../types/pdf';
import { displaySize, mapRect, pageRotation, pdfToDisplay, visualSize } from '../core/coordinates';
import { newId } from '../store/documentStore';
import { ensureScreenFonts, screenMeasure } from './fontEngine';
import { fitText, LINE_HEIGHT, type Measure } from './textLayout';

const hex = (r: number, g: number, b: number) => `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
const median = (v: number[]) => v.sort((a, b) => a - b)[v.length >> 1] ?? 255;

/**
 * Background = median of a 2px frame just outside the text. Ink = the pixels inside that differ most from it.
 * `box` is in pixels of `img`.
 */
export function sampleColors(img: ImageData, box: { x: number; y: number; w: number; h: number }): { bg: string; ink: string } {
  const { width, height, data } = img;
  const x0 = Math.max(0, Math.floor(box.x));
  const y0 = Math.max(0, Math.floor(box.y));
  const x1 = Math.min(width, Math.ceil(box.x + box.w));
  const y1 = Math.min(height, Math.ceil(box.y + box.h));
  const rgb: [number[], number[], number[]] = [[], [], []];
  const at = (x: number, y: number) => (y * width + x) * 4;
  for (let y = Math.max(0, y0 - 2); y < Math.min(height, y1 + 2); y++) {
    for (let x = Math.max(0, x0 - 2); x < Math.min(width, x1 + 2); x++) {
      if (x >= x0 && x < x1 && y >= y0 && y < y1) continue;
      const i = at(x, y);
      for (let c = 0; c < 3; c++) rgb[c].push(data[i + c]);
    }
  }
  const bg = rgb.map(median);
  let far = 0;
  const distance = (i: number) => Math.abs(data[i] - bg[0]) + Math.abs(data[i + 1] - bg[1]) + Math.abs(data[i + 2] - bg[2]);
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) far = Math.max(far, distance(at(x, y)));
  const sum = [0, 0, 0];
  let n = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = at(x, y);
      if (far > 40 && distance(i) >= far * 0.85) {
        for (let c = 0; c < 3; c++) sum[c] += data[i + c];
        n++;
      }
    }
  }
  return { bg: hex(bg[0], bg[1], bg[2]), ink: n ? hex(sum[0] / n, sum[1] / n, sum[2] / n) : '#111827' };
}

/** Re-wraps the text into its box. The box grows downward until the page ends, then the font shrinks. */
export function layoutText(o: TextObject, page: PageRef, measure: Measure): TextObject {
  const { w } = visualSize(o.rect, o.rot);
  const m = pdfToDisplay(page.view, o.rot);
  const shown = mapRect(m, o.rect);
  const room = Math.max(o.wantedSize * LINE_HEIGHT, displaySize(page.view, o.rot).h - shown.y - 4);
  const fit = fitText(o.text, { w, h: room }, o.wantedSize, measure);
  const height = Math.max(fit.height, o.wantedSize * LINE_HEIGHT);
  return { ...o, lines: fit.lines, size: fit.size, rect: resizeVisualHeight(o.rect, o.rot, height) };
}

/** Changes the height as read, keeping the top edge in place. */
function resizeVisualHeight(r: Rect, rot: TextObject['rot'], h: number): Rect {
  switch (rot) {
    case 0: return { ...r, y: r.y + r.h - h, h };
    case 90: return { ...r, w: h };
    case 180: return { ...r, h };
    case 270: return { ...r, x: r.x + r.w - h, w: h };
  }
}

export async function relayout(o: TextObject, page: PageRef): Promise<TextObject> {
  await ensureScreenFonts(o.text);
  return layoutText(o, page, screenMeasure(o));
}

/** Starts an edit of existing text: covers the original line and offers room up to the page margin. */
export function editLine(page: PageRef, line: TextLine, colors: { bg: string; ink: string }): Promise<TextObject> {
  const { rot, rect } = line;
  const shown = mapRect(pdfToDisplay(page.view, rot), rect);
  const visualW = visualSize(rect, rot).w;
  const extra = Math.max(0, displaySize(page.view, rot).w - 36 - (shown.x + visualW));
  const wide: Rect =
    rot === 0 ? { ...rect, w: rect.w + extra }
    : rot === 90 ? { ...rect, h: rect.h + extra }
    : rot === 180 ? { ...rect, x: rect.x - extra, w: rect.w + extra }
    : { ...rect, y: rect.y - extra, h: rect.h + extra };
  const pad = 1;
  return relayout({
    id: newId(), pageId: page.id, kind: 'text', rect: wide, rot, text: line.text, lines: [line.text],
    size: line.size, wantedSize: Math.round(line.size * 10) / 10, font: line.font, bold: line.bold, italic: line.italic, color: colors.ink,
    cover: { rect: { x: rect.x - pad, y: rect.y - pad, w: rect.w + pad * 2, h: rect.h + pad * 2 }, color: colors.bg, original: line.text },
  }, page);
}

export function newText(page: PageRef, at: { x: number; y: number }): Promise<TextObject> {
  const rot = pageRotation(page);
  const shown = mapRect(pdfToDisplay(page.view, rot), { ...at, w: 0, h: 0 });
  const w = Math.max(60, Math.min(260, displaySize(page.view, rot).w - shown.x - 18));
  const h = 14 * LINE_HEIGHT;
  const rect: Rect =
    rot === 0 ? { x: at.x, y: at.y - h, w, h }
    : rot === 90 ? { x: at.x, y: at.y, w: h, h: w }
    : rot === 180 ? { x: at.x - w, y: at.y, w, h }
    : { x: at.x - h, y: at.y - w, w: h, h: w };
  return relayout({
    id: newId(), pageId: page.id, kind: 'text', rect, rot, text: 'New text', lines: [], size: 14, wantedSize: 14,
    font: 'sans', bold: false, italic: false, color: '#111827', cover: null,
  }, page);
}
