import {
  PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFPageLeaf, PDFPageTree, PDFRef, PDFStream, PDFString,
  type PDFContext, type PDFDocument, type PDFObject,
} from 'pdf-lib';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { AuditCheck, PageDescriptor, PdfRect, RedactionAuditResult, RedactionBox, ViewBox } from '../types/pdf';
import { mapRect, pdfToDisplay } from './coordinates';
import { disposeCanvas } from './canvasPool';
import { closePdfjs, canvasToBlob, getPdfPage, openWithPdfjs, renderPage } from './pdfLoader';
import { dropUnusedResources, forEachAnnot, loadPdf, N, reconcileForm, resourceKinds, savePdf, stripMetadata, UnreadableDrawing } from './pdfOps';
import { BLEED_PT } from './redactionMarks';
import { clean, isEmpty, needlesOf, repeats, repeatsIn, type Needles } from './redactionTerms';

export interface RedactionPlan {
  /** Marks by page index, in painting order. */
  marks: Map<number, RedactionBox[]>;
  /** Filled in by applyRedactions for the report: what it took out besides the marked pages. */
  removed?: Removed;
}

interface Removed {
  bookmarks: number;
  /** Named destinations: the targets that links and bookmarks jump to by name. */
  linkTargets: number;
  layerNames: number;
  pageLabels: boolean;
  /** Other catalog entries that held redacted text. */
  other: number;
}

/** All that stays of a redacted page. Anything else on it could carry what the marks cover. */
const PAGE_KEYS_KEPT = ['Type', 'Parent', 'Rotate', 'UserUnit'];
/** Catalog entries that can carry copies of page text, or run code. */
const CATALOG_KEYS = ['StructTreeRoot', 'MarkInfo', 'OpenAction', 'AA', 'Threads', 'SpiderInfo', 'Collection', 'AF', 'DSS', 'Perms'];
/** Catalog entries with a scrubber of their own, or without text. */
const CATALOG_KEYS_HANDLED = ['Type', 'Pages', 'AcroForm', 'Outlines', 'Names', 'Dests'];
/** Name trees that give pages a name. */
const PAGE_NAME_TREES = ['Pages', 'Templates'];

const planNeedles = (plan: RedactionPlan) => needlesOf([...plan.marks.values()].flat().flatMap((m) => m.matchedText ?? []));

/**
 * Pages with a mark whose content is unknown: a picture, a scan, or text too short or too common to search for.
 * Whatever names such a page is removed, because nobody can tell whether it repeats what the mark covers.
 */
function blindPages(plan: RedactionPlan): Set<number> {
  return new Set([...plan.marks].filter(([, marks]) => marks.some((m) => isEmpty(needlesOf([m.matchedText ?? ''])))).map(([i]) => i));
}

/** Turns a page into pixels and paints over the marked areas before encoding. Reports the DPI the device could really give. */
export async function burnPageImage(page: PageDescriptor, marks: RedactionBox[], dpi: number): Promise<{ jpeg: Uint8Array; dpi: number }> {
  // Render unrotated: the page keeps its own /Rotate entry.
  const { canvas, scale } = await renderPage(await getPdfPage(page), { scale: dpi / 72, rotation: 0 });
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('The browser is out of canvas memory. Lower the DPI and try again.');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    for (const m of marks) {
      ctx.fillStyle = m.fillColor;
      const d = mapRect(pdfToDisplay(page.view, 0), m.rect);
      const x = Math.floor((d.x - BLEED_PT) * scale);
      const y = Math.floor((d.y - BLEED_PT) * scale);
      ctx.fillRect(x, y, Math.ceil((d.x + d.width + BLEED_PT) * scale) - x, Math.ceil((d.y + d.height + BLEED_PT) * scale) - y);
    }
    const jpeg = new Uint8Array(await (await canvasToBlob(canvas, 'image/jpeg', 0.86)).arrayBuffer());
    return { jpeg, dpi: Math.round(scale * 72) };
  } finally {
    disposeCanvas(canvas);
  }
}

/**
 * The box each burned image shows. pdf.js rendered it, so pdf.js is asked: it clips the crop box to the media box
 * and falls back on either when one is missing or empty, and pdf-lib's own answer can differ.
 */
async function renderedBoxes(bytes: Uint8Array, pages: Iterable<number>): Promise<Map<number, ViewBox>> {
  const doc = await openWithPdfjs(bytes.slice());
  try {
    const boxes = new Map<number, ViewBox>();
    for (const index of pages) boxes.set(index, [...(await doc.getPage(index + 1)).view] as ViewBox);
    return boxes;
  } finally {
    await closePdfjs(doc);
  }
}

/** Replaces every marked page by its burned image and scrubs document-level leaks. */
export async function applyRedactions(bytes: Uint8Array, plan: RedactionPlan, burned: Map<number, Uint8Array>): Promise<Uint8Array<ArrayBuffer>> {
  const boxes = await renderedBoxes(bytes, plan.marks.keys());
  const doc = await loadPdf(bytes);
  const { context } = doc;
  const drawnWith = new Set<PDFDict>();
  for (const index of plan.marks.keys()) {
    const jpeg = burned.get(index);
    const box = boxes.get(index);
    if (!jpeg || !box) throw new Error(`Page ${index + 1} was not burned in.`);
    const page = doc.getPage(index);
    const node = page.node;
    for (const kind of resourceKinds(context, node.Resources())) drawnWith.add(kind);
    for (const key of node.keys()) if (!PAGE_KEYS_KEPT.includes(key.decodeText())) node.delete(key);
    // The page becomes exactly the box that was rendered, whatever boxes it had or inherited.
    const [x0, y0, x1, y1] = box;
    node.set(N('MediaBox'), context.obj([x0, y0, x1, y1]));
    node.set(N('CropBox'), context.obj([x0, y0, x1, y1]));
    // Shadow anything inherited, then rebuild the page from the image alone.
    node.set(N('Resources'), context.obj({}));
    node.set(N('Contents'), context.obj([]));
    page.drawImage(await doc.embedJpg(jpeg), { x: x0, y: y0, width: x1 - x0, height: y1 - y0 });
  }
  try {
    dropUnusedResources(doc, drawnWith, (i) => !plan.marks.has(i));
  } catch (err) {
    if (!(err instanceof UnreadableDrawing)) throw err;
    throw new Error('A page shares its pictures with a redacted page and is stored in a way Redline cannot read. Nothing was changed.');
  }
  const blind = new Set([...blindPages(plan)].map((i) => doc.getPage(i).ref));
  plan.removed = scrubCatalog(doc, planNeedles(plan), blind);
  stripMetadata(doc);
  reconcileForm(doc);
  return savePdf(doc);
}

/* ---------- Text outside the pages ---------- */

const textOf = (o: PDFObject | undefined): string | null => (o instanceof PDFString || o instanceof PDFHexString ? o.decodeText() : null);
const isPageNode = (o: PDFObject | undefined) =>
  o instanceof PDFPageLeaf || o instanceof PDFPageTree || (o instanceof PDFDict && (o.get(N('Type')) === N('Page') || o.get(N('Type')) === N('Pages')));

/** Everything reachable from `root` without entering a page. `skip` names dictionary entries not to follow. */
function reach(context: PDFContext, root: PDFObject | undefined, seen = new Set<PDFObject>(), skip: string[] = []): Set<PDFObject> {
  const todo = [root];
  while (todo.length) {
    const raw = todo.pop();
    const o = raw instanceof PDFRef ? context.lookup(raw) : raw;
    if (!o || seen.has(o) || isPageNode(o)) continue;
    seen.add(o);
    if (o instanceof PDFArray) for (const v of o.asArray()) todo.push(v);
    else if (o instanceof PDFDict || o instanceof PDFStream) {
      for (const [k, v] of (o instanceof PDFStream ? o.dict : o).entries()) if (!skip.includes(k.decodeText())) todo.push(v);
    }
  }
  return seen;
}

const stringsUnder = (context: PDFContext, root: PDFObject | undefined): string[] =>
  [...reach(context, root)].flatMap((o) => textOf(o) ?? []);

interface NamedDest {
  name: string;
  /** Page it jumps to, if it is a page of this file. */
  page: PDFRef | null;
}

function destPage(context: PDFContext, dest: PDFObject | undefined): PDFRef | null {
  let d = context.lookup(dest);
  if (d instanceof PDFDict) d = d.lookup(N('D'));
  const first = d instanceof PDFArray ? d.get(0) : undefined;
  return first instanceof PDFRef ? first : null;
}

/** The pairs of a name tree in order, read without trusting its shape. */
function nameTreePairs(context: PDFContext, root: PDFObject | undefined): [PDFObject, PDFObject][] {
  const pairs: [PDFObject, PDFObject][] = [];
  const seen = new Set<PDFObject>();
  const walk = (raw: PDFObject | undefined, depth: number): void => {
    const node = context.lookup(raw);
    if (!(node instanceof PDFDict) || seen.has(node) || depth > 50) return;
    seen.add(node);
    const names = node.lookupMaybe(N('Names'), PDFArray);
    for (let i = 0; names && i + 1 < names.size(); i += 2) pairs.push([names.get(i), names.get(i + 1)]);
    node.lookupMaybe(N('Kids'), PDFArray)?.asArray().forEach((k) => walk(k, depth + 1));
  };
  walk(root, 0);
  return pairs;
}

/** Named destinations of both kinds: the old /Dests dictionary and the /Names /Dests tree. */
function namedDests(doc: PDFDocument): { old: [PDFName, NamedDest][]; tree: [[PDFObject, PDFObject], NamedDest][] } {
  const { catalog, context } = doc;
  const old = catalog.lookupMaybe(N('Dests'), PDFDict)?.entries() ?? [];
  const tree = nameTreePairs(context, catalog.lookupMaybe(N('Names'), PDFDict)?.get(N('Dests')));
  return {
    old: old.map(([key, value]) => [key, { name: key.decodeText(), page: destPage(context, value) }]),
    tree: tree.map((pair) => [pair, { name: textOf(context.lookup(pair[0])) ?? '', page: destPage(context, pair[1]) }]),
  };
}

/** Where a bookmark or link jumps to: a page, and the name it goes by if it uses one. */
function target(context: PDFContext, holder: PDFDict, names: Map<string, PDFRef | null>): { name: string | null; page: PDFRef | null } {
  const action = holder.lookup(N('A'));
  const dest = context.lookup(action instanceof PDFDict && action.get(N('S')) === N('GoTo') ? action.get(N('D')) : holder.get(N('Dest')));
  const name = dest instanceof PDFName ? dest.decodeText() : textOf(dest);
  return name === null ? { name, page: destPage(context, dest) } : { name, page: names.get(name) ?? null };
}

interface Bookmark {
  ref: PDFRef;
  dict: PDFDict;
  kids: Bookmark[];
}

function readBookmarks(context: PDFContext, parent: PDFDict, seen: Set<PDFRef>, depth = 0): Bookmark[] {
  const list: Bookmark[] = [];
  for (let ref = parent.get(N('First')); ref instanceof PDFRef && !seen.has(ref) && depth < 100;) {
    seen.add(ref);
    const dict = context.lookup(ref);
    if (!(dict instanceof PDFDict)) break;
    list.push({ ref, dict, kids: readBookmarks(context, dict, seen, depth + 1) });
    ref = dict.get(N('Next'));
  }
  return list;
}

/** Rewrites the links between bookmarks. Returns how many of them a reader sees with the tree as open as it was. */
function linkBookmarks(parent: PDFDict, parentRef: PDFRef, list: Bookmark[], isRoot: boolean): number {
  let visible = 0;
  list.forEach(({ ref, dict, kids }, i) => {
    dict.set(N('Parent'), parentRef);
    for (const [key, other] of [['Prev', list[i - 1]], ['Next', list[i + 1]]] as const) {
      if (other) dict.set(N(key), other.ref);
      else dict.delete(N(key));
    }
    visible += 1 + linkBookmarks(dict, ref, kids, false);
  });
  for (const [key, end] of [['First', list[0]], ['Last', list[list.length - 1]]] as const) {
    if (end) parent.set(N(key), end.ref);
    else parent.delete(N(key));
  }
  const count = parent.lookupMaybe(N('Count'), PDFNumber)?.asNumber() ?? -1;
  const open = isRoot || count > 0;
  if (visible) parent.set(N('Count'), PDFNumber.of(open ? visible : -visible));
  else parent.delete(N('Count'));
  return open ? visible : 0;
}

/**
 * Removes text that sits outside the pages and either repeats redacted text or names a page in `blind`:
 * bookmarks, named link targets, page labels, layer names and whatever else the catalog holds.
 * Too much may go, never too little: a bookmark that shares one telling word with a mark is removed.
 */
function scrubCatalog(doc: PDFDocument, needles: Needles, blind: Set<PDFRef>): Removed {
  const { catalog, context } = doc;
  const removed: Removed = { bookmarks: 0, linkTargets: 0, layerNames: 0, pageLabels: false, other: 0 };
  const leaks = (s: string | null) => s !== null && repeats(needles, s);
  for (const key of CATALOG_KEYS) catalog.delete(N(key));
  const names = catalog.lookupMaybe(N('Names'), PDFDict);
  names?.delete(N('EmbeddedFiles'));
  names?.delete(N('JavaScript'));

  // Link targets with a name. Word and InDesign build these names from headings.
  const dests = namedDests(doc);
  const pageByName = new Map<string, PDFRef | null>();
  const gone = new Set<string>();
  const drop = (d: NamedDest) => {
    pageByName.set(d.name, d.page);
    const out = leaks(d.name) || (d.page !== null && blind.has(d.page));
    if (out) gone.add(d.name);
    return out;
  };
  const oldDests = catalog.lookupMaybe(N('Dests'), PDFDict);
  for (const [key, d] of dests.old) if (drop(d)) oldDests?.delete(key);
  const kept = dests.tree.filter(([, d]) => !drop(d)).flatMap(([pair]) => pair);
  // One flat node: the /Limits of the old tree would repeat the names that were removed.
  if (gone.size && kept.length) names?.set(N('Dests'), context.obj({ Names: kept }));
  else if (gone.size) names?.delete(N('Dests'));
  if (oldDests && oldDests.keys().length === 0) catalog.delete(N('Dests'));
  removed.linkTargets = gone.size;
  // A link that used a removed name would still spell it out.
  if (gone.size) {
    for (const page of doc.getPages()) {
      forEachAnnot(page.node, (annot) => {
        if (!gone.has(target(context, annot, pageByName).name ?? '')) return;
        annot.delete(N('Dest'));
        annot.delete(N('A'));
      });
    }
  }

  // Bookmarks: the children of a removed one move up into its place.
  const rootRef = catalog.get(N('Outlines'));
  const root = context.lookup(rootRef);
  if (root instanceof PDFDict) {
    const out = (b: Bookmark) => {
      const to = target(context, b.dict, pageByName);
      return (to.page !== null && blind.has(to.page)) || gone.has(to.name ?? '')
        || [textOf(b.dict.lookup(N('Title'))), to.name, ...stringsUnder(context, b.dict.get(N('A')))].some(leaks);
    };
    const prune = (list: Bookmark[]): Bookmark[] => list.flatMap((b) => {
      const kids = prune(b.kids);
      if (!out(b)) return [{ ...b, kids }];
      removed.bookmarks++;
      return kids;
    });
    const all = readBookmarks(context, root, new Set());
    // A bookmark's link into the structure tree would keep that tree, with the text of every page, in the file.
    const unhook = (list: Bookmark[]): void => list.forEach((b) => (b.dict.delete(N('SE')), unhook(b.kids)));
    unhook(all);
    const left = prune(all);
    if (removed.bookmarks) {
      const ref = rootRef instanceof PDFRef ? rootRef : context.register(root);
      linkBookmarks(root, ref, left, true);
      if (left.length) catalog.set(N('Outlines'), ref);
      else catalog.delete(N('Outlines'));
    }
  }

  for (const [, o] of context.enumerateIndirectObjects()) {
    if (o instanceof PDFDict && o.get(N('Type')) === N('OCG') && leaks(textOf(o.lookup(N('Name'))))) {
      o.set(N('Name'), PDFString.of(leaks('Layer') ? '-' : 'Layer'));
      removed.layerNames++;
    }
  }
  if (blind.size) {
    // A label prefix ("Smith-1") is text attached to a page. Without it the pages are numbered 1, 2, 3.
    if (stringsUnder(context, catalog.get(N('PageLabels'))).length) removed.pageLabels = catalog.delete(N('PageLabels'));
    for (const key of PAGE_NAME_TREES) if (names?.delete(N(key))) removed.other++;
  }
  // Whatever else holds redacted text goes as a whole: none of it is needed to show the pages.
  const sweep = (dict: PDFDict | undefined, handled: string[]) => {
    for (const [key, value] of dict?.entries() ?? []) {
      if (handled.includes(key.decodeText()) || !stringsUnder(context, value).some(leaks)) continue;
      dict?.delete(key);
      if (key === N('PageLabels')) removed.pageLabels = true;
      else removed.other++;
    }
  };
  sweep(names, ['Dests']);
  sweep(catalog, CATALOG_KEYS_HANDLED);
  return removed;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const listed = (parts: string[]) => (parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts.join(''));

/** One sentence for the report about what scrubCatalog took out, or null if it took nothing. */
function removalNote(r: Removed, searched: boolean, blind: boolean): string | null {
  const parts = [
    r.bookmarks && plural(r.bookmarks, 'bookmark'),
    r.linkTargets && plural(r.linkTargets, 'link target'),
    r.layerNames && plural(r.layerNames, 'layer name'),
    r.pageLabels && 'the page labels',
    r.other && `${r.other} other hidden ${r.other === 1 ? 'entry' : 'entries'}`,
  ].filter((p): p is string => !!p);
  if (!parts.length) return null;
  const they = !r.pageLabels && r.bookmarks + r.linkTargets + r.layerNames + r.other === 1 ? 'it' : 'they';
  const why = [searched && 'repeated redacted text', blind && 'pointed at a page marked where no text could be read'].filter(Boolean).join(' or ');
  return `${listed(parts)}, because ${they} ${why}`;
}

const INFO_KEYS = ['Title', 'Author', 'Subject', 'Keywords', 'Creator', 'Producer', 'CreationDate', 'ModDate', 'Custom'];
/** What pdf.js reports of a comment, link or form field that a person typed or can read. */
const ANNOTATION_TEXT = ['contentsObj', 'titleObj', 'richText', 'textContent', 'fieldName', 'fieldValue', 'defaultFieldValue', 'alternativeText', 'buttonValue', 'exportValue', 'options', 'url', 'unsafeUrl', 'dest'];

function stringsOf(value: unknown, depth = 0): string[] {
  if (typeof value === 'string') return [value];
  if (!value || typeof value !== 'object' || depth > 4) return [];
  return Object.values(value).flatMap((v) => stringsOf(v, depth + 1));
}

/**
 * Forensic check of the finished file with an independent parser (pdf.js). Nothing is handed to the user
 * unless every check passes. `samplePixels` renders a page and reports the darkest and brightest value inside a mark.
 * A check appears only if it was really made: without readable text under the marks there is nothing to search for,
 * and the report says what was removed instead.
 */
export async function auditRedaction(
  bytes: Uint8Array,
  plan: RedactionPlan,
  rasterDpiUsed: number,
  samplePixels: typeof extremesInside | null,
): Promise<RedactionAuditResult> {
  const checks: AuditCheck[] = [];
  const add = (label: string, problems: string[], fine: string) =>
    checks.push({ label, ok: problems.length === 0, detail: problems.length ? problems.join('; ') : fine });

  const needles = planNeedles(plan);
  const blind = blindPages(plan);
  const raw = await rawLeaks(bytes, needles, plan, blind);
  const doc = await openWithPdfjs(bytes.slice());
  try {
    const leakedSnippets: RedactionAuditResult['leakedSnippets'] = [];
    const annotsLeft: string[] = [];
    const seeThrough: string[] = [];
    const elsewhere = new Map<string, number[]>();
    const inAnnotations: number[] = [];
    for (let i = 0; i < doc.numPages; i++) {
      const page = await doc.getPage(i + 1);
      const tc = await page.getTextContent();
      const text = clean(tc.items.map((it) => ('str' in it ? it.str + (it.hasEOL ? ' ' : '') : '')).join(''));
      const annotations = await page.getAnnotations();
      const marks = plan.marks.get(i);
      if (marks) {
        if (text) leakedSnippets.push({ pageNumber: i + 1, leakedText: text });
        if (annotations.length) annotsLeft.push(`page ${i + 1} still has annotations`);
        if (samplePixels) {
          for (const [n, m] of marks.entries()) {
            const { min, max } = await samplePixels(page, m.rect, marks.slice(n + 1).map((later) => later.rect));
            if (m.fillColor === '#000000' ? max > 60 : min < 195) seeThrough.push(`page ${i + 1} has an area that is not fully covered`);
          }
        }
      } else {
        for (const t of repeatsIn(needles, text)) elsewhere.set(t, [...(elsewhere.get(t) ?? []), i]);
        const typed = annotations.flatMap((a) => ANNOTATION_TEXT.flatMap((key) => stringsOf((a as Record<string, unknown>)[key])));
        if (typed.some((s) => repeats(needles, s))) inAnnotations.push(i + 1);
      }
      page.cleanup();
    }
    add('Text under the marks is gone', leakedSnippets.map((l) => `page ${l.pageNumber} still has ${l.leakedText.length} characters`), `0 characters left on ${plan.marks.size} redacted page${plan.marks.size === 1 ? '' : 's'}`);
    add('No comments or form values left behind', annotsLeft, 'Annotations removed from redacted pages');
    if (samplePixels) add('Marked areas are solid', seeThrough, 'Checked in the rendered output');

    const meta = await doc.getMetadata();
    const info = meta.info as Record<string, unknown>;
    const left = INFO_KEYS.filter((k) => info[k]).map((k) => `${k} is still set`);
    if (meta.metadata) left.push('XMP metadata is still present');
    if (await doc.getAttachments()) left.push('attached files are still present');
    add('Metadata and attachments scrubbed', left, 'No author, title, XMP or attached files');
    if (!isEmpty(needles)) add('No hidden copies in document strings', raw.copies, 'Bookmarks, link targets, layer names and document settings searched for the redacted words');
    if (blind.size) {
      const pages = listed([...blind].sort((a, b) => a - b).map((i) => String(i + 1)));
      add('Nothing names the pages marked without readable text', [...await pointersAt(doc, blind), ...raw.naming], `No bookmark, link target or page label points at page${blind.size === 1 ? '' : 's'} ${pages} any more`);
    }
    const note = plan.removed && removalNote(plan.removed, !isEmpty(needles), blind.size > 0);
    if (note) checks.push({ label: 'Removed with the redaction', ok: true, detail: note });
    if (inAnnotations.length) {
      const [pages, those] = inAnnotations.length === 1 ? [`page ${inAnnotations[0]}`, 'That page was'] : [`pages ${listed(inAnnotations.map(String))}`, 'Those pages were'];
      checks.push({ label: 'Comments, links and form fields on other pages', ok: true, detail: `Redacted text also appears in a comment, link or form field on ${pages}. ${those} not marked, so it is still there.` });
    }
    return {
      passed: checks.every((c) => c.ok),
      auditedAt: Date.now(),
      pagesAudited: doc.numPages,
      leakedSnippets,
      rasterDpiUsed,
      metadataStripped: left.length === 0,
      checks,
      // The longest first: a whole name says more than one word of it.
      elsewhere: [...elsewhere].map(([term, pages]) => ({ term, pages })).sort((a, b) => b.term.length - a.term.length),
    };
  } finally {
    await closePdfjs(doc);
  }
}

/** Bookmarks and named link targets that still lead to a page in `blind`, as pdf.js resolves them. */
async function pointersAt(doc: PDFDocumentProxy, blind: Set<number>): Promise<string[]> {
  const found = new Set<string>();
  const check = async (dest: unknown, what: string) => {
    try {
      const explicit = typeof dest === 'string' ? await doc.getDestination(dest) : dest;
      const first: unknown = Array.isArray(explicit) ? explicit[0] : null;
      const index = typeof first === 'number' ? first : first ? await doc.getPageIndex(first as Parameters<PDFDocumentProxy['getPageIndex']>[0]) : -1;
      if (blind.has(index)) found.add(`${what} still points at page ${index + 1}`);
    } catch {
      // A target that leads nowhere names no page.
    }
  };
  const walk = async (items: Awaited<ReturnType<PDFDocumentProxy['getOutline']>>): Promise<void> => {
    for (const item of items ?? []) {
      await check(item.dest, 'a bookmark');
      await walk(item.items);
    }
  };
  await walk(await doc.getOutline());
  // A Map in current pdf.js, a plain object in older builds.
  const dests: unknown = await doc.getDestinations();
  for (const dest of dests instanceof Map ? dests.values() : Object.values(dests ?? {})) await check(dest, 'a link target');
  return [...found];
}

/**
 * Reads the raw file once more with pdf-lib. `copies`: redacted text in any string object outside the pages.
 * `naming`: text that can name a page in `blind` and that pdf.js does not resolve.
 */
async function rawLeaks(bytes: Uint8Array, needles: Needles, plan: RedactionPlan, blind: Set<number>): Promise<{ copies: string[]; naming: string[] }> {
  const doc = await loadPdf(bytes);
  const { catalog, context } = doc;
  const naming: string[] = [];
  if (blind.size) {
    if (stringsUnder(context, catalog.get(N('PageLabels'))).length) naming.push('page labels with text of their own are still there');
    const names = catalog.lookupMaybe(N('Names'), PDFDict);
    if (PAGE_NAME_TREES.some((key) => names?.has(N(key)))) naming.push('a list of named pages is still there');
  }
  if (isEmpty(needles)) return { copies: [], naming };

  // Comments, links and form fields of pages nobody marked are those pages' own content. They are reported apart.
  const theirs = new Set<PDFObject>();
  doc.getPages().forEach((page, i) => {
    if (!plan.marks.has(i)) reach(context, page.node.get(N('Annots')), theirs, ['OC']);
  });
  reach(context, catalog.get(N('AcroForm')), theirs, ['OC']);
  const found = new Set<string>();
  const leak = (s: string, where: string) => {
    if (repeats(needles, s)) found.add(`redacted text found in ${where}`);
  };
  const visit = (o: PDFObject | undefined, where: string): void => {
    if (!o || theirs.has(o)) return;
    const text = textOf(o);
    if (text !== null) leak(text, where);
    else if (o instanceof PDFArray) o.asArray().forEach((v) => visit(v, where));
    else if (o instanceof PDFStream) visit(o.dict, where);
    else if (o instanceof PDFDict) {
      // Fonts carry their own names ("Times", "Adobe", "Identity"), never page text.
      const type = o.get(N('Type'));
      if (type === N('Font') || type === N('FontDescriptor') || (o.has(N('Registry')) && o.has(N('Ordering')))) return;
      for (const [k, v] of o.entries()) visit(v, k.decodeText());
    }
  };
  for (const [, obj] of context.enumerateIndirectObjects()) visit(obj, 'document data');
  // The old kind of named link target keeps its name in a dictionary key.
  for (const key of catalog.lookupMaybe(N('Dests'), PDFDict)?.keys() ?? []) leak(key.decodeText(), 'Dests');
  return { copies: [...found], naming };
}

/**
 * Darkest and brightest channel value inside a mark. Skips a thin border, where JPEG blurs the edge,
 * and whatever a later mark was painted over.
 */
export async function extremesInside(page: import('pdfjs-dist').PDFPageProxy, r: PdfRect, later: PdfRect[]): Promise<{ min: number; max: number }> {
  const view = page.view as ViewBox;
  const { canvas, scale } = await renderPage(page, { scale: 1.5, rotation: 0, maxPixels: 2_000_000 });
  try {
    const toDisplay = pdfToDisplay(view, 0);
    const d = mapRect(toDisplay, r);
    const pad = 2;
    const x0 = Math.max(0, Math.ceil(d.x * scale) + pad);
    const y0 = Math.max(0, Math.ceil(d.y * scale) + pad);
    const x1 = Math.floor(Math.min(canvas.width, (d.x + d.width) * scale) - pad);
    const y1 = Math.floor(Math.min(canvas.height, (d.y + d.height) * scale) - pad);
    let [min, max] = [255, 0];
    const over = later.map((q) => mapRect(toDisplay, q)).map((q) => ({
      x0: (q.x - BLEED_PT) * scale - pad, y0: (q.y - BLEED_PT) * scale - pad,
      x1: (q.x + q.width + BLEED_PT) * scale + pad, y1: (q.y + q.height + BLEED_PT) * scale + pad,
    }));
    const px = x1 > x0 && y1 > y0 ? canvas.getContext('2d')?.getImageData(x0, y0, x1 - x0, y1 - y0).data : null;
    for (let i = 0; px && i < px.length; i += 4) {
      const x = x0 + ((i / 4) % (x1 - x0));
      const y = y0 + Math.floor(i / 4 / (x1 - x0));
      if (over.some((q) => x >= q.x0 && x <= q.x1 && y >= q.y0 && y <= q.y1)) continue;
      min = Math.min(min, px[i], px[i + 1], px[i + 2]);
      max = Math.max(max, px[i], px[i + 1], px[i + 2]);
    }
    // Nothing left to look at (a mark thinner than its border): the text check covers it.
    return max < min ? { min: 255, max: 0 } : { min, max };
  } finally {
    disposeCanvas(canvas);
  }
}
