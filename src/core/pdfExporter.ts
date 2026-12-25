import {
  BlendMode, concatTransformationMatrix, degrees, LineCapStyle, PDFDocument, PDFHexString, PDFName, PDFString, popGraphicsState,
  pushGraphicsState, rgb, type PDFField, type PDFFont, type PDFPage, type PDFRef, type RGB,
  PDFCheckBox, PDFDropdown, PDFOptionList, PDFRadioGroup, PDFTextField,
} from 'pdf-lib';
import type { AnnotationOverlay, DocContent, FormFieldOverlay, InlineTextEdit, PageDescriptor, PdfRect, Placed, Rotation, SignaturePlacement, SourceMeta } from '../types/pdf';
import { localToPdf, pageRotation, visualSize } from './coordinates';
import { loadPdf, reconcileForm, savePdf, setPageOrder, stripMetadata } from './pdfOps';
import { FontBook, splitRuns } from './fontEngine';
import { BASELINE } from './textLayout';
import { annotationRect, existingFieldId, liveMarks, livePages, placedItems, SIGNATURE_VIEW } from './docContent';
import { DATE_FORMAT } from './dateFormat';
import type { JobContext } from '../workers/jobQueue';
import { drawStamps } from './stampEngine';
import { INK_TENSION, inkPath } from './annotationEngine';

export interface ExportOptions {
  flattenForms?: boolean;
  stripMetadata?: boolean;
  /** Export only these pages, in this order. */
  pages?: PageDescriptor[];
}

export type ReadSource = (src: SourceMeta) => Promise<Uint8Array>;

export function hexColor(hex: string): RGB {
  const n = parseInt(hex.slice(1), 16);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

/** Applies every pending edit and returns a finished PDF. Redaction marks are refused, never drawn as boxes. */
export async function buildPdf(content: DocContent, read: ReadSource, opts: ExportOptions = {}, job?: JobContext): Promise<Uint8Array<ArrayBuffer>> {
  const pages = opts.pages ?? livePages(content);
  if (pages.length === 0) throw new Error('The document has no pages.');
  if (liveMarks(content).length) throw new Error('Apply or remove the redaction marks first. A mark alone does not remove anything.');
  const used = new Set(pages.map((p) => p.sourceDocId));
  const baseId = used.has(content.primaryId) ? content.primaryId : pages[0].sourceDocId;

  const docs = new Map<string, PDFDocument>();
  for (const id of used) {
    const doc = await loadPdf(await read(content.sources[id]));
    await fillForm(doc, content.formFields.filter((f) => f.fromExistingPdf && f.id === existingFieldId(id, f.name)));
    docs.set(id, doc);
  }
  const doc = docs.get(baseId) as PDFDocument;
  await composePages(doc, docs, baseId, pages);
  reconcileForm(doc);

  const fonts = new FontBook(doc);
  const byPage = new Map<string, Placed[]>();
  for (const p of placedItems(content)) byPage.set(p.item.pageId, [...(byPage.get(p.item.pageId) ?? []), p]);
  const newFields: { page: PDFPage; field: FormFieldOverlay }[] = [];
  const drawPage = async (ref: PageDescriptor, i: number) => {
    const page = doc.getPage(i);
    if (ref.rotation !== 0) page.setRotation(degrees(pageRotation(ref)));
    for (const { layer, item } of byPage.get(ref.id) ?? []) {
      if (layer === 'formFields') newFields.push({ page, field: item });
      else if (layer === 'textEdits') await drawTextEdit(page, item, fonts);
      else if (layer === 'signatures') await drawSignature(doc, page, item);
      else if (layer === 'annotations') addAnnotation(doc, page, item);
    }
    await drawStamps(page, ref, content.stamps, i, pages.length, fonts);
  };
  // With a job, each page is a step: the bar moves, the screen stays alive and Cancel works.
  if (job) await job.each(pages, drawPage);
  else for (let i = 0; i < pages.length; i++) await drawPage(pages[i], i);
  await createFields(doc, newFields, fonts);
  if (opts.flattenForms && doc.catalog.has(PDFName.of('AcroForm'))) {
    doc.getForm().flatten({ updateFieldAppearances: false });
  }
  if (opts.stripMetadata) stripMetadata(doc);
  job?.detail('Writing the file');
  const bytes = await savePdf(doc);
  // Writing cannot be interrupted, so a Cancel pressed meanwhile counts now.
  job?.signal.throwIfAborted();
  return bytes;
}

async function composePages(doc: PDFDocument, docs: Map<string, PDFDocument>, baseId: string, pages: PageDescriptor[]): Promise<void> {
  const original = doc.getPages().map((p) => p.ref);
  const taken = new Set<string>();
  const leaves = new Array<PDFRef>(pages.length);
  const firstCopies = new Map<string, number[]>();
  const repeats: number[] = [];
  pages.forEach((p, i) => {
    const key = `${p.sourceDocId}:${p.sourcePageIndex}`;
    if (taken.has(key)) repeats.push(i);
    else if (p.sourceDocId === baseId) leaves[i] = original[p.sourcePageIndex];
    else firstCopies.set(p.sourceDocId, [...(firstCopies.get(p.sourceDocId) ?? []), i]);
    taken.add(key);
  });
  // Repeats first: they must copy the untouched originals. One call each, or copies would share content arrays.
  for (const i of repeats) {
    const src = docs.get(pages[i].sourceDocId) as PDFDocument;
    leaves[i] = (await doc.copyPages(src, [pages[i].sourcePageIndex]))[0].ref;
  }
  for (const [sourceId, slots] of firstCopies) {
    const copied = await doc.copyPages(docs.get(sourceId) as PDFDocument, slots.map((i) => pages[i].sourcePageIndex));
    slots.forEach((slot, n) => (leaves[slot] = copied[n].ref));
  }
  setPageOrder(doc, leaves, original.some((r) => !leaves.includes(r)));
}

/* ---------- Forms ---------- */

const FIELD_STYLE = { fontFamily: 'Helvetica', bold: false, italic: false } as const;

/** Writes answers into the PDF's own fields. */
async function fillForm(doc: PDFDocument, answers: FormFieldOverlay[]): Promise<void> {
  if (answers.length === 0) return;
  const form = doc.getForm();
  form.deleteXFA();
  const fonts = new FontBook(doc);
  for (const answer of answers) {
    const field = form.getFieldMaybe(answer.name);
    const value = String(answer.value);
    if (field instanceof PDFTextField) {
      field.setText(value || undefined);
      field.updateAppearances(await fonts.forValue(value, FIELD_STYLE));
    } else if (field instanceof PDFCheckBox) {
      if (answer.value) field.check();
      else field.uncheck();
      field.updateAppearances();
    } else if (field instanceof PDFRadioGroup) {
      // pdf.js reports the appearance state; pdf-lib wants the option label for it.
      const states = field.acroField.getOnValues().map((n) => n.decodeText());
      const option = field.getOptions()[states.indexOf(value)] ?? value;
      if (value) field.select(option);
      else field.clear();
      field.updateAppearances();
    } else if (field instanceof PDFDropdown || field instanceof PDFOptionList) {
      if (value) field.select(value);
      else field.clear();
      field.updateAppearances(await fonts.forValue(value, FIELD_STYLE));
    }
  }
}

async function createFields(doc: PDFDocument, items: { page: PDFPage; field: FormFieldOverlay }[], fonts: FontBook): Promise<void> {
  if (items.length === 0) return;
  const form = doc.getForm();
  const names = new Set(form.getFields().map((f) => f.getName()));
  for (const { page, field: f } of items) {
    let name = f.name.replace(/\./g, '_').trim() || 'Field';
    for (let i = 2, base = name; names.has(name); i++) name = `${base}_${i}`;
    names.add(name);
    const { w, h } = visualSize(f.rect, f.rot);
    const options = f.options ?? [];
    const value = typeof f.value === 'string' ? f.value : '';
    const font = await fonts.forValue(value + options.join(''), FIELD_STYLE);
    const place = {
      x: f.rect.x, y: f.rect.y, width: w, height: h, rotate: degrees(f.rot), font,
      borderWidth: 1, borderColor: rgb(0.45, 0.5, 0.58), backgroundColor: rgb(1, 1, 1), textColor: rgb(0.05, 0.07, 0.1),
    };
    const created =
      f.fieldType === 'checkbox' ? form.createCheckBox(name)
      : f.fieldType === 'dropdown' ? form.createDropdown(name)
      : form.createTextField(name);
    if (f.required) created.enableRequired();
    if (f.fieldType === 'date') markAsDate(doc, created);
    if (created instanceof PDFTextField && f.multiline) created.enableMultiline();
    if (created instanceof PDFDropdown) created.setOptions(options);
    created.addToPage(page, place as never);
    created.acroField.getWidgets()[0].setRectangle({ x: f.rect.x, y: f.rect.y, width: f.rect.width, height: f.rect.height });
    if (created instanceof PDFCheckBox) {
      if (f.value) created.check();
    } else {
      created.setFontSize(Math.min(12, Math.max(5, h * 0.62)));
      if (created instanceof PDFTextField && value) created.setText(value);
      if (created instanceof PDFDropdown && options.includes(value)) created.select(value);
    }
    if (created instanceof PDFCheckBox) created.updateAppearances();
    else created.updateAppearances(font);
  }
}

/** The standard Acrobat date actions: readers that know them offer a calendar and reject other text. */
function markAsDate(doc: PDFDocument, field: PDFField): void {
  const run = (code: string) => doc.context.obj({ S: 'JavaScript', JS: PDFString.of(code) });
  field.acroField.dict.set(PDFName.of('AA'), doc.context.obj({
    F: run(`AFDate_FormatEx("${DATE_FORMAT}");`), K: run(`AFDate_KeystrokeEx("${DATE_FORMAT}");`),
  }));
}

/* ---------- Page objects ---------- */

async function drawSignature(doc: PDFDocument, page: PDFPage, s: SignaturePlacement): Promise<void> {
  if (s.pngDataUrl) {
    const img = await doc.embedPng(s.pngDataUrl);
    return inLocalFrame(page, s, (height, width) => page.drawImage(img, { x: 0, y: 0, width, height }));
  }
  const color = hexColor(s.strokeColorHex);
  inLocalFrame(page, s, (h, w) => {
    const scale = w / SIGNATURE_VIEW;
    // pdf-lib scales the border along with the path.
    page.drawSvgPath(s.svgPathData ?? '', {
      x: 0, y: h, scale, color, borderWidth: s.strokeWidthPt / scale, borderColor: s.strokeWidthPt ? color : undefined,
    });
  });
}

function inLocalFrame(page: PDFPage, o: { rect: PdfRect; rot: Rotation }, draw: (h: number, w: number) => void): void {
  const { w, h } = visualSize(o.rect, o.rot);
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...localToPdf(o.rect, o.rot)));
  draw(h, w);
  page.pushOperators(popGraphicsState());
}

async function drawTextEdit(page: PDFPage, o: InlineTextEdit, fonts: FontBook): Promise<void> {
  if (o.coverRect) page.drawRectangle({ ...o.coverRect, color: hexColor(o.sampledBgHex) });
  const lines: { y: number; runs: { text: string; font: PDFFont }[] }[] = [];
  const { h } = visualSize(o.rect, o.rot);
  for (let i = 0; i < o.lines.length; i++) {
    const runs = [];
    for (const r of splitRuns(o.lines[i], o.fontFamily)) runs.push({ text: r.text, font: await fonts.get(r.font, o) });
    lines.push({ y: h - o.fittedSizePt * (o.lineHeightMultiplier * i + BASELINE), runs });
  }
  inLocalFrame(page, o, () => {
    for (const line of lines) {
      let x = 0;
      for (const { text, font } of line.runs) {
        page.drawText(text, { x, y: line.y, size: o.fittedSizePt, font, color: hexColor(o.textColorHex) });
        x += font.widthOfTextAtSize(text, o.fittedSizePt);
      }
    }
  });
}

/** Writes standard PDF annotations with an appearance, so other readers show and edit them. */
function addAnnotation(doc: PDFDocument, page: PDFPage, o: AnnotationOverlay): void {
  const { context } = doc;
  const { x, y, width: w, height: h } = annotationRect(o);
  const c = hexColor(o.colorHex);
  const C = [c.red, c.green, c.blue];
  const f = (n: number) => +n.toFixed(2);
  const common = { Type: 'Annot', Rect: [x, y, x + w, y + h], C, F: 4, CA: o.opacity };
  const look = { ca: o.opacity, CA: o.opacity, BM: o.kind === 'highlight' ? BlendMode.Multiply : BlendMode.Normal };
  const form = (content: string) =>
    context.register(
      context.flateStream(`/G gs ${content}`, { Type: 'XObject', Subtype: 'Form', BBox: [x, y, x + w, y + h], Resources: { ExtGState: { G: look } } }),
    );
  let dict;
  if (o.kind === 'highlight') {
    const lines = o.lineRects ?? [annotationRect(o)];
    const quads = lines.flatMap((r) => [r.x, r.y + r.height, r.x + r.width, r.y + r.height, r.x, r.y, r.x + r.width, r.y]);
    const boxes = lines.map((r) => `${f(r.x)} ${f(r.y)} ${f(r.width)} ${f(r.height)} re f`).join('\n');
    const ap = form(`${C.map(f).join(' ')} rg\n${boxes}`);
    dict = context.obj({ ...common, Subtype: 'Highlight', QuadPoints: quads, AP: { N: ap } });
  } else if (o.kind === 'ink') {
    const points = o.points ?? [];
    const ap = form(`${C.map(f).join(' ')} RG ${o.strokeWidthPt} w ${LineCapStyle.Round} J 1 j\n${inkPath(points, INK_TENSION, 'pdf')}`);
    dict = context.obj({ ...common, Subtype: 'Ink', InkList: [points.flatMap((p) => [p.x, p.y])], BS: { W: o.strokeWidthPt }, AP: { N: ap } });
  } else {
    const ap = form(
      `${C.map(f).join(' ')} rg 0.2 0.2 0.2 RG 0.6 w ${f(x + 1)} ${f(y + 1)} ${f(w - 2)} ${f(h - 2)} re B\n` +
        [0.7, 0.5, 0.3].map((k) => `${f(x + w * 0.25)} ${f(y + h * k)} m ${f(x + w * 0.75)} ${f(y + h * k)} l S`).join('\n'),
    );
    dict = context.obj({ ...common, Subtype: 'Text', Name: 'Note', Contents: PDFHexString.fromText(o.noteText ?? ''), AP: { N: ap } });
  }
  page.node.addAnnot(context.register(dict));
}
