import type { InlineTextEdit } from '../types/pdf';
import { visualSize } from './coordinates';

export type Measure = (text: string, size: number) => number;

export const LINE_HEIGHT = 1.2;
/** Distance from the top of a line to its baseline, in font sizes. */
export const BASELINE = 0.95;

/** Greedy word wrap. Words wider than the box break between characters. */
export function wrapText(text: string, maxWidth: number, size: number, measure: Measure): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const joined = line ? `${line} ${word}` : word;
      if (measure(joined, size) <= maxWidth) {
        line = joined;
        continue;
      }
      if (line) lines.push(line);
      line = word;
      while (measure(line, size) > maxWidth) {
        const chars = graphemes(line);
        if (chars.length < 2) break;
        let n = chars.length - 1;
        while (n > 1 && measure(chars.slice(0, n).join(''), size) > maxWidth) n--;
        lines.push(chars.slice(0, n).join(''));
        line = chars.slice(n).join('');
      }
    }
    lines.push(line);
  }
  return lines;
}

/** Keeps combining marks (Devanagari vowel signs, accents) with their base letter. */
function graphemes(s: string): string[] {
  return s.match(/\P{M}\p{M}*/gu) ?? [...s];
}

export interface FitResult {
  lines: string[];
  size: number;
  height: number;
  /** Text still does not fit at the smallest size. */
  overflow: boolean;
}

/** Text is never shrunk below this. Text that was smaller to begin with keeps its size. */
export const MIN_FONT_PT = 7;

/** Wraps, then shrinks the font until the lines fit the box height. */
export function fitText(
  text: string,
  box: { w: number; h: number },
  wantedSize: number,
  measure: Measure,
  lineHeight = LINE_HEIGHT,
  minSize = MIN_FONT_PT,
): FitResult {
  let size = wantedSize;
  for (;;) {
    const lines = wrapText(text, box.w, size, measure);
    const height = lines.length * size * lineHeight;
    // Half a point of slack absorbs rounding in measured boxes.
    if (height <= box.h + 0.5) return { lines, size, height, overflow: false };
    if (size <= minSize) return { lines, size, height, overflow: true };
    size = Math.max(minSize, size - Math.max(0.25, size * 0.04));
  }
}

/** Even the smallest font leaves lines outside the box. */
export const overflows = (o: InlineTextEdit) =>
  o.lines.length * o.fittedSizePt * o.lineHeightMultiplier > visualSize(o.rect, o.rot).h + 0.5;
