import type { PageDescriptor, PdfRect, TextLine, InlineTextEdit } from '../types/pdf';
import { displaySize, mapRect, pageRotation, pdfToDisplay, visualSize } from './coordinates';
import { newId } from '../store/documentStore';
import { ensureScreenFonts, screenMeasure } from './fontEngine';
import { fitText, LINE_HEIGHT, type Measure } from './textLayout';

const hex = (r: number, g: number, b: number) => `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
const DARK_LUMINANCE = 40;
const median = (v: number[]) => v.sort((a, b) => a - b)[v.length >> 1] ?? 255;

/**
 * Background = median of a 2px frame just outside the text. Dark pixels in the frame are rules and neighbouring letters,
 * so they only count when the whole frame is dark. Ink = the pixels inside that differ most from it.
 * `box` is in pixels of `img`.
 */
export function sampleColors(img: ImageData, box: PdfRect): { bg: string; ink: string } {
  const { width, height, data } = img;
  const x0 = Math.max(0, Math.floor(box.x));
  const y0 = Math.max(0, Math.floor(box.y));
  const x1 = Math.min(width, Math.ceil(box.x + box.width));
  const y1 = Math.min(height, Math.ceil(box.y + box.height));
  const light: number[] = [];
  const dark: number[] = [];
  const at = (x: number, y: number) => (y * width + x) * 4;
  for (let y = Math.max(0, y0 - 2); y < Math.min(height, y1 + 2); y++) {
    for (let x = Math.max(0, x0 - 2); x < Math.min(width, x1 + 2); x++) {
      if (x >= x0 && x < x1 && y >= y0 && y < y1) continue;
      const i = at(x, y);
      (data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114 < DARK_LUMINANCE ? dark : light).push(i);
    }
  }
  // A frame that is mostly dark is a dark background, not a few stray lines.
  const frame = light.length * 4 >= dark.length ? light : dark;
  const bg = [0, 1, 2].map((c) => median(frame.map((i) => data[i + c])));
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

/**
 * Re-wraps the text into its box. The box grows downward until the page ends, then the font shrinks.
 * With autoExpandHeight off the box stays as it is and only the font gives way.
 */
export function layoutText(o: InlineTextEdit, page: PageDescriptor, measure: Measure): InlineTextEdit {
  const { w, h } = visualSize(o.rect, o.rot);
  const oneLine = o.fontSizePt * o.lineHeightMultiplier;
  const top = mapRect(pdfToDisplay(page.view, o.rot), o.rect).y;
  const room = o.autoExpandHeight ? Math.max(oneLine, displaySize(page, o.rot).h - top - 4) : h;
  const fit = fitText(o.newText, { w, h: room }, o.fontSizePt, measure, o.lineHeightMultiplier);
  const rect = o.autoExpandHeight ? resizeVisualHeight(o.rect, o.rot, Math.max(fit.height, oneLine)) : o.rect;
  return { ...o, lines: fit.lines, fittedSizePt: fit.size, rect };
}

/** Changes the height as read, keeping the top edge in place. */
function resizeVisualHeight(r: PdfRect, rot: InlineTextEdit['rot'], h: number): PdfRect {
  switch (rot) {
    case 0: return { ...r, y: r.y + r.height - h, height: h };
    case 90: return { ...r, width: h };
    case 180: return { ...r, height: h };
    case 270: return { ...r, x: r.x + r.width - h, width: h };
  }
}

export async function relayout(o: InlineTextEdit, page: PageDescriptor): Promise<InlineTextEdit> {
  await ensureScreenFonts(o.newText, o.fontFamily);
  return layoutText(o, page, screenMeasure(o));
}

/** Starts an edit of existing text: covers the original line and offers room up to the page margin. */
export function editLine(page: PageDescriptor, line: TextLine, colors: { bg: string; ink: string }): Promise<InlineTextEdit> {
  const { rot, rect } = line;
  const shown = mapRect(pdfToDisplay(page.view, rot), rect);
  const visualW = visualSize(rect, rot).w;
  const extra = Math.max(0, displaySize(page, rot).w - 36 - (shown.x + visualW));
  const wide: PdfRect =
    rot === 0 ? { ...rect, width: rect.width + extra }
    : rot === 90 ? { ...rect, height: rect.height + extra }
    : rot === 180 ? { ...rect, x: rect.x - extra, width: rect.width + extra }
    : { ...rect, y: rect.y - extra, height: rect.height + extra };
  const pad = 1;
  return relayout({
    id: newId(), pageId: page.id, rect: wide, rot, originalText: line.text, newText: line.text, isNewBlock: false,
    fontFamily: line.fontFamily, bold: line.bold, italic: line.italic, fontSizePt: Math.round(line.size * 10) / 10, fittedSizePt: line.size,
    lines: [line.text], lineHeightMultiplier: LINE_HEIGHT, autoExpandHeight: true, textColorHex: colors.ink, sampledBgHex: colors.bg,
    coverRect: { x: rect.x - pad, y: rect.y - pad, width: rect.width + pad * 2, height: rect.height + pad * 2 },
  }, page);
}

export function newText(page: PageDescriptor, at: { x: number; y: number }): Promise<InlineTextEdit> {
  const rot = pageRotation(page);
  const shown = mapRect(pdfToDisplay(page.view, rot), { ...at, width: 0, height: 0 });
  const w = Math.max(60, Math.min(260, displaySize(page, rot).w - shown.x - 18));
  const h = 14 * LINE_HEIGHT;
  const rect: PdfRect =
    rot === 0 ? { x: at.x, y: at.y - h, width: w, height: h }
    : rot === 90 ? { x: at.x, y: at.y, width: h, height: w }
    : rot === 180 ? { x: at.x - w, y: at.y, width: w, height: h }
    : { x: at.x - h, y: at.y - w, width: h, height: w };
  return relayout({
    id: newId(), pageId: page.id, rect, rot, originalText: '', newText: 'New text', isNewBlock: true,
    fontFamily: 'Helvetica', bold: false, italic: false, fontSizePt: 14, fittedSizePt: 14,
    lines: [], lineHeightMultiplier: LINE_HEIGHT, autoExpandHeight: true, textColorHex: '#111827', sampledBgHex: '#FFFFFF',
  }, page);
}
