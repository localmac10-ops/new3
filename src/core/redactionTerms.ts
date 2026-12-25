/**
 * What to look for after a redaction. The text under a mark is searched for three ways: as whole lines,
 * as runs of neighbouring words and as single telling words. A bookmark rarely repeats a whole marked line,
 * but it often repeats the name inside it.
 */

/**
 * Words that say nothing about a person or a case. Searching for them would flag every page and every bookmark.
 * Three-letter entries matter only for capitalised words, see `isTelling`.
 */
const STOP = new Set((
  'about above after again also been before being below between both could does done down each even ever every from have '
  + 'having here into just like made make many more most much must only onto other over same shall should some such than '
  + 'that their them then there these they this those through under until upon very were what when where which while will '
  + 'with within without would your yours '
  // Labels printed on every form and letter.
  + 'page date name number address phone email total amount dear regards section chapter '
  + 'the and for but not you our any all has had was are can may its his her she him who how why yes one two new see per via '
  + 'due out off now did get got let use own too nor yet day sir mrs inc ltd pvt dob pan tel fax ref mob sub '
  + 'jan feb mar apr jun jul aug sep oct nov dec mon tue wed thu fri sat sun'
).split(' '));

const WORD_CHAR = /[\p{L}\p{N}]/u;
const EDGES = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu;

/** One spelling for comparing: composed characters, single spaces, lower case. */
export const clean = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
const length = (s: string) => [...s].length;

/**
 * Is a single word worth searching for on its own? `word` keeps its capitals and has no punctuation around it.
 * - With a digit, from 4 characters: dates, amounts, account and ID numbers ("1980", "01/02/1980"). "12" is everywhere.
 * - Letters only, from 4 characters, unless it is a stop word ("Smith", "Pune", not "with").
 * - 3 letters only when capitalised: "Roy", "Lee" and "Kim" are names, "the" and "per" are not.
 */
export function isTelling(word: string): boolean {
  const w = word.toLowerCase();
  if (/\p{N}/u.test(w)) return length(w) >= 4;
  if (STOP.has(w)) return false;
  return length(w) >= 4 || (length(w) === 3 && /^\p{Lu}/u.test(word));
}

interface Line {
  /** Cleaned, without punctuation at either end. */
  text: string;
  words: { start: number; end: number; telling: boolean }[];
}

export interface Needles {
  lines: Line[];
  /** Numbers of 6 digits or more, shown as marked and with their spaces, dots and dashes removed. */
  numbers: { shown: string; digits: string }[];
}

/** `texts` are the texts under the marks, one line of the page per line. */
export function needlesOf(texts: string[]): Needles {
  const lines = new Map<string, Line>();
  const numbers = new Map<string, string>();
  for (const raw of texts.flatMap((t) => t.split(/[\r\n]+/))) {
    const spaced = raw.normalize('NFKC').replace(/\s+/g, ' ').trim().replace(EDGES, '');
    const text = spaced.toLowerCase();
    // Lower case changes the length of a few letters (İ); offsets below must hold in both spellings.
    if (text.length !== spaced.length) continue;
    const words: Line['words'] = [];
    for (const m of spaced.matchAll(/\S+/g)) {
      const word = m[0].replace(EDGES, '');
      const start = m.index + m[0].indexOf(word);
      if (word) words.push({ start, end: start + word.length, telling: isTelling(word) });
    }
    // A line of one word is searchable only if that word is; a longer line is specific enough as a whole.
    if (words.length > 1 ? text.length >= 4 : words[0]?.telling) lines.set(text, { text, words });
    for (const m of text.matchAll(/\d(?:[\s().\/-]*\d){5,}/g)) numbers.set(m[0].replace(/\D/g, ''), m[0]);
  }
  return { lines: [...lines.values()], numbers: [...numbers].map(([digits, shown]) => ({ digits, shown })) };
}

export const isEmpty = (n: Needles) => n.lines.length === 0 && n.numbers.length === 0;

/** `needle` inside `hay`, not as a part of a longer word or number. */
function standsAlone(hay: string, needle: string): boolean {
  const [first, last] = [WORD_CHAR.test(needle[0]), WORD_CHAR.test(needle[needle.length - 1])];
  for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + 1)) {
    const before = hay[i - 1];
    const after = hay[i + needle.length];
    if (!(first && before && WORD_CHAR.test(before)) && !(last && after && WORD_CHAR.test(after))) return true;
  }
  return false;
}

const squeezed = (s: string) => s.replace(/(?<=\d)[\s().\/-]+(?=\d)/g, '');

/**
 * The redacted text that `hay` (cleaned) repeats, as the longest runs of words. Empty if it repeats nothing.
 * A whole line or a run of words must stand alone. So must a short word ("roy" is not in "destroy"); a word of
 * 5 characters or more counts anywhere ("smith" in "johnsmith_scan"). A run needs at least one telling word.
 */
export function repeatsIn(n: Needles, hay: string): string[] {
  const found = new Set<string>();
  for (const { text, words } of n.lines) {
    if (words.length > 1 && standsAlone(hay, text)) {
      found.add(text);
      continue;
    }
    for (let i = 0; i < words.length; i++) {
      let best = -1;
      for (let j = i; j < words.length; j++) {
        const piece = text.slice(words[i].start, words[j].end);
        const there = i === j && words[i].telling && length(piece) >= 5 ? hay.includes(piece) : standsAlone(hay, piece);
        if (!there) break;
        if (words.slice(i, j + 1).some((w) => w.telling)) best = j;
      }
      if (best >= 0) {
        found.add(text.slice(words[i].start, words[best].end));
        i = best;
      }
    }
  }
  const digits = n.numbers.length ? squeezed(hay) : '';
  for (const num of n.numbers) {
    if (digits.includes(num.digits) && ![...found].some((f) => squeezed(f).includes(num.digits))) found.add(num.shown);
  }
  return [...found];
}

export const repeats = (n: Needles, s: string) => !isEmpty(n) && repeatsIn(n, clean(s)).length > 0;
