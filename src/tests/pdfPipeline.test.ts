import { describe, expect, it } from 'vitest';
import { PDFCheckBox, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFTextField, type PDFRef } from 'pdf-lib';
import type { AnnotationOverlay, FormFieldOverlay, InlineTextEdit, SignaturePlacement, StampConfig } from '../types/pdf';
import { existingFieldId, NO_STAMPS } from '../core/docContent';
import { isoToPdfDate, isPlainDateFormat, pdfDateToIso } from '../core/dateFormat';
import { buildPdf } from '../core/pdfExporter';
import { loadPdf, savePdf } from '../core/pdfOps';
import { compressPdf, contentTokens, imagePlacements, neverBloat, PRESETS, undoPredictor } from '../core/compressionEngine';
import { addInvisibleFont, addTextLayer } from '../core/ocrEngine';
import { findMatches } from '../core/redactionMarks';
import { BLACK_JPEG, contentFor, job, pageRef, refs, textOf, textPdf } from './helpers';

const reader = (files: Record<string, Uint8Array>) => async (s: { id: string }) => files[s.id].slice();
const make = async (pages: string[]) => (await textPdf(pages)).save();

describe('export', () => {
  it('fills, creates and flattens form fields', async () => {
    const src = await textPdf(['Form']);
    const form = src.getForm();
    form.createTextField('name').addToPage(src.getPage(0), { x: 50, y: 500, width: 200, height: 20 });
    form.createCheckBox('agree').addToPage(src.getPage(0), { x: 50, y: 460, width: 16, height: 16 });
    const base = { pageId: 'a0', rot: 0 as const, rect: { x: 50, y: 300, width: 200, height: 24 } };
    const answer = (name: string, fieldType: FormFieldOverlay['fieldType'], value: string | boolean): FormFieldOverlay =>
      ({ ...base, id: existingFieldId('a', name), name, fieldType, value, fromExistingPdf: true });
    const formFields: FormFieldOverlay[] = [
      { ...base, id: 'f', fieldType: 'text', name: 'city', value: 'दिल्ली', required: true },
      { ...base, id: 'd', fieldType: 'date', name: 'born', value: '25/12/1990' },
      answer('name', 'text', 'Asha'), answer('agree', 'checkbox', true),
    ];
    const content = { ...contentFor({ a: 1 }, refs('a', 1)), formFields };
    const files = { a: await src.save() };
    const filled = (await PDFDocument.load(await buildPdf(content, reader(files)))).getForm();
    expect((filled.getField('name') as PDFTextField).getText()).toBe('Asha');
    expect((filled.getField('city') as PDFTextField).getText()).toBe('दिल्ली');
    expect((filled.getField('agree') as PDFCheckBox).isChecked()).toBe(true);
    expect(['city', 'born', 'name'].map((n) => filled.getField(n).isRequired())).toEqual([true, false, false]);
    expect((filled.getField('born') as PDFTextField).getText()).toBe('25/12/1990');

    // Read back, the date field is a date field, not plain text.
    const { formFieldsOfPdfPage, openWithPdfjs, closePdfjs } = await import('../core/pdfLoader');
    const pdf = await openWithPdfjs(await buildPdf(content, reader(files)));
    const read = await formFieldsOfPdfPage(await pdf.getPage(1));
    await closePdfjs(pdf);
    expect(read.find((f) => f.name === 'born')).toMatchObject({ type: 'date', dateFormat: 'dd/mm/yyyy', value: '25/12/1990' });
    expect(read.find((f) => f.name === 'city')).toMatchObject({ type: 'text', dateFormat: null, required: true });

    const flat = await buildPdf(content, reader(files), { flattenForms: true });
    expect((await PDFDocument.load(flat)).getForm().getFields()).toHaveLength(0);
    expect((await textOf(flat))[0]).toContain('Asha');
  });

  it('writes text, stamps and standard annotations', async () => {
    const base = { pageId: 'a0', rot: 0 as const };
    const textEdits: InlineTextEdit[] = (['Helvetica', 'NotoSans'] as const).map((fontFamily, i) => ({
      ...base, id: `t${i}`, rect: { x: 50, y: 400 - i * 60, width: 300, height: 20 }, originalText: '', newText: 'Paid ₹500', lines: ['Paid ₹500'], isNewBlock: true,
      fittedSizePt: 14, fontSizePt: 14, fontFamily, bold: false, italic: false, textColorHex: '#111827', sampledBgHex: '#FFFFFF', lineHeightMultiplier: 1.2, autoExpandHeight: true,
    }));
    const annotations: AnnotationOverlay[] = [
      { ...base, id: 'h', kind: 'highlight', rect: { x: 50, y: 690, width: 90, height: 20 }, lineRects: [{ x: 50, y: 690, width: 90, height: 20 }], colorHex: '#FFE066', opacity: 0.4 },
      { ...base, id: 'i', kind: 'ink', points: [{ x: 50, y: 200 }, { x: 80, y: 230 }, { x: 110, y: 200 }], strokeWidthPt: 2, colorHex: '#E5283C', opacity: 1 },
      { ...base, id: 'n', kind: 'note', rect: { x: 400, y: 700, width: 20, height: 20 }, noteText: 'जाँचें', colorHex: '#FFE066', opacity: 1 },
    ];
    const signatures: SignaturePlacement[] = [
      { ...base, id: 's', signatureId: 'x', kind: 'vector', svgPathData: 'M0 0L1000 0L1000 400Z', rect: { x: 300, y: 100, width: 100, height: 40 }, strokeColorHex: '#111827', strokeWidthPt: 1 },
    ];
    const stamps: StampConfig = { ...NO_STAMPS, watermarkText: 'DRAFT', pageNumberPosition: 'top-right', pageNumberFormat: 'Page {n} of {total}' };
    const content = { ...contentFor({ a: 2 }, refs('a', 2)), textEdits, annotations, signatures, stamps };
    const out = await buildPdf(content, reader({ a: await make(['One', 'Two']) }));
    const [one, two] = await textOf(out);
    for (const t of ['One', 'Paid ₹500', 'DRAFT', 'Page 1 of 2']) expect(one).toContain(t);
    expect(two).toContain('Page 2 of 2');
    const { openWithPdfjs, closePdfjs } = await import('../core/pdfLoader');
    const doc = await openWithPdfjs(out.slice());
    const annots = await (await doc.getPage(1)).getAnnotations();
    const fonts = new Set((await (await doc.getPage(1)).getTextContent()).items.flatMap((i) => ('str' in i && i.str.includes('Paid') ? [i.fontName] : [])));
    await closePdfjs(doc);
    expect(annots.map((a) => a.subtype).sort()).toEqual(['Highlight', 'Ink', 'Text']);
    expect(annots.find((a) => a.subtype === 'Text')?.contentsObj.str).toBe('जाँचें');
    expect(fonts.size).toBe(2); // Helvetica in one block, Noto Sans in the other
    // Ink sits where it was drawn, and transparency is in both the annotation and its picture.
    expect(annots.find((a) => a.subtype === 'Ink')?.rect).toEqual([48, 198, 112, 232]);
    const saved = await PDFDocument.load(out);
    const highlight = saved.context.enumerateIndirectObjects().map(([, o]) => o).find((o) => o instanceof PDFDict && o.get(PDFName.of('Subtype')) === PDFName.of('Highlight')) as PDFDict;
    expect(highlight.lookup(PDFName.of('CA'), PDFNumber).asNumber()).toBe(0.4);
    const look = highlight.lookup(PDFName.of('AP'), PDFDict).lookup(PDFName.of('N')) as PDFRawStream;
    expect(look.dict.toString()).toContain('/ca 0.4');
  });

  it('reads and writes the dates PDF forms use, and refuses impossible ones', () => {
    expect(isoToPdfDate('2026-02-07', 'dd/mm/yyyy')).toBe('07/02/2026');
    expect(isoToPdfDate('2026-02-07', 'm-d-yyyy')).toBe('2-7-2026');
    expect(pdfDateToIso('07/02/2026', 'dd/mm/yyyy')).toBe('2026-02-07');
    for (const bad of ['31/02/2026', 'soon', '7/13/2026', '']) expect(pdfDateToIso(bad, 'dd/mm/yyyy'), bad).toBeNull();
    expect(['dd/mm/yyyy', 'yyyy-mm-dd', 'dd mmm yyyy', 'mm/yyyy', 'dd/mm/yy'].map(isPlainDateFormat)).toEqual([true, true, false, false, false]);
  });

  it('removes metadata on request', async () => {
    const src = await textPdf(['x']);
    src.setAuthor('Somebody');
    const out = await buildPdf(contentFor({ a: 1 }, refs('a', 1)), reader({ a: await src.save() }), { stripMetadata: true });
    expect(new TextDecoder('latin1').decode(out)).not.toContain('Somebody');
    expect((await loadPdf(out)).getAuthor()).toBeUndefined();
  });
});

describe('compression', () => {
  it('uses the agreed resolution and quality per level', () => {
    expect(PRESETS).toMatchObject({ screen: { dpi: 110, quality: 0.55 }, ebook: { dpi: 150, quality: 0.72 }, high: { dpi: 220, quality: 0.86 } });
  });
  it('never hands back a bigger file', async () => {
    const small = new Uint8Array([1, 2]);
    const big = new Uint8Array([1, 2, 3]);
    expect(neverBloat(small, big)).toEqual({ bytes: small, improved: false });
    const tight = await savePdf(await textPdf(['tiny']));
    const again = await compressPdf(tight, 'lossless', job);
    expect(again.after).toBeLessThanOrEqual(tight.length);
    expect(again.after).toBe(again.bytes.byteLength);
  });

  it('packs raw streams, merges duplicates and keeps the pages', async () => {
    const doc = await textPdf(['one', 'two']);
    for (const page of doc.getPages()) {
      // The same picture, embedded twice, plus an uncompressed blob.
      const image = await doc.embedJpg(new Uint8Array([...BLACK_JPEG]));
      page.drawImage(image, { x: 10, y: 10, width: 100, height: 100 });
      page.node.set(PDFName.of('PieceInfo'), doc.context.register(doc.context.stream('junk '.repeat(4000))));
    }
    const bytes = new Uint8Array(await doc.save());
    const r = await compressPdf(bytes, 'lossless', job);
    expect(r).toMatchObject({ improved: true, before: bytes.length });
    const images = (await loadPdf(r.bytes)).context.enumerateIndirectObjects().filter(([, o]) => o instanceof PDFRawStream && o.dict.get(PDFName.of('Subtype')) === PDFName.of('Image'));
    expect(images).toHaveLength(1);
    expect(await textOf(r.bytes)).toEqual(['one', 'two']);
  });

  it('measures how large an image is shown', async () => {
    const doc = await textPdf(['x']);
    doc.getPage(0).drawImage(await doc.embedJpg(BLACK_JPEG), { x: 0, y: 0, width: 144, height: 72 });
    const sizes = [...imagePlacements(await loadPdf(await doc.save())).values()] as { w: number; h: number }[];
    expect(sizes).toEqual([{ w: 144, h: 72 }]);
  });

  it('reads content streams with strings, dictionaries and inline images', () => {
    const src = '(a \\) Do) Tj <0Dff> Tj /Im1 <</A 1>> BI /W 1 ID \x00EIx\n EI Q 1.5 -2 cm % note\n/X Do';
    const tokens = [...contentTokens(Uint8Array.from(src, (c) => c.charCodeAt(0)))];
    expect(tokens.filter((t) => t === 'Do')).toHaveLength(1);
    expect(tokens.slice(-5)).toEqual([1.5, -2, 'cm', '/X', 'Do']);
  });

  it('undoes PNG prediction', () => {
    // Rows: Sub, Up, Average, Paeth. Every pixel is 10, 20, 30.
    const rows = [[1, 10, 10, 10], [2, 0, 0, 0], [3, 5, 5, 5], [4, 0, 0, 0]].flat();
    expect([...undoPredictor(Uint8Array.from(rows), 3, 1)]).toEqual([10, 20, 30, 10, 20, 30, 10, 20, 30, 10, 20, 30]);
  });
});

describe('OCR text layer', () => {
  it('keeps the words of a tilted scan on one line', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([600, 800]);
    const slope = Math.tan((1.6 * Math.PI) / 180);
    let x = 100;
    const line = ['Customer', 'number', '48213', 'paid'].map((text, i) => {
      const [x0, x1, wobble] = [x, x + text.length * 18, i % 2];
      x = x1 + 14;
      return { text, x0, y0: 280 + x0 * slope + wobble, x1, y1: 281 + x1 * slope - wobble, height: 40 };
    });
    addTextLayer(page, addInvisibleFont(doc), pageRef(), [line], 2);
    const { openWithPdfjs, closePdfjs, glyphsOfPdfPage, linesOfPdfPage } = await import('../core/pdfLoader');
    const pdf = await openWithPdfjs(await doc.save());
    const pdfPage = await pdf.getPage(1);
    const { items } = await pdfPage.getTextContent();
    const [lines, glyphs] = [await linesOfPdfPage(pdfPage), await glyphsOfPdfPage(pdfPage)];
    await closePdfjs(pdf);
    // Redacting the last word of a tilted scan covers its full width.
    const [paid] = findMatches(lines, glyphs, /paid/g);
    expect(paid.rect.x).toBeLessThan(line[3].x0 / 2);
    expect(paid.rect.x + paid.rect.width).toBeGreaterThan(line[3].x1 / 2);
    expect(paid.rect.height).toBeLessThan(35);
    expect(items.map((i) => ('str' in i ? i.str + (i.hasEOL ? '|' : '') : '')).join('').replace(/ +/g, ' ')).toBe('Customer number 48213 paid');
  });

  it('stores Hindi and English invisibly in exact Unicode order', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([600, 800]);
    const font: PDFRef = addInvisibleFont(doc);
    const word = (text: string, x0: number, x1: number, y: number) => ({ text, x0, y0: y, x1, y1: y, height: 30 });
    const lines = [[word('किताब', 100, 200, 200), word('की', 220, 260, 200), word('क़ीमत', 280, 380, 200)], [word('Total', 100, 190, 300), word('₹500', 210, 300, 300)]];
    addTextLayer(page, font, pageRef(), lines, 2);
    const { openWithPdfjs, closePdfjs } = await import('../core/pdfLoader');
    const pdf = await openWithPdfjs(await doc.save());
    const items = (await (await pdf.getPage(1)).getTextContent()).items.filter((i) => 'str' in i);
    await closePdfjs(pdf);
    const text = items.map((i) => i.str + (i.hasEOL ? '\n' : '')).join('');
    expect(text.replace(/ +/g, ' ')).toContain('किताब की क़ीमत');
    expect(text).toContain('Total ₹500');
    // 100 px at scale 2 is 50 pt from the left; y 200 px is 100 pt from the top.
    expect(items[0].transform[4]).toBeCloseTo(50, 0);
    expect(items[0].transform[5]).toBeCloseTo(700, 0);
  });
});
