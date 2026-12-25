import type { FontFamily, PdfRect, Rotation, TextLine } from '../types/pdf';
import { normalizeRotation, unionRects } from './coordinates';

export interface RawTextItem {
  str: string;
  transform: number[];
  width: number;
  height: number;
  fontFamily: FontFamily;
  bold: boolean;
  italic: boolean;
}

/** What pdf.js can tell about a font. `name` is the PDF's own font name; it is only known when a document is opened with `fontExtraProperties`. */
export interface FontFacts {
  name?: string;
  /** Generic CSS family pdf.js falls back to: serif, sans-serif or monospace. */
  generic?: string;
  bold?: boolean;
  italic?: boolean;
  black?: boolean;
  serif?: boolean;
  mono?: boolean;
}

/**
 * The closest bundled family, and whether the font is a bold or slanted face.
 * Weight and slant come from the style part of the name ("Arial-BoldMT", "Calibri,BoldItalic", "ABCDEF+Lato-Black", "CMBX12"),
 * because PDF files rarely state them anywhere else. A family that merely contains such a word ("Blackadder-Regular") does not count.
 */
export function fontStyleOf(f: FontFacts): { fontFamily: FontFamily; bold: boolean; italic: boolean } {
  const name = (f.name ?? '').replace(/^[A-Z]{6}\+/, ''); // subset tag
  const cut = name.search(/[-,]/);
  const style = cut >= 0 ? name.slice(cut + 1) : name;
  const tex = /^(?:cm|ec|sf|lm)(bx|b)?(ti|sl)?\d/i.exec(name); // Computer Modern: CMBX12, CMTI10, CMBXTI10
  const bold = f.bold === true || f.black === true || /bold|black|heavy|demi/i.test(style) || !!tex?.[1];
  const italic = f.italic === true || /italic|oblique|ital$|slanted|kursiv/i.test(style) || /(?:^|[a-z])It$/.test(style) || !!tex?.[2];
  const mono = f.mono === true || f.generic === 'monospace' || /mono|courier|consol|typewriter/i.test(name);
  const serif = f.serif === true || f.generic === 'serif' || /times|georgia|garamond|roman|cambria|palatino|minion/i.test(name);
  return { fontFamily: mono ? 'Courier' : serif ? 'TimesRoman' : 'Helvetica', bold, italic };
}

const ASCENT = 0.82;
const DESCENT = 0.22;

/** Item box in PDF space for upright text in any of the four orientations. */
function itemRect(it: RawTextItem, size: number, rot: Rotation): PdfRect {
  const [x, y] = [it.transform[4], it.transform[5]];
  const up = size * ASCENT;
  const down = size * DESCENT;
  switch (rot) {
    case 0: return { x, y: y - down, width: it.width, height: up + down };
    case 90: return { x: x - up, y, width: up + down, height: it.width };
    case 180: return { x: x - it.width, y: y - up, width: it.width, height: up + down };
    case 270: return { x: x - down, y: y - it.width, width: up + down, height: it.width };
  }
}

/** Joins pdf.js text items into visual lines. Wide gaps (columns, table cells) split a line. */
export function buildLines(items: RawTextItem[]): TextLine[] {
  interface Draft extends TextLine {
    base: number;
    end: number;
    rects: PdfRect[];
  }
  const lines: Draft[] = [];
  for (const it of items) {
    const [a, b] = it.transform;
    const size = Math.hypot(it.transform[2], it.transform[3]) || Math.hypot(a, b);
    if (!size) continue;
    const rot = normalizeRotation((Math.atan2(b, a) * 180) / Math.PI);
    const [x, y] = [it.transform[4], it.transform[5]];
    // Distance along the reading direction, and across it.
    const along = rot === 0 ? x : rot === 90 ? y : rot === 180 ? -x : -y;
    const base = rot === 0 ? y : rot === 90 ? -x : rot === 180 ? -y : x;
    const cur = lines[lines.length - 1];
    const joins =
      cur && cur.rot === rot && Math.abs(cur.base - base) < size * 0.35 &&
      along - cur.end < size * 1.2 && along - cur.end > -size * 0.6;
    if (it.str.trim() === '') {
      if (joins && !cur.text.endsWith(' ')) cur.text += ' ';
      continue;
    }
    if (joins) {
      if (along - cur.end > size * 0.18 && !cur.text.endsWith(' ') && !it.str.startsWith(' ')) cur.text += ' ';
      cur.text += it.str;
      cur.rects.push(itemRect(it, size, rot));
      cur.end = Math.max(cur.end, along + it.width);
      cur.base = base; // follows a slightly tilted line
      cur.size = Math.max(cur.size, size);
    } else {
      const rect = itemRect(it, size, rot);
      lines.push({
        text: it.str, rect, rects: [rect], rot, size, base, end: along + it.width,
        fontFamily: it.fontFamily, bold: it.bold, italic: it.italic,
      });
    }
  }
  return lines
    .filter((l) => l.text.trim() !== '')
    .map((l) => ({
      text: l.text.trimEnd(), rect: unionRects(l.rects), rot: l.rot, size: l.size,
      fontFamily: l.fontFamily, bold: l.bold, italic: l.italic,
    }));
}
