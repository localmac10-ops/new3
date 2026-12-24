import {
  BlendMode, concatTransformationMatrix, degrees, LineCapStyle, PDFDocument, PDFHexString, PDFName, popGraphicsState,
  pushGraphicsState, rgb, type PDFFont, type PDFPage, type PDFRef, type RGB,
  PDFCheckBox, PDFDropdown, PDFOptionList, PDFRadioGroup, PDFTextField,
} from 'pdf-lib';
import type { DocContent, FieldObject, PageRef, PdfObject, Rect, SourceMeta, TextObject } from '../types/pdf';
import { localToPdf, pageRotation, visualSize } from './coordinates';
import { loadPdf, reconcileForm, savePdf, setPageOrder, stripMetadata } from './pdfOps';
import { FontBook, splitRuns } from '../engines/fontEngine';
import { LINE_HEIGHT } from '../engines/textLayout';
import { drawStamps } from '../engines/stampEngine';
import { INK_TENSION, inkPath } from '../engines/annotationEngine';

export interface ExportOptions {
  flattenForms?: boolean;
  stripMetadata?: boolean;
  /** Export only these pages, in this order. */
  pages?: PageRef[];
}

export type ReadSource = (src: SourceMeta) => Promise<Uint8Array>;

export function hexColor(hex: string): RGB {
  const n = parseInt(hex.slice(1), 16);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

/** Applies every pending edit and returns a finished PDF. Redaction marks are refused, never drawn as boxes. */
export async function buildPdf(content: DocContent, read: ReadSource, opts: ExportOptions = {}): Promise<Uint8Array<ArrayBuffer>> {
  const pages = opts.pages ?? content.pages;
  if (pages.length === 0) throw new Error('The document has no pages.');
  const used = new Set(pages.map((p) => p.sourceId));
  const baseId = used.has(content.primaryId) ? content.primaryId : pages[0].sourceId;

  const docs = new Map<string, PDFDocument>();
  for (const id of used) {
    const doc = await loadPdf(await read(content.sources[id]));
    await fillForm(doc, id, content.formValues);
    docs.set(id, doc);
  }
  const doc = docs.get(baseId) as PDFDocument;
  await composePages(doc, docs, baseId, pages);
  reconcileForm(doc);

  const fonts = new FontBook(doc);
  const byPage = new Map<string, PdfObject[]>();
  for (const o of content.objects) byPage.set(o.pageId, [...(byPage.get(o.pageId) ?? []), o]);
  const newFields: { page: PDFPage; field: FieldObject }[] = [];
  for (let i = 0; i < pages.length; i++) {
    const page = doc.getPage(i);
    const ref = pages[i];
    if (ref.rotation !== 0) page.setRotation(degrees(pageRotation(ref)));
    for (const o of byPage.get(ref.id) ?? []) {
      if (o.kind === 'field') newFields.push({ page, field: o });
      else await drawObject(doc, page, o, fonts);
    }
    await drawStamps(page, ref, content.stamps, i, pages.length, fonts);
  }
  await createFields(doc, newFields, fonts);
  if (opts.flattenForms && doc.catalog.has(PDFName.of('AcroForm'))) {
    doc.getForm().flatten({ updateFieldAppearances: false });
  }
  if (opts.stripMetadata) stripMetadata(doc);
  return savePdf(doc);
}

async function composePages(doc: PDFDocument, docs: Map<string, PDFDocument>, baseId: string, pages: PageRef[]): Promise<void> {
  const original = doc.getPages().map((p) => p.ref);
  const taken = new Set<string>();
  const leaves = new Array<PDFRef>(pages.length);
  const firstCopies = new Map<string, number[]>();
  const repeats: number[] = [];
  pages.forEach((p, i) => {
    const key = `${p.sourceId}:${p.sourceIndex}`;
    if (taken.has(key)) repeats.push(i);
    else if (p.sourceId === baseId) leaves[i] = original[p.sourceIndex];
    else firstCopies.set(p.sourceId, [...(firstCopies.get(p.sourceId) ?? []), i]);
    taken.add(key);
  });
  // Repeats first: they must copy the untouched originals. One call each, or copies would share content arrays.
  for (const i of repeats) {
    const src = docs.get(pages[i].sourceId) as PDFDocument;
    leaves[i] = (await doc.copyPages(src, [pages[i].sourceIndex]))[0].ref;
  }
  for (const [sourceId, slots] of firstCopies) {
    const copied = await doc.copyPages(docs.get(sourceId) as PDFDocument, slots.map((i) => pages[i].sourceIndex));
    slots.forEach((slot, n) => (leaves[slot] = copied[n].ref));
  }
  setPageOrder(doc, leaves, original.some((r) => !leaves.includes(r)));
}

/* ---------- Forms ---------- */

export const formKey = (sourceId: string, name: string) => `${sourceId}:${name}`;

async function fillForm(doc: PDFDocument, sourceId: string, values: Record<string, string>): Promise<void> {
  const prefix = `${sourceId}:`;
  const mine = Object.entries(values).filter(([k]) => k.startsWith(prefix));
  if (mine.length === 0) return;
  const form = doc.getForm();
  form.deleteXFA();
  const fonts = new FontBook(doc);
  const style = { font: 'sans', bold: false, italic: false } as const;
  for (const [key, value] of mine) {
    const field = form.getFieldMaybe(key.slice(prefix.length));
    if (field instanceof PDFTextField) {
      field.setText(value || undefined);
      field.updateAppearances(await fonts.forValue(value, style));
    } else if (field instanceof PDFCheckBox) {
      if (value && value !== 'Off') field.check();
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
      field.updateAppearances(await fonts.forValue(value, style));
    }
  }
}

async function createFields(doc: PDFDocument, items: { page: PDFPage; field: FieldObject }[], fonts: FontBook): Promise<void> {
  if (items.length === 0) return;
  const form = doc.getForm();
  const names = new Set(form.getFields().map((f) => f.getName()));
  const style = { font: 'sans', bold: false, italic: false } as const;
  for (const { page, field: f } of items) {
    let name = f.name.replace(/\./g, '_').trim() || 'Field';
    for (let i = 2, base = name; names.has(name); i++) name = `${base}_${i}`;
    names.add(name);
    const { w, h } = visualSize(f.rect, f.rot);
    const font = await fonts.forValue(f.value + f.options.join(''), style);
    const place = {
      x: f.rect.x, y: f.rect.y, width: w, height: h, rotate: degrees(f.rot), font,
      borderWidth: 1, borderColor: rgb(0.45, 0.5, 0.58), backgroundColor: rgb(1, 1, 1), textColor: rgb(0.05, 0.07, 0.1),
    };
    const created =
      f.fieldType === 'text' ? form.createTextField(name)
      : f.fieldType === 'checkbox' ? form.createCheckBox(name)
      : form.createDropdown(name);
    if (created instanceof PDFTextField && f.multiline) created.enableMultiline();
    if (created instanceof PDFDropdown) created.setOptions(f.options);
    created.addToPage(page, place as never);
    created.acroField.getWidgets()[0].setRectangle({ x: f.rect.x, y: f.rect.y, width: f.rect.w, height: f.rect.h });
    if (created instanceof PDFCheckBox) {
      if (f.value) created.check();
    } else {
      created.setFontSize(Math.min(12, Math.max(5, h * 0.62)));
      if (created instanceof PDFTextField && f.value) created.setText(f.value);
      if (created instanceof PDFDropdown && f.options.includes(f.value)) created.select(f.value);
    }
    if (created instanceof PDFCheckBox) created.updateAppearances();
    else created.updateAppearances(font);
  }
}

/* ---------- Page objects ---------- */

async function drawObject(doc: PDFDocument, page: PDFPage, o: Exclude<PdfObject, FieldObject>, fonts: FontBook): Promise<void> {
  switch (o.kind) {
    case 'redact':
      throw new Error('Apply or remove the redaction marks first. A mark alone does not remove anything.');
    case 'text':
      return drawTextObject(page, o, fonts);
    case 'signature':
      return inLocalFrame(page, o, (h, w) => {
        page.drawSvgPath(o.path, { x: 0, y: h, scale: w / o.viewW, color: hexColor(o.color), borderWidth: 0 });
      });
    case 'image': {
      const img = await doc.embedPng(o.png);
      return inLocalFrame(page, o, (height, width) => page.drawImage(img, { x: 0, y: 0, width, height }));
    }
    case 'highlight':
    case 'ink':
    case 'note':
      addAnnotation(doc, page, o);
  }
}

function inLocalFrame(page: PDFPage, o: { rect: Rect; rot: PdfObject['rot'] }, draw: (h: number, w: number) => void): void {
  const { w, h } = visualSize(o.rect, o.rot);
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...localToPdf(o.rect, o.rot)));
  draw(h, w);
  page.pushOperators(popGraphicsState());
}

async function drawTextObject(page: PDFPage, o: TextObject, fonts: FontBook): Promise<void> {
  if (o.cover) {
    const { x, y, w, h } = o.cover.rect;
    page.drawRectangle({ x, y, width: w, height: h, color: hexColor(o.cover.color) });
  }
  const lines: { y: number; runs: { text: string; font: PDFFont }[] }[] = [];
  const { h } = visualSize(o.rect, o.rot);
  for (let i = 0; i < o.lines.length; i++) {
    const runs = [];
    for (const r of splitRuns(o.lines[i])) runs.push({ text: r.text, font: await fonts.get(r.font, o) });
    lines.push({ y: h - o.size * (LINE_HEIGHT * i + 0.95), runs });
  }
  inLocalFrame(page, o, () => {
    for (const line of lines) {
      let x = 0;
      for (const { text, font } of line.runs) {
        page.drawText(text, { x, y: line.y, size: o.size, font, color: hexColor(o.color) });
        x += font.widthOfTextAtSize(text, o.size);
      }
    }
  });
}

/** Writes standard PDF annotations with an appearance, so other readers show and edit them. */
function addAnnotation(doc: PDFDocument, page: PDFPage, o: Extract<PdfObject, { kind: 'highlight' | 'ink' | 'note' }>): void {
  const { context } = doc;
  const { x, y, w, h } = o.rect;
  const c = hexColor(o.color);
  const C = [c.red, c.green, c.blue];
  const f = (n: number) => +n.toFixed(2);
  const common = { Type: 'Annot', Rect: [x, y, x + w, y + h], C, F: 4 };
  const form = (content: string, resources = {}) =>
    context.register(
      context.flateStream(content, { Type: 'XObject', Subtype: 'Form', BBox: [x, y, x + w, y + h], Resources: resources }),
    );
  let dict;
  if (o.kind === 'highlight') {
    const quads = o.rects.flatMap((r) => [r.x, r.y + r.h, r.x + r.w, r.y + r.h, r.x, r.y, r.x + r.w, r.y]);
    const boxes = o.rects.map((r) => `${f(r.x)} ${f(r.y)} ${f(r.w)} ${f(r.h)} re f`).join('\n');
    const ap = form(`/G gs ${C.map(f).join(' ')} rg\n${boxes}`, { ExtGState: { G: { BM: BlendMode.Multiply, ca: 1 } } });
    dict = context.obj({ ...common, Subtype: 'Highlight', QuadPoints: quads, AP: { N: ap } });
  } else if (o.kind === 'ink') {
    const list = o.strokes.map((s) => s.map((v, i) => v + (i % 2 ? y : x)));
    const path = list.map((s) => inkPath(s, INK_TENSION, 'pdf')).join('\n');
    const ap = form(`${C.map(f).join(' ')} RG ${o.width} w ${LineCapStyle.Round} J 1 j\n${path}`);
    dict = context.obj({ ...common, Subtype: 'Ink', InkList: list, BS: { W: o.width }, AP: { N: ap } });
  } else {
    const ap = form(
      `${C.map(f).join(' ')} rg 0.2 0.2 0.2 RG 0.6 w ${f(x + 1)} ${f(y + 1)} ${f(w - 2)} ${f(h - 2)} re B\n` +
        [0.7, 0.5, 0.3].map((k) => `${f(x + w * 0.25)} ${f(y + h * k)} m ${f(x + w * 0.75)} ${f(y + h * k)} l S`).join('\n'),
    );
    dict = context.obj({ ...common, Subtype: 'Text', Name: 'Note', Contents: PDFHexString.fromText(o.text), AP: { N: ap } });
  }
  page.node.addAnnot(context.register(dict));
}
