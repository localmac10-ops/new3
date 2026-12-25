import type { DocContent, PageDescriptor, PdfRect, TextLine } from '../types/pdf';
import { contains, mapRect, pageRotation, pdfToDisplay } from './coordinates';
import { livePages } from './docContent';
import { makeFinder, type TextRange } from './findText';
import type { Glyph } from './glyphs';
import { getGlyphs, getPdfPage, getTextLines } from './pdfLoader';
import { findMatches } from './redactionMarks';
import { docStore } from '../store/documentStore';
import { findStore, NO_RESULTS, type FindHit } from '../store/findStore';
import { uiStore } from '../store/uiStore';

/** The text a page shows: its own lines, and what was typed over them or added with the Edit tool. */
export interface PageText {
  /** Lines of the PDF that are still to be seen. A rewritten line is not: its rewrite stands in `blocks`. */
  lines: TextLine[];
  blocks: { text: string; rect: PdfRect }[];
}

const centre = (r: PdfRect) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });

/** Reads a page with the extractor that search-and-redact uses. Text that OCR added to a scan is ordinary text to it. */
export async function readPageText(page: PageDescriptor, content: DocContent): Promise<PageText> {
  const edits = content.textEdits.filter((t) => t.pageId === page.id);
  const covers = edits.flatMap((t) => t.coverRect ?? []);
  const lines = (await getTextLines(page)).filter((l) => !covers.some((c) => contains(c, centre(l.rect))));
  return { lines, blocks: edits.filter((t) => t.newText.trim()).map((t) => ({ text: t.newText, rect: t.rect })) };
}

/** A page's text for the clipboard: one line of the page per line, as the page lists them. Empty when there is none. */
export async function pageTextToCopy(page: PageDescriptor, content: DocContent): Promise<string> {
  const { lines, blocks } = await readPageText(page, content);
  return [...lines.map((l) => l.text), ...blocks.map((b) => b.text)].join('\n').normalize('NFC').trim();
}

/** The part of a line between two of its characters, as if every character were equally wide. */
function partOf(line: TextLine, { start, end }: TextRange): PdfRect {
  const n = line.text.length || 1;
  const [a, b] = [start / n, end / n];
  const { x, y, width: w, height: h } = line.rect;
  switch (line.rot) {
    case 0: return { x: x + w * a, y, width: w * (b - a), height: h };
    case 90: return { x, y: y + h * a, width: w, height: h * (b - a) };
    case 180: return { x: x + w * (1 - b), y, width: w * (b - a), height: h };
    case 270: return { x, y: y + h * (1 - b), width: w, height: h * (b - a) };
  }
}

function hitsOnPage(page: PageDescriptor, text: PageText, find: (text: string) => TextRange[]): FindHit[] {
  const hits: FindHit[] = [];
  for (const line of text.lines) {
    for (const r of find(line.text)) hits.push({ pageId: page.id, rect: partOf(line, r), line, start: r.start, end: r.end });
  }
  for (const block of text.blocks) {
    if (find(block.text).length) hits.push({ pageId: page.id, rect: block.rect, start: 0, end: block.text.length });
  }
  // From the top of the page down, as it is shown, and along each line.
  const shown = pdfToDisplay(page.view, pageRotation(page));
  const at = new Map(hits.map((h) => [h, mapRect(shown, h.rect)]));
  return hits.sort((p, q) => {
    const [a, b] = [at.get(p) as PdfRect, at.get(q) as PdfRect];
    return Math.abs(a.y - b.y) > Math.min(a.height, b.height) / 2 ? a.y - b.y : a.x - b.x;
  });
}

/**
 * A pattern for exactly one stretch of a text. `findMatches` locates what a pattern matches among the drawn letters;
 * here the place is known already, so the pattern only says "the characters from `start` to `end`".
 */
const stretch = ({ start, end }: TextRange) => new RegExp(`(?<=^[\\s\\S]{${start}})[\\s\\S]{${end - start}}`, 'g');

/** Every drawn letter of a page. Costs a walk through the page's drawing, so it is for pages on screen that have hits. */
export async function pageGlyphs(page: PageDescriptor): Promise<Glyph[]> {
  const glyphs = await getGlyphs(page);
  // The walk loaded the page's pictures too. They are not needed here.
  void getPdfPage(page).then((p) => p.cleanup(), () => undefined);
  return glyphs;
}

/** A hit around its drawn letters. */
export function exactRect(hit: FindHit, glyphs: Glyph[]): PdfRect {
  const found = hit.line && findMatches([hit.line], glyphs, stretch(hit))[0];
  // Letters that cannot be located would mark the whole line. The rough place is closer.
  if (!hit.line || !found || found.rect === hit.line.rect) return hit.rect;
  // The box is cut generously, for covering text for good. A mark sits close to its letters.
  const { rect } = found;
  const cut = hit.line.size * 0.07;
  return hit.line.rot % 180 === 0
    ? { ...rect, x: rect.x + cut, width: Math.max(1, rect.width - 2 * cut) }
    : { ...rect, y: rect.y + cut, height: Math.max(1, rect.height - 2 * cut) };
}

/** Brings a hit into view. Its page need not be drawn yet: pages keep their place and size while they wait. */
export function showHit(hit: FindHit): void {
  const pages = livePages(docStore.get().content ?? { pages: [] });
  const index = pages.findIndex((p) => p.id === hit.pageId);
  if (index < 0) return;
  const spot = mapRect(pdfToDisplay(pages[index].view, pageRotation(pages[index])), hit.rect);
  uiStore.set({ scrollTo: { page: index, at: Date.now(), spot } });
}

/** Moves to the next or previous hit, around the ends. */
export function stepFind(by: 1 | -1): void {
  const { hits, current } = findStore.get();
  if (!hits.length) return;
  const next = (Math.max(current, by > 0 ? -1 : 0) + by + hits.length) % hits.length;
  findStore.set({ current: next });
  showHit(hits[next]);
}

/** Text of pages already read for this bar, so that typing one more letter does not read a long document again. */
const read = new Map<string, Promise<PageText>>();
let reading: DocContent | null = null;
let run = 0;

/** Ends the running search and lets go of what was read. */
export function stopFind(): void {
  run++;
  read.clear();
  reading = null;
}

const sameHit = (a: FindHit, b: FindHit) =>
  a.pageId === b.pageId && a.start === b.start && a.end === b.end && Math.abs(a.rect.x - b.rect.x) < 0.5 && Math.abs(a.rect.y - b.rect.y) < 0.5;
const pause = () => new Promise<void>((done) => setTimeout(done));

/**
 * Searches the open document page by page, from the page in view to the end and then from the start, and publishes
 * hits as they come. A later call, or `stopFind`, ends it. `moveTo`: scroll to the first hit; false when the document
 * changed under an open bar, where the reader stays put and keeps the hit they were at if it is still there.
 */
export async function runFind(query: string, moveTo: boolean): Promise<void> {
  const mine = ++run;
  // Overtaken by a newer search, or the bar was closed meanwhile.
  const stale = () => mine !== run || !findStore.get().open;
  const content = docStore.get().content;
  const find = makeFinder(query);
  if (!content || !find) return findStore.set(NO_RESULTS);
  if (reading !== content) read.clear();
  reading = content;
  const pages = livePages(content);
  const before = findStore.get();
  const kept = moveTo ? undefined : before.hits[before.current];
  const keptAt = kept ? pages.findIndex((p) => p.id === kept.pageId) : -1;
  const first = keptAt >= 0 ? keptAt : Math.max(0, Math.min(uiStore.get().currentPage, pages.length - 1));
  // Hits of pages before the starting page, and from it on. Together they are in document order.
  const head: FindHit[][] = [];
  const tail: FindHit[][] = [];
  let current: FindHit | undefined;
  let [pagesWithoutText, pagesFailed, done] = [0, 0, 0];
  const publish = (searching: boolean) => {
    const hits = [...head, ...tail].flat();
    findStore.set({ hits, answers: query, current: current ? hits.indexOf(current) : -1, searching, pagesDone: done, pagesTotal: pages.length, pagesWithoutText, pagesFailed });
  };
  // What the last search found stays until this one has something to show, so the marks do not flicker with every letter typed.
  findStore.set({ searching: true, pagesDone: 0, pagesTotal: pages.length });
  let shown = performance.now();
  let breath = shown;
  for (let n = 0; n < pages.length; n++) {
    const index = (first + n) % pages.length;
    const page = pages[index];
    const key = `${page.id}:${page.sourceDocId}:${page.sourcePageIndex}`;
    let job = read.get(key);
    if (!job) read.set(key, (job = readPageText(page, content)));
    let found: FindHit[] = [];
    try {
      const text = await job;
      if (stale()) return;
      if (!text.lines.length && !text.blocks.length) pagesWithoutText++;
      found = hitsOnPage(page, text, find);
    } catch (err) {
      if (stale()) return;
      console.warn(err);
      read.delete(key);
      pagesFailed++;
    }
    done++;
    if (found.length) (index >= first ? tail : head).push(found);
    let move = false;
    if (found.length && !current) {
      current = (kept && found.find((h) => sameHit(h, kept))) || found[0];
      move = moveTo;
    }
    // Hits show at once. Without any, the count on screen moves a few times a second.
    if (found.length || performance.now() - shown > 150) {
      publish(true);
      if (move && current) showHit(current);
      shown = performance.now();
    }
    // Pages read before come back without a wait. The screen still has to draw and take a tap in between.
    if (found.length || performance.now() - breath > 16) {
      await pause();
      if (stale()) return;
      breath = performance.now();
    }
  }
  publish(false);
}
