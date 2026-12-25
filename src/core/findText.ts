/**
 * Finding text the way a reader means it. Capitals do not matter, a letter typed as one character or as a base
 * with its marks is the same letter, and so is a run of spaces of any width. This file knows nothing about PDFs.
 */

export interface TextRange {
  /** Offsets into the text as it was given, `end` not included. */
  start: number;
  end: number;
}

/** A letter with the marks that sit on it. Normalising piece by piece keeps the way back to the original text. */
const CLUSTER = /\P{M}\p{M}*|\p{M}+/gu;
/** Characters that take no room and carry no meaning for a search: soft hyphen, zero-width space and joiners, byte order mark. */
const UNSEEN = /[\u00AD\u200B-\u200D\u2060\uFEFF]/g;

/** One spelling for comparing. Decomposed, so that "é" as one character equals "e" with an accent, in Devanagari just the same. */
const fold = (s: string) => s.normalize('NFKD').toLowerCase().replace(UNSEEN, '');

/**
 * Everything of `text` that reads as `query`, from left to right and without overlaps. Empty for an empty query.
 * A place is given in the original text and always covers whole letters with their marks.
 */
export function findInText(text: string, query: string): TextRange[] {
  return makeFinder(query)?.(text) ?? [];
}

/** The same search prepared once, to run over many lines. Null when there is nothing to look for. */
export function makeFinder(query: string): ((text: string) => TextRange[]) | null {
  const needle = fold(query).replace(/\s+/g, ' ').trim();
  if (!needle) return null;
  return (text) => {
    // The folded text, and for each of its characters the piece of the original it came from.
    let hay = '';
    const from: number[] = [];
    const to: number[] = [];
    for (const m of text.matchAll(CLUSTER)) {
      const piece = /^\s+$/.test(m[0]) ? ' ' : fold(m[0]);
      // A run of spaces counts once.
      if (piece === ' ' && hay.endsWith(' ')) {
        to[to.length - 1] = m.index + m[0].length;
        continue;
      }
      for (let i = 0; i < piece.length; i++) {
        from.push(m.index);
        to.push(m.index + m[0].length);
      }
      hay += piece;
    }
    const out: TextRange[] = [];
    for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + needle.length)) {
      // Two finds inside one letter and its marks are one place.
      if (out.length === 0 || from[i] >= out[out.length - 1].end) out.push({ start: from[i], end: to[i + needle.length - 1] });
    }
    return out;
  };
}
