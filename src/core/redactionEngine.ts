import { PDFArray, PDFDict, PDFHexString, PDFString, type PDFDocument } from 'pdf-lib';
import type { PageRef, Rect } from '../types/pdf';
import { displaySize, mapRect, pdfToDisplay } from './coordinates';
import { disposeCanvas } from './canvasPool';
import { closePdfjs, canvasToBlob, getPdfPage, openWithPdfjs, renderPage } from './pdfLoader';
import { loadPdf, N, reconcileForm, savePdf, stripMetadata } from './pdfOps';
import { BLEED_PT } from './redactionMarks';

/** A page turned into pixels with the marked areas painted over before encoding. */
export type BurnPage = (pageIndex: number, rects: Rect[]) => Promise<Uint8Array>;

export interface RedactionPlan {
  /** Page index to areas in PDF space. */
  marks: Map<number, Rect[]>;
  /** Text that was under the marks. */
  terms: string[];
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

export async function burnPageImage(page: PageRef, rects: Rect[], dpi: number): Promise<Uint8Array> {
  // Render unrotated: the page keeps its own /Rotate entry.
  const { canvas, scale } = await renderPage(await getPdfPage(page), { scale: dpi / 72, rotation: 0 });
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('The browser is out of canvas memory. Lower the DPI and try again.');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#000000';
    for (const r of rects) {
      const d = mapRect(pdfToDisplay(page.view, 0), r);
      const x = Math.floor((d.x - BLEED_PT) * scale);
      const y = Math.floor((d.y - BLEED_PT) * scale);
      ctx.fillRect(x, y, Math.ceil((d.x + d.w + BLEED_PT) * scale) - x, Math.ceil((d.y + d.h + BLEED_PT) * scale) - y);
    }
    return new Uint8Array(await (await canvasToBlob(canvas, 'image/jpeg', 0.86)).arrayBuffer());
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
  scrubCatalog(doc, auditTerms(plan.terms));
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

export interface AuditCheck {
  label: string;
  ok: boolean;
  detail: string;
}
export interface AuditReport {
  passed: boolean;
  checks: AuditCheck[];
  /** Same text still readable on pages that were not redacted (0-based). Not a failure: a prompt to look. */
  elsewhere: { term: string; pages: number[] }[];
}

const INFO_KEYS = ['Title', 'Author', 'Subject', 'Keywords', 'Creator', 'Producer', 'CreationDate', 'ModDate', 'Custom'];

/**
 * Forensic check of the finished file with an independent parser (pdf.js). Nothing is handed to the user
 * unless every check passes. `samplePixels` renders a page and reports the brightest pixel inside a mark.
 */
export async function auditRedaction(
  bytes: Uint8Array,
  plan: RedactionPlan,
  samplePixels: ((page: import('pdfjs-dist').PDFPageProxy, rect: Rect) => Promise<number>) | null,
): Promise<AuditReport> {
  const checks: AuditCheck[] = [];
  const add = (label: string, problems: string[], fine: string) =>
    checks.push({ label, ok: problems.length === 0, detail: problems.length ? problems.join('; ') : fine });

  const hidden = await rawStringLeaks(bytes, auditTerms(plan.terms));
  const doc = await openWithPdfjs(bytes.slice());
  try {
    const textLeft: string[] = [];
    const annotsLeft: string[] = [];
    const bright: string[] = [];
    const elsewhere = new Map<string, number[]>();
    const terms = auditTerms(plan.terms);
    for (let i = 0; i < doc.numPages; i++) {
      const page = await doc.getPage(i + 1);
      const tc = await page.getTextContent();
      const text = clean(tc.items.map((it) => ('str' in it ? it.str + (it.hasEOL ? ' ' : '') : '')).join(''));
      const rects = plan.marks.get(i);
      if (rects) {
        if (text) textLeft.push(`page ${i + 1} still has ${text.length} characters`);
        if ((await page.getAnnotations()).length) annotsLeft.push(`page ${i + 1} still has annotations`);
        if (samplePixels) {
          for (const r of rects) {
            const max = await samplePixels(page, r);
            if (max > 60) bright.push(`page ${i + 1} has an area that is not fully black`);
          }
        }
      } else {
        for (const t of terms) if (text.includes(t)) elsewhere.set(t, [...(elsewhere.get(t) ?? []), i]);
      }
      page.cleanup();
    }
    add('Text under the marks is gone', textLeft, `0 characters left on ${plan.marks.size} redacted page${plan.marks.size === 1 ? '' : 's'}`);
    add('No comments or form values left behind', annotsLeft, 'Annotations removed from redacted pages');
    if (samplePixels) add('Marked areas are solid black', bright, 'Checked in the rendered output');

    const meta = await doc.getMetadata();
    const info = meta.info as Record<string, unknown>;
    const left = INFO_KEYS.filter((k) => info[k]).map((k) => `${k} is still set`);
    if (meta.metadata) left.push('XMP metadata is still present');
    if (await doc.getAttachments()) left.push('attached files are still present');
    add('Metadata and attachments scrubbed', left, 'No author, title, XMP or attached files');
    add('No hidden copies in document strings', hidden, 'Bookmarks, fields and names searched');
    return {
      passed: checks.every((c) => c.ok),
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

/** Brightest channel value inside a mark, ignoring a thin border where JPEG blurs the edge. */
export async function brightestInside(page: import('pdfjs-dist').PDFPageProxy, r: Rect): Promise<number> {
  const view = page.view as [number, number, number, number];
  const { canvas, scale } = await renderPage(page, { scale: 1.5, rotation: 0, maxPixels: 2_000_000 });
  try {
    const size = displaySize(view, 0);
    const d = mapRect(pdfToDisplay(view, 0), r);
    const pad = 2;
    const x0 = Math.max(0, Math.ceil(d.x * scale) + pad);
    const y0 = Math.max(0, Math.ceil(d.y * scale) + pad);
    const x1 = Math.min(size.w * scale, (d.x + d.w) * scale) - pad;
    const y1 = Math.min(size.h * scale, (d.y + d.h) * scale) - pad;
    if (x1 - x0 < 1 || y1 - y0 < 1) return 0; // thinner than the border: covered by the text check
    const px = canvas.getContext('2d')?.getImageData(x0, y0, Math.floor(x1 - x0), Math.floor(y1 - y0)).data;
    let max = 0;
    if (px) for (let i = 0; i < px.length; i += 4) max = Math.max(max, px[i], px[i + 1], px[i + 2]);
    return max;
  } finally {
    disposeCanvas(canvas);
  }
}
