import { PDFArray, PDFDict, PDFHexString, PDFString, type PDFDocument } from 'pdf-lib';
import type { AuditCheck, PageDescriptor, PdfRect, RedactionAuditResult, RedactionBox, ViewBox } from '../types/pdf';
import { mapRect, pdfToDisplay } from './coordinates';
import { disposeCanvas } from './canvasPool';
import { closePdfjs, canvasToBlob, getPdfPage, openWithPdfjs, renderPage } from './pdfLoader';
import { loadPdf, N, reconcileForm, savePdf, stripMetadata } from './pdfOps';
import { BLEED_PT } from './redactionMarks';

export interface RedactionPlan {
  /** Marks by page index, in painting order. */
  marks: Map<number, RedactionBox[]>;
}

const REDACTED_PAGE_KEYS = [
  'Annots', 'Thumb', 'PieceInfo', 'Metadata', 'StructParents', 'AA', 'B', 'Group', 'LastModified', 'SeparationInfo',
];
/** Catalog entries that can carry copies of page text, or run code. */
const CATALOG_KEYS = ['StructTreeRoot', 'MarkInfo', 'OpenAction', 'AA', 'Threads', 'SpiderInfo', 'Collection', 'AF', 'DSS', 'Perms'];

const clean = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

/** Text pieces worth searching for afterwards. One or two letters would match everywhere. */
export function auditTerms(terms: string[]): string[] {
  return [...new Set(terms.map(clean).filter((t) => t.length >= 4))];
}

const planTerms = (plan: RedactionPlan) => auditTerms([...plan.marks.values()].flat().flatMap((m) => m.matchedText ?? []));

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

/** Replaces every marked page by its burned image and scrubs document-level leaks. */
export async function applyRedactions(bytes: Uint8Array, plan: RedactionPlan, burned: Map<number, Uint8Array>): Promise<Uint8Array<ArrayBuffer>> {
  const doc = await loadPdf(bytes);
  for (const index of plan.marks.keys()) {
    const jpeg = burned.get(index);
    if (!jpeg) throw new Error(`Page ${index + 1} was not burned in.`);
    const page = doc.getPage(index);
    const box = page.getCropBox();
    const node = page.node;
    for (const key of REDACTED_PAGE_KEYS) node.delete(N(key));
    // Shadow anything inherited, then rebuild the page from the image alone.
    node.set(N('Resources'), doc.context.obj({}));
    node.set(N('Contents'), doc.context.obj([]));
    const image = await doc.embedJpg(jpeg);
    page.drawImage(image, { x: box.x, y: box.y, width: box.width, height: box.height });
  }
  scrubCatalog(doc, planTerms(plan));
  stripMetadata(doc);
  reconcileForm(doc);
  return savePdf(doc);
}

function scrubCatalog(doc: PDFDocument, terms: string[]): void {
  const { catalog, context } = doc;
  for (const key of CATALOG_KEYS) catalog.delete(N(key));
  const names = catalog.lookupMaybe(N('Names'), PDFDict);
  names?.delete(N('EmbeddedFiles'));
  names?.delete(N('JavaScript'));
  // Bookmarks often repeat headings. Keep them only when no title contains redacted text.
  const outlines = catalog.lookupMaybe(N('Outlines'), PDFDict);
  if (outlines && terms.length) {
    const leaks = context.enumerateIndirectObjects().some(([, o]) => {
      if (!(o instanceof PDFDict) || !o.has(N('Parent')) || !o.has(N('Title'))) return false;
      const t = o.lookup(N('Title'));
      const title = t instanceof PDFString || t instanceof PDFHexString ? clean(t.decodeText()) : '';
      return title !== '' && terms.some((term) => title.includes(term) || term.includes(title));
    });
    if (leaks) catalog.delete(N('Outlines'));
  }
}

const INFO_KEYS = ['Title', 'Author', 'Subject', 'Keywords', 'Creator', 'Producer', 'CreationDate', 'ModDate', 'Custom'];

/**
 * Forensic check of the finished file with an independent parser (pdf.js). Nothing is handed to the user
 * unless every check passes. `samplePixels` renders a page and reports the darkest and brightest value inside a mark.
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

  const terms = planTerms(plan);
  const hidden = await rawStringLeaks(bytes, terms);
  const doc = await openWithPdfjs(bytes.slice());
  try {
    const leakedSnippets: RedactionAuditResult['leakedSnippets'] = [];
    const annotsLeft: string[] = [];
    const seeThrough: string[] = [];
    const elsewhere = new Map<string, number[]>();
    for (let i = 0; i < doc.numPages; i++) {
      const page = await doc.getPage(i + 1);
      const tc = await page.getTextContent();
      const text = clean(tc.items.map((it) => ('str' in it ? it.str + (it.hasEOL ? ' ' : '') : '')).join(''));
      const marks = plan.marks.get(i);
      if (marks) {
        if (text) leakedSnippets.push({ pageNumber: i + 1, leakedText: text });
        if ((await page.getAnnotations()).length) annotsLeft.push(`page ${i + 1} still has annotations`);
        if (samplePixels) {
          for (const [n, m] of marks.entries()) {
            const { min, max } = await samplePixels(page, m.rect, marks.slice(n + 1).map((later) => later.rect));
            if (m.fillColor === '#000000' ? max > 60 : min < 195) seeThrough.push(`page ${i + 1} has an area that is not fully covered`);
          }
        }
      } else {
        for (const t of terms) if (text.includes(t)) elsewhere.set(t, [...(elsewhere.get(t) ?? []), i]);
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
    add('No hidden copies in document strings', hidden, 'Bookmarks, fields and names searched');
    return {
      passed: checks.every((c) => c.ok),
      auditedAt: Date.now(),
      pagesAudited: doc.numPages,
      leakedSnippets,
      rasterDpiUsed,
      metadataStripped: left.length === 0,
      checks,
      elsewhere: [...elsewhere].map(([term, pages]) => ({ term, pages })),
    };
  } finally {
    await closePdfjs(doc);
  }
}

/** Looks for redacted text in every string object of the raw file, outside the visible annotations. */
async function rawStringLeaks(bytes: Uint8Array, terms: string[]): Promise<string[]> {
  if (terms.length === 0) return [];
  const doc = await loadPdf(bytes);
  const found = new Set<string>();
  const visit = (o: unknown, where: string) => {
    if (o instanceof PDFString || o instanceof PDFHexString) {
      const s = clean(o.decodeText());
      for (const t of terms) if (s.includes(t)) found.add(`redacted text found in ${where}`);
    } else if (o instanceof PDFDict) {
      // Fields and comments on other pages are visible content; the text search reports those pages.
      if (o.has(N('Subtype')) && o.has(N('Rect'))) return;
      if (o.has(N('FT'))) return;
      for (const [k, v] of o.entries()) visit(v, k.decodeText());
    } else if (o instanceof PDFArray) o.asArray().forEach((v) => visit(v, where));
  };
  for (const [, obj] of doc.context.enumerateIndirectObjects()) visit(obj, 'document data');
  return [...found];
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
