import { describe, expect, it } from 'vitest';
import { PDFCheckBox, PDFDocument, PDFName, PDFRawStream, PDFTextField, type PDFRef } from 'pdf-lib';
import type { FieldObject, PdfObject } from '../../src/types/pdf';
import { buildPdf, formKey } from '../../src/core/pdfExporter';
import { loadPdf, savePdf } from '../../src/core/pdfOps';
import { duplicatePages, everyN, movePages, nudgePages, parseRanges, rotatePages } from '../../src/engines/organizerEngine';
import { compressPdf, contentTokens, imagePlacements, neverBloat, undoPredictor } from '../../src/engines/compressionEngine';
import { addInvisibleFont, addTextLayer } from '../../src/engines/ocrEngine';
import { findMatches } from '../../src/engines/redactionMarks';
import { DEFAULT_NUMBERING, DEFAULT_WATERMARK } from '../../src/engines/stampLayout';
import { BLACK_JPEG, contentFor, job, pageRef, textOf, textPdf } from './helpers';

const refs = (source: string, n: number) => Array.from({ length: n }, (_, i) => pageRef({ id: `${source}${i}`, sourceId: source, sourceIndex: i }));
const reader = (files: Record<string, Uint8Array>) => async (s: { id: string }) => files[s.id].slice();
const make = async (pages: string[]) => (await textPdf(pages)).save();

describe('organizer', () => {
  it('parses ranges and rejects nonsense', () => {
    expect(parseRanges('1-3, 5, 8-', 9)).toEqual([[0, 1, 2], [4], [7, 8]]);
    expect(everyN(5, 2)).toEqual([[0, 1], [2, 3], [4]]);
    for (const bad of ['', '0', '4-2', '1-99', 'x', '-']) expect(() => parseRanges(bad, 9), bad).toThrow();
  });

  it('moves, nudges, rotates and duplicates selections', () => {
    const p = refs('a', 4);
    const order = (x: typeof p) => x.map((q) => q.sourceIndex).join('');
    expect(order(movePages(p, new Set(['a0', 'a2']), 4))).toBe('1302');
    expect(order(nudgePages(p, new Set(['a1']), 1))).toBe('0213');
    expect(order(nudgePages(p, new Set(['a0']), -1))).toBe('0123');
    expect(rotatePages(p, new Set(['a1']), 270)[1].rotation).toBe(270);
    const dup = duplicatePages(p, new Set(['a1']));
    expect(order(dup)).toBe('01123');
    expect(new Set(dup.map((q) => q.id)).size).toBe(5);
  });

  it('merges, reorders, repeats and removes pages in the written file', async () => {
    const files = { a: await make(['A1', 'A2 confidential', 'A3']), b: await make(['B1', 'B2']) };
    const [a, b] = [refs('a', 3), refs('b', 2)];
    const pages = [b[1], a[2], a[0], { ...a[0], id: 'again', rotation: 90 as const }, b[0]];
    const out = await buildPdf(contentFor({ a: 3, b: 2 }, pages), reader(files));
    expect(await textOf(out)).toEqual(['B2', 'A3', 'A1', 'A1', 'B1']);
    const doc = await PDFDocument.load(out);
    expect(doc.getPages().map((p) => p.getRotation().angle)).toEqual([0, 0, 0, 90, 0]);
    // The dropped page is really gone, not just unlinked.
    const streams = doc.context.enumerateIndirectObjects().filter(([, o]) => o.toString().includes('/Type /Page\n'));
    expect(streams).toHaveLength(5);
  });
});

describe('export', () => {
  it('fills, creates and flattens form fields', async () => {
    const src = await textPdf(['Form']);
    const form = src.getForm();
    form.createTextField('name').addToPage(src.getPage(0), { x: 50, y: 500, width: 200, height: 20 });
    form.createCheckBox('agree').addToPage(src.getPage(0), { x: 50, y: 460, width: 16, height: 16 });
    const field: FieldObject = { id: 'f', pageId: 'a0', kind: 'field', rot: 0, rect: { x: 50, y: 300, w: 200, h: 24 }, fieldType: 'text', name: 'city', options: [], multiline: false, value: 'दिल्ली' };
    const content = { ...contentFor({ a: 1 }, refs('a', 1)), objects: [field], formValues: { [formKey('a', 'name')]: 'Asha', [formKey('a', 'agree')]: 'Yes' } };
    const files = { a: await src.save() };
    const filled = (await PDFDocument.load(await buildPdf(content, reader(files)))).getForm();
    expect((filled.getField('name') as PDFTextField).getText()).toBe('Asha');
    expect((filled.getField('city') as PDFTextField).getText()).toBe('दिल्ली');
    expect((filled.getField('agree') as PDFCheckBox).isChecked()).toBe(true);

    const flat = await buildPdf(content, reader(files), { flattenForms: true });
    expect((await PDFDocument.load(flat)).getForm().getFields()).toHaveLength(0);
    expect((await textOf(flat))[0]).toContain('Asha');
  });

  it('writes text, stamps and standard annotations', async () => {
    const base = { pageId: 'a0', rot: 0 as const };
    const objects: PdfObject[] = [
      { ...base, id: 't', kind: 'text', rect: { x: 50, y: 400, w: 300, h: 20 }, text: 'Paid ₹500', lines: ['Paid ₹500'], size: 14, wantedSize: 14, font: 'sans', bold: false, italic: false, color: '#111827', cover: null },
      { ...base, id: 'h', kind: 'highlight', rect: { x: 50, y: 690, w: 90, h: 20 }, rects: [{ x: 50, y: 690, w: 90, h: 20 }], color: '#FFE066' },
      { ...base, id: 'i', kind: 'ink', rect: { x: 50, y: 200, w: 60, h: 30 }, strokes: [[0, 0, 30, 30, 60, 0]], width: 2, color: '#E5283C' },
      { ...base, id: 'n', kind: 'note', rect: { x: 400, y: 700, w: 20, h: 20 }, text: 'जाँचें', color: '#FFE066' },
    ];
    const content = { ...contentFor({ a: 2 }, refs('a', 2)), objects, stamps: { watermark: { ...DEFAULT_WATERMARK, text: 'DRAFT' }, numbering: { ...DEFAULT_NUMBERING, format: 'Page {n} of {total}' } } };
    const out = await buildPdf(content, reader({ a: await make(['One', 'Two']) }));
    const [one, two] = await textOf(out);
    for (const t of ['One', 'Paid ₹500', 'DRAFT', 'Page 1 of 2']) expect(one).toContain(t);
    expect(two).toContain('Page 2 of 2');
    const { openWithPdfjs, closePdfjs } = await import('../../src/core/pdfLoader');
    const doc = await openWithPdfjs(out.slice());
    const annots = await (await doc.getPage(1)).getAnnotations();
    await closePdfjs(doc);
    expect(annots.map((a) => a.subtype).sort()).toEqual(['Highlight', 'Ink', 'Text']);
    expect(annots.find((a) => a.subtype === 'Text')?.contentsObj.str).toBe('जाँचें');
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
      return { text, x0, y0: 280 + x0 * slope + wobble, x1, y1: 281 + x1 * slope - wobble, height: 40, confidence: 90 };
    });
    addTextLayer(page, addInvisibleFont(doc), pageRef(), { lines: [line], text: '', confidence: 90 }, 2);
    const { openWithPdfjs, closePdfjs, glyphsOfPdfPage, linesOfPdfPage } = await import('../../src/core/pdfLoader');
    const pdf = await openWithPdfjs(await doc.save());
    const pdfPage = await pdf.getPage(1);
    const { items } = await pdfPage.getTextContent();
    const [lines, glyphs] = [await linesOfPdfPage(pdfPage), await glyphsOfPdfPage(pdfPage)];
    await closePdfjs(pdf);
    // Redacting the last word of a tilted scan covers its full width.
    const [paid] = findMatches(lines, glyphs, /paid/g);
    expect(paid.rect.x).toBeLessThan(line[3].x0 / 2);
    expect(paid.rect.x + paid.rect.w).toBeGreaterThan(line[3].x1 / 2);
    expect(paid.rect.h).toBeLessThan(35);
    expect(items.map((i) => ('str' in i ? i.str + (i.hasEOL ? '|' : '') : '')).join('').replace(/ +/g, ' ')).toBe('Customer number 48213 paid');
  });

  it('stores Hindi and English invisibly in exact Unicode order', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([600, 800]);
    const font: PDFRef = addInvisibleFont(doc);
    const word = (text: string, x0: number, x1: number, y: number) => ({ text, x0, y0: y, x1, y1: y, height: 30, confidence: 90 });
    const lines = [[word('किताब', 100, 200, 200), word('की', 220, 260, 200), word('क़ीमत', 280, 380, 200)], [word('Total', 100, 190, 300), word('₹500', 210, 300, 300)]];
    addTextLayer(page, font, pageRef(), { lines, text: '', confidence: 90 }, 2);
    const { openWithPdfjs, closePdfjs } = await import('../../src/core/pdfLoader');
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
