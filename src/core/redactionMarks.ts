import type { PageDescriptor, PdfRect, RedactionBox, TextLine } from '../types/pdf';
import { contains, intersects, pageRotation, type Point } from './coordinates';
import type { Glyph } from './glyphs';
import { newId } from '../store/documentStore';

/** Marks grow by this many points on every side, so that no letter edge survives. */
export const BLEED_PT = 1.5;

/** Words whose middle lies under a mark. */
export function textUnder(lines: TextLine[], glyphs: Glyph[], rect: PdfRect): string {
  const near = lines.filter((l) => intersects(l.rect, rect));
  return findMatches(near, glyphs, /\S+/g)
    .filter(({ rect: r }) => contains(rect, { x: r.x + r.width / 2, y: r.y + r.height / 2 }))
    .map((m) => m.text).join(' ');
}

/** `label` says how the mark came about. `matchedText` is what the audit looks for afterwards. */
export function makeMark(page: PageDescriptor, rect: PdfRect, matchedText: string, label: string, fillColor: RedactionBox['fillColor']): RedactionBox {
  return { id: newId(), pageId: page.id, rot: pageRotation(page), rect, fillColor, label, matchedText: matchedText || undefined };
}

/* ---------- Finding things to redact ---------- */

export const PATTERNS = {
  email: { label: 'Email addresses', re: /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g },
  // Indian and most national forms, then dotted ones (415.555.2671), then any international number (+33 1 42 68 53 00).
  phone: { label: 'Phone numbers', re: /(?<![\w.])(?:(?=\+?(?:[ ()-]{0,2}\d){10})(?:\+?\d{1,3}[ -]?)?(?:\(?\d{2,5}\)?[ -]?)?\d{3,5}[ -]?\d{3,5}(?!\w)|\d{3}\.\d{3}\.\d{4}(?![\w.])|(?=\+(?:[ .()-]{0,2}\d){8,15}(?!\d))\+\d{1,3}(?:[ .()-]{0,2}\d{1,4}){2,6}(?!\w))/g },
  card: { label: 'Card numbers', re: /(?<!\d)(?:\d{4}[ -]?){3}\d{1,7}(?!\d)/g },
  aadhaar: { label: '12-digit ID / Aadhaar', re: /\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/g },
  pan: { label: 'PAN (India)', re: /\b[A-Z]{5}\d{4}[A-Z]\b/g },
  // The sign may stand before or after the amount.
  currency: { label: 'Amounts of money', re: /(?:[₹$€£]|\b(?:Rs\.?|INR|USD|EUR|GBP))\s?\d+(?:[.,]\d+)*(?:\s?(?:lakhs?|crores?|cr|million|billion|[mb]n|k)\b)?(?:\/-)?|(?<![\d.,])\d+(?:[.,]\d+| \d{3}(?!\d))*\s?[₹€£]/gi },
} as const;
export type PatternKey = keyof typeof PATTERNS;

export function literalPattern(query: string): RegExp {
  return new RegExp(query.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'), 'giu');
}

const bare = (s: string) => s.normalize('NFKC').replace(/\s+/g, '');

/** Box around drawn characters, a little larger than the letters so that no edge stays visible. */
function boxAround(glyphs: Glyph[]): PdfRect {
  const points = glyphs.flatMap(({ from, to, size }) => {
    const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
    const along = { x: ((to.x - from.x) / length) * size, y: ((to.y - from.y) / length) * size };
    const at = (p: Point, a: number, up: number) => ({ x: p.x + along.x * a - along.y * up, y: p.y + along.y * a + along.x * up });
    return [at(from, -0.1, -0.28), at(from, -0.1, 0.92), at(to, 0.1, -0.28), at(to, 0.1, 0.92)];
  });
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const [x, y] = [Math.min(...xs), Math.min(...ys)];
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

/** Areas of a page matching a pattern. If the letters of a match cannot be located, its whole line is covered. */
export function findMatches(lines: TextLine[], glyphs: Glyph[], re: RegExp): { rect: PdfRect; text: string }[] {
  const out: { rect: PdfRect; text: string }[] = [];
  for (const line of lines) {
    const matches = [...line.text.matchAll(re)].filter((m) => m[0].trim());
    if (!matches.length) continue;
    // Every character of the line's drawn text, with the glyph that produced it.
    const drawn = glyphs
      .filter((g) => contains(line.rect, { x: (g.from.x + g.to.x) / 2, y: (g.from.y + g.to.y) / 2 }, 1))
      .flatMap((g) => [...bare(g.text)].map((ch) => ({ ch, g })));
    const located = drawn.map((d) => d.ch).join('') === bare(line.text);
    for (const m of matches) {
      const start = [...bare(line.text.slice(0, m.index))].length;
      const end = start + [...bare(m[0])].length;
      out.push({ rect: located ? boxAround(drawn.slice(start, end).map((d) => d.g)) : line.rect, text: m[0] });
    }
  }
  return out;
}
