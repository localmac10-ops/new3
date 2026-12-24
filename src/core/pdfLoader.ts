import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import type { FontFamily, FormField, PageDescriptor, PdfRect, SourceMeta, TextLine, ViewBox } from '../types/pdf';
import { docStore, newId } from '../store/documentStore';
import { getBytes, putBlob } from './storage';
import { clampCanvasSize, getProfile } from './deviceTier';
import { normalizeRotation, pageRotation } from './coordinates';
import { isPlainDateFormat } from './dateFormat';
import { disposeCanvas } from './canvasPool';
import { buildLines, type RawTextItem } from './textLines';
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

/** Opens bytes with pdf.js. The buffer is transferred to the worker and unusable afterwards. */
export async function openWithPdfjs(data: Uint8Array, ask?: AskPassword): Promise<PDFDocumentProxy> {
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
    const name = (err as Error).name;
    if (name === 'InvalidPDFException') throw new Error('This file is not a valid PDF, or it is badly damaged.');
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
  if (!looksLikePdf(bytes)) throw new Error('This file is not a valid PDF, or it is badly damaged.');
  const id = newId();
  const blobKey = `pdf-${id}`;
  let size = bytes.byteLength;
  const original = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/pdf' });
  let doc = await openWithPdfjs(bytes, ask);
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
    textCache.clear();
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

function fontTraits(p: PDFPageProxy, fontName: string, family: string): { fontFamily: FontFamily; bold: boolean; italic: boolean } {
  let name = '';
  try {
    if (p.commonObjs.has(fontName)) name = (p.commonObjs.get(fontName) as { name?: string }).name ?? '';
  } catch {
    // font not resolved yet: the generic family is enough
  }
  const mono = /mono|courier|consol/i.test(name) || family === 'monospace';
  const serif = /times|georgia|garamond|roman|cambria|palatino|minion/i.test(name) || family === 'serif';
  return { fontFamily: mono ? 'Courier' : serif ? 'TimesRoman' : 'Helvetica', bold: /bold|black|heavy|semibold/i.test(name), italic: /italic|oblique/i.test(name) };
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
