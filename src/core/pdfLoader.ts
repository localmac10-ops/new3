import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import type { DocContent, FormField, PageDescriptor, PdfRect, SourceMeta, TextLine, ViewBox } from '../types/pdf';
import { docStore, newId } from '../store/documentStore';
import { getBytes, putBlob } from './storage';
import { clampCanvasSize, getProfile } from './deviceTier';
import { normalizeRotation, pageRotation } from './coordinates';
import { livePages } from './docContent';
import { isPlainDateFormat } from './dateFormat';
import { disposeCanvas } from './canvasPool';
import { buildLines, fontStyleOf, type RawTextItem } from './textLines';
import { walkGlyphs, type Glyph, type OpCodes } from './glyphs';

// The legacy build carries the polyfills that older Android WebViews and iOS versions need.
pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const ASSETS = {
  cMapUrl: '/pdfjs/cmaps/',
  cMapPacked: true,
  standardFontDataUrl: '/pdfjs/standard_fonts/',
  wasmUrl: '/pdfjs/wasm/',
  iccUrl: '/pdfjs/iccs/',
};

export type AskPassword = (retry: boolean) => Promise<string | null>;

export class PasswordCancelled extends Error {
  constructor() {
    super('Password entry was cancelled.');
    this.name = 'PasswordCancelled';
  }
}

/** A long name is cut in the middle, so the message stays short and the ending that tells files apart stays. */
const brief = (name: string) => (name.length > 44 ? `${name.slice(0, 26)}…${name.slice(-14)}` : name);
/** Names the file, because several can be picked at once and only one of them may be bad. */
const notPdf = (name?: string) => new Error(`${name ? `"${brief(name)}"` : 'This file'} is not a valid PDF, or it is badly damaged.`);

/** Opens bytes with pdf.js. The buffer is transferred to the worker and unusable afterwards. `name` is for the error message. */
export async function openWithPdfjs(data: Uint8Array, ask?: AskPassword, name?: string): Promise<PDFDocumentProxy> {
  const task = pdfjsLib.getDocument({ data, ...ASSETS, disableWorkerRendering: true });
  let cancelled = false;
  if (ask) {
    task.onPassword = (update: (pw: string) => void, reason: number) => {
      void ask(reason === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD).then((pw) => {
        if (pw === null) {
          cancelled = true;
          void task.destroy();
        } else update(pw);
      });
    };
  }
  try {
    return (await task.promise) as PDFDocumentProxy;
  } catch (err) {
    if (cancelled) throw new PasswordCancelled();
    if ((err as Error).name === 'InvalidPDFException') throw notPdf(name);
    throw err;
  }
}

export async function closePdfjs(doc: PDFDocumentProxy): Promise<void> {
  await doc.loadingTask.destroy();
}

async function describePages(doc: PDFDocumentProxy, sourceId: string): Promise<PageDescriptor[]> {
  const pages: PageDescriptor[] = [];
  for (let i = 0; i < doc.numPages; i++) {
    const p = await doc.getPage(i + 1);
    const view = [...p.view] as ViewBox;
    pages.push({
      id: newId(),
      sourceDocId: sourceId,
      sourcePageIndex: i,
      view,
      widthPt: view[2] - view[0],
      heightPt: view[3] - view[1],
      deleted: false,
      userUnit: p.userUnit || 1,
      baseRotation: normalizeRotation(p.rotate),
      rotation: 0,
    });
  }
  return pages;
}

export interface LoadedSource {
  source: SourceMeta;
  /** True when password protection was removed on the way in. */
  unlocked: boolean;
}

const openDocs = new Map<string, Promise<PDFDocumentProxy>>();

/**
 * pdf.js keeps the encryption when it writes the pages of one file, but not when it merges two.
 * So a blank page is merged in and then taken out again. Merging drops the title and author, so they are put back.
 */
async function removeEncryption(doc: PDFDocumentProxy, info: { Title?: string; Author?: string; Subject?: string }): Promise<Uint8Array<ArrayBuffer>> {
  const { PDFDocument } = await import('pdf-lib');
  const { loadPdf, savePdf } = await import('./pdfOps');
  const blank = await PDFDocument.create();
  blank.addPage();
  const merged = await doc.extractPages([{ document: null }, { document: await blank.save() }] as never);
  if (!merged) throw new Error('This protected PDF could not be unlocked.');
  const plain = await loadPdf(merged);
  plain.removePage(plain.getPageCount() - 1);
  if (info.Title) plain.setTitle(info.Title);
  if (info.Author) plain.setAuthor(info.Author);
  if (info.Subject) plain.setSubject(info.Subject);
  return savePdf(plain);
}

/** Stores a PDF on the device and opens it. The bytes do not stay in this thread's heap. */
/** The header may follow a little junk, but must start within the first kilobyte. */
export function looksLikePdf(bytes: Uint8Array): boolean {
  return String.fromCharCode(...bytes.subarray(0, 1024)).includes('%PDF-');
}

export async function importPdf(bytes: Uint8Array, name: string, ask?: AskPassword): Promise<LoadedSource> {
  if (!looksLikePdf(bytes)) throw notPdf(name);
  const id = newId();
  const blobKey = `pdf-${id}`;
  let size = bytes.byteLength;
  const original = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/pdf' });
  let doc = await openWithPdfjs(bytes, ask, name);
  let unlocked = false;
  const meta = await doc.getMetadata().catch(() => null);
  if ((meta?.info as { EncryptFilterName?: string | null } | undefined)?.EncryptFilterName) {
    // Rewrites the file without encryption, so every tool can edit it.
    const plain = await removeEncryption(doc, meta!.info as { Title?: string });
    size = plain.byteLength;
    await putBlob(blobKey, plain);
    await closePdfjs(doc);
    doc = await openWithPdfjs(plain);
    unlocked = true;
  } else {
    await putBlob(blobKey, original);
  }
  openDocs.set(id, Promise.resolve(doc));
  const pages = await describePages(doc, id);
  return { source: { id, name, size, pages, blobKey }, unlocked };
}

export function getSourceDoc(sourceId: string): Promise<PDFDocumentProxy> {
  let p = openDocs.get(sourceId);
  if (!p) {
    const src = docStore.get().content?.sources[sourceId];
    if (!src) return Promise.reject(new Error('That document is no longer open.'));
    p = getBytes(src.blobKey).then((b) => openWithPdfjs(b));
    p.catch(() => openDocs.delete(sourceId));
    openDocs.set(sourceId, p);
  }
  return p;
}

/** Closes pdf.js documents no page uses any more. */
export async function releaseUnusedDocs(): Promise<void> {
  const used = new Set(docStore.get().content?.pages.map((p) => p.sourceDocId) ?? []);
  for (const [id, p] of [...openDocs]) {
    if (used.has(id)) continue;
    openDocs.delete(id);
    fieldPages.delete(id);
    textCache.clear();
    styledCache.clear();
    await p.then(closePdfjs).catch(() => undefined);
  }
}

export async function getPdfPage(page: PageDescriptor): Promise<PDFPageProxy> {
  return (await getSourceDoc(page.sourceDocId)).getPage(page.sourcePageIndex + 1);
}

/* ---------- Rendering ---------- */

export interface RenderRequest {
  /** Pixels per point. Reduced if the canvas would exceed the pixel budget. */
  scale: number;
  rotation: number;
  /** Leave form widgets out because HTML inputs are drawn on top. */
  hideForms?: boolean;
  maxPixels?: number;
}

export interface RenderHandle {
  canvas: HTMLCanvasElement;
  /** Scale really used, after clamping. */
  scale: number;
  promise: Promise<void>;
  cancel(): void;
}

export function startRender(p: PDFPageProxy, req: RenderRequest): RenderHandle {
  const unit = p.userUnit || 1;
  const base = p.getViewport({ scale: req.scale / unit, rotation: req.rotation });
  const fit = clampCanvasSize(base.width, base.height, req.maxPixels ?? getProfile().maxCanvasPixels);
  const scale = req.scale * fit.k;
  const viewport = fit.k === 1 ? base : p.getViewport({ scale: scale / unit, rotation: req.rotation });
  const canvas = document.createElement('canvas');
  canvas.width = fit.w;
  canvas.height = fit.h;
  const task = p.render({
    canvas,
    viewport,
    background: '#ffffff',
    annotationMode: req.hideForms ? pdfjsLib.AnnotationMode.ENABLE_FORMS : pdfjsLib.AnnotationMode.ENABLE,
  });
  return { canvas, scale, promise: task.promise as Promise<void>, cancel: () => task.cancel() };
}

export async function renderPage(p: PDFPageProxy, req: RenderRequest): Promise<{ canvas: HTMLCanvasElement; scale: number }> {
  const h = startRender(p, req);
  try {
    await h.promise;
  } catch (err) {
    disposeCanvas(h.canvas);
    throw err;
  }
  return { canvas: h.canvas, scale: h.scale };
}

export function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The browser could not encode this image.'))), type, quality),
  );
}

/** Renders one page straight to an encoded image and frees the canvas. */
export async function renderPageBlob(page: PageDescriptor, scale: number, type = 'image/jpeg', quality = 0.8): Promise<Blob> {
  const { canvas } = await renderPage(await getPdfPage(page), { scale, rotation: pageRotation(page) });
  try {
    return await canvasToBlob(canvas, type, quality);
  } finally {
    disposeCanvas(canvas);
  }
}

/* ---------- Text and forms ---------- */

const textCache = new Map<string, TextLine[]>();
const TEXT_CACHE_PAGES = 16;

/** A font as drawing loads it. Only a document opened with `fontExtraProperties` carries the last three. */
interface LoadedFont {
  bold?: boolean;
  italic?: boolean;
  black?: boolean;
  name?: string;
  isSerifFont?: boolean;
  isMonospace?: boolean;
}

function fontTraits(p: PDFPageProxy, fontName: string, generic: string): ReturnType<typeof fontStyleOf> {
  let font: LoadedFont = {};
  try {
    if (p.commonObjs.has(fontName)) font = p.commonObjs.get(fontName) as LoadedFont;
  } catch {
    // font not resolved yet: the generic family is enough
  }
  return fontStyleOf({ name: font.name, generic, bold: font.bold, italic: font.italic, black: font.black, serif: font.isSerifFont, mono: font.isMonospace });
}

export async function linesOfPdfPage(p: PDFPageProxy): Promise<TextLine[]> {
  const tc = await p.getTextContent();
  const items: RawTextItem[] = [];
  for (const it of tc.items) {
    if (!('str' in it) || it.str === '') continue;
    const family = tc.styles[it.fontName]?.fontFamily ?? 'sans-serif';
    items.push({
      str: it.str,
      transform: it.transform as number[],
      width: it.width,
      height: it.height,
      ...fontTraits(p, it.fontName, family),
    });
  }
  return buildLines(items);
}

const styledCache = new Map<string, Promise<TextLine[]>>();
const STYLED_CACHE_PAGES = 8;
/** A second copy of the file is open while the fonts are read. Above this size the copy is not worth the memory. */
const STYLE_PROBE_MAX_BYTES = 64_000_000;

/**
 * The same lines as `getTextLines`, with the weight and slant of their fonts.
 * pdf.js only hands out a font's real name ("Helvetica-Bold") when the document is opened with `fontExtraProperties`,
 * which keeps every font file in memory. So the page is read once more from a short-lived copy, only when a line is about to be edited.
 */
function styledLines(page: PageDescriptor): Promise<TextLine[]> {
  const key = `${page.sourceDocId}:${page.sourcePageIndex}`;
  let job = styledCache.get(key);
  if (!job) {
    job = (async () => {
      const src = docStore.get().content?.sources[page.sourceDocId];
      if (!src || src.size > STYLE_PROBE_MAX_BYTES) return [];
      const task = pdfjsLib.getDocument({ data: await getBytes(src.blobKey), ...ASSETS, disableWorkerRendering: true, fontExtraProperties: true });
      try {
        const p = await (await task.promise).getPage(page.sourcePageIndex + 1);
        // Fonts reach this thread with the drawing instructions, not with the text.
        await p.getOperatorList({ annotationMode: pdfjsLib.AnnotationMode.DISABLE });
        return await linesOfPdfPage(p);
      } finally {
        await task.destroy();
      }
    })();
    job.catch(() => styledCache.delete(key));
    styledCache.set(key, job);
    if (styledCache.size > STYLED_CACHE_PAGES) styledCache.delete(styledCache.keys().next().value as string);
  }
  return job;
}

/** `line` with the family, weight and slant its font really has. Falls back to the line as it is. */
export async function withFontStyle(page: PageDescriptor, line: TextLine): Promise<TextLine> {
  const near = (a: number, b: number) => Math.abs(a - b) < 0.5;
  try {
    const twin = (await styledLines(page)).find((l) => l.text === line.text && l.rot === line.rot && near(l.rect.x, line.rect.x) && near(l.rect.y, line.rect.y));
    return twin ? { ...line, fontFamily: twin.fontFamily, bold: twin.bold, italic: twin.italic } : line;
  } catch {
    return line;
  }
}

/** Exact position of every character on a page. */
export async function getGlyphs(page: PageDescriptor): Promise<Glyph[]> {
  return glyphsOfPdfPage(await getPdfPage(page));
}

export async function glyphsOfPdfPage(page: PDFPageProxy): Promise<Glyph[]> {
  const ops = await page.getOperatorList({ annotationMode: pdfjsLib.AnnotationMode.DISABLE });
  return walkGlyphs(ops, pdfjsLib.OPS as unknown as OpCodes, (font) => {
    const f = page.commonObjs.has(font) ? (page.commonObjs.get(font) as { fontMatrix?: number[] }) : null;
    return f?.fontMatrix?.[0] ?? 0.001;
  });
}

export async function getTextLines(page: PageDescriptor): Promise<TextLine[]> {
  const key = `${page.sourceDocId}:${page.sourcePageIndex}`;
  const hit = textCache.get(key);
  if (hit) return hit;
  const lines = await linesOfPdfPage(await getPdfPage(page));
  textCache.set(key, lines);
  if (textCache.size > TEXT_CACHE_PAGES) textCache.delete(textCache.keys().next().value as string);
  return lines;
}

interface RawWidget {
  subtype: string;
  fieldName?: string;
  fieldType?: string;
  fieldValue?: string | string[] | null;
  rect: number[];
  checkBox?: boolean;
  radioButton?: boolean;
  combo?: boolean;
  listBox?: boolean;
  exportValue?: string;
  buttonValue?: string;
  options?: { exportValue: string; displayValue: string }[];
  multiLine?: boolean;
  readOnly?: boolean;
  hidden?: boolean;
  required?: boolean;
  datetimeFormat?: string;
  datetimeType?: string;
  maxLen?: number | null;
}

export async function getFormFields(page: PageDescriptor): Promise<FormField[]> {
  return formFieldsOfPdfPage(await getPdfPage(page));
}

const fieldPages = new Map<string, Promise<Set<number>>>();

/** Pages of a source file, counted from zero, that carry form fields. */
function pagesWithFields(sourceId: string): Promise<Set<number>> {
  let job = fieldPages.get(sourceId);
  if (!job) {
    job = getSourceDoc(sourceId).then(async (doc) => {
      const fields = (await doc.getFieldObjects()) as Map<string, { page?: number }[]> | Record<string, { page?: number }[]> | null;
      const lists = fields instanceof Map ? [...fields.values()] : Object.values(fields ?? {});
      // A field without a place on a page has page -1.
      return new Set(lists.flat().map((f) => f.page ?? -1).filter((n) => n >= 0));
    });
    job.catch(() => fieldPages.delete(sourceId));
    fieldPages.set(sourceId, job);
  }
  return job;
}

/** Whether the document, as it is now, has anything a form reader could fill in: its own fields on pages still there, or new ones. */
export async function hasFillableFields(content: DocContent): Promise<boolean> {
  if (content.formFields.some((f) => !f.fromExistingPdf)) return true;
  const pages = livePages(content);
  for (const id of new Set(pages.map((p) => p.sourceDocId))) {
    const withFields = await pagesWithFields(id);
    if (pages.some((p) => p.sourceDocId === id && withFields.has(p.sourcePageIndex))) return true;
  }
  return false;
}

export async function formFieldsOfPdfPage(p: PDFPageProxy): Promise<FormField[]> {
  const annots = (await p.getAnnotations()) as RawWidget[];
  const fields: FormField[] = [];
  for (const a of annots) {
    if (a.subtype !== 'Widget' || !a.fieldName || a.hidden) continue;
    const dateFormat = a.datetimeType === 'date' && a.datetimeFormat && isPlainDateFormat(a.datetimeFormat) ? a.datetimeFormat : null;
    const type = a.fieldType === 'Tx' ? (dateFormat ? 'date' : 'text')
      : a.checkBox ? 'checkbox'
      : a.radioButton ? 'radio'
      : a.fieldType === 'Ch' ? 'dropdown'
      : null;
    if (!type) continue;
    const [x0, y0, x1, y1] = a.rect;
    const rect: PdfRect = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
    const raw = Array.isArray(a.fieldValue) ? a.fieldValue[0] : a.fieldValue;
    fields.push({
      name: a.fieldName,
      type,
      rect,
      value: raw ?? '',
      exportValue: (type === 'radio' ? a.buttonValue : a.exportValue) ?? 'On',
      options: (a.options ?? []).map((o) => ({ value: o.exportValue, label: o.displayValue })),
      multiline: Boolean(a.multiLine),
      readOnly: Boolean(a.readOnly),
      required: Boolean(a.required),
      dateFormat,
      maxLen: a.maxLen ?? 0,
    });
  }
  return fields;
}
