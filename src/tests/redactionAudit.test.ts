import { describe, expect, it } from 'vitest';
import { degrees, PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFOperator, PDFRawStream, PDFString, StandardFonts, type PDFOperatorNames } from 'pdf-lib';
import type { PdfRect, TextLine } from '../types/pdf';
import { applyRedactions, auditRedaction } from '../core/redactionEngine';
import { needlesOf } from '../core/redactionTerms';
import { findMatches, literalPattern, notYetMarked, PATTERNS, searchSummary, textUnder } from '../core/redactionMarks';
import { contains } from '../core/coordinates';
import { buildPdf } from '../core/pdfExporter';
import { loadPdf } from '../core/pdfOps';
import { makeMark } from '../core/redactionMarks';
import { BLACK_JPEG, contentFor, pageRef, textOf, textPdf } from './helpers';

const line = (text: string, rect: PdfRect = { x: 0, y: 0, width: text.length * 10, height: 12 }, rot: TextLine['rot'] = 0): TextLine =>
  ({ text, rect, rot, size: 12, fontFamily: 'Helvetica', bold: false, italic: false }) as TextLine;
const area: PdfRect = { x: 40, y: 690, width: 300, height: 30 };

/** Two pages, a secret on the first, and copies of it everywhere a PDF can hide one. */
async function leakyPdf(): Promise<Uint8Array> {
  const doc = await textPdf(['Account 5555-1234-9999', 'Public page']);
  const { context, catalog } = doc;
  doc.setTitle('Account 5555-1234-9999');
  doc.setAuthor('Somebody');
  catalog.set(PDFName.of('Metadata'), context.register(context.stream('<x:xmpmeta>5555-1234-9999</x:xmpmeta>', { Type: 'Metadata', Subtype: 'XML' })));
  await doc.attach(new TextEncoder().encode('5555-1234-9999'), 'secret.txt');
  const item = context.obj({ Title: PDFString.of('Account 5555-1234-9999') });
  const root = context.register(context.obj({ Type: 'Outlines', Count: 1 }));
  item.set(PDFName.of('Parent'), root);
  const itemRef = context.register(item);
  (context.lookup(root) as PDFDict).set(PDFName.of('First'), itemRef);
  (context.lookup(root) as PDFDict).set(PDFName.of('Last'), itemRef);
  catalog.set(PDFName.of('Outlines'), root);
  const page = doc.getPage(0);
  page.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Text', Rect: [0, 0, 20, 20], Contents: PDFHexString.fromText('5555-1234-9999') })));
  const field = doc.getForm().createTextField('acct');
  field.setText('5555-1234-9999');
  field.addToPage(page, { x: 50, y: 100, width: 200, height: 20 });
  return doc.save();
}

describe('finding text', () => {
  /** Opens page 1 and returns what the Redact tool works with. */
  async function scan(doc: PDFDocument) {
    const { closePdfjs, glyphsOfPdfPage, linesOfPdfPage, openWithPdfjs } = await import('../core/pdfLoader');
    const pdf = await openWithPdfjs(await doc.save());
    const page = await pdf.getPage(1);
    const result = { lines: await linesOfPdfPage(page), glyphs: await glyphsOfPdfPage(page) };
    await closePdfjs(pdf);
    return result;
  }

  it('covers exactly the matched letters, however wide or narrow the text around them is', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const [before, secret, after] = ['illicit jilli lilt ', 'WWMMW MOWGAM', ' WWWWWWWWWW'];
    doc.addPage([600, 800]).drawText(before + secret + after, { x: 50, y: 700, size: 14, font });
    const { lines, glyphs } = await scan(doc);
    const [m] = findMatches(lines, glyphs, literalPattern(secret));
    const from = 50 + font.widthOfTextAtSize(before, 14);
    const to = from + font.widthOfTextAtSize(secret, 14);
    // Never less than the letters, never more than a quarter of a letter beyond them.
    expect(m.rect.x).toBeLessThan(from);
    expect(m.rect.x).toBeGreaterThan(from - 3.5);
    expect(m.rect.x + m.rect.width).toBeGreaterThan(to);
    expect(m.rect.x + m.rect.width).toBeLessThan(to + 3.5);
    expect(m.rect.y).toBeLessThan(697);
    expect(m.rect.y + m.rect.height).toBeGreaterThan(711);
    expect(textUnder(lines, glyphs, { ...m.rect })).toBe(secret);
  });

  it('follows spacing, stretching, kerning and nested transforms', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([600, 800]);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const key = page.node.newFontDictionary('F', font.ref);
    page.pushOperators(PDFOperator.of(`q 2 0 0 2 20 30 cm BT ${key} 10 Tf 3 Tc 5 Tw 80 Tz 20 200 Td [(ab) -500 (cd)] TJ 0 -40 Td (xy z) Tj ET Q` as PDFOperatorNames));
    const { glyphs } = await scan(doc);
    expect(glyphs.map((g) => g.text).join('')).toBe('abcdxyz');
    const w = (t: string) => font.widthOfTextAtSize(t, 10);
    // page x = 20 + 2 * (20 + 0.8 * (letters before + 3 per letter + 5 for the 500/1000 em gap))
    const c = glyphs[2];
    expect(c.from.x).toBeCloseTo(20 + 2 * (20 + 0.8 * (w('ab') + 6 + 5)), 1);
    expect(c.from.y).toBeCloseTo(30 + 2 * 200);
    const z = glyphs[6];
    expect(z.from.x).toBeCloseTo(20 + 2 * (20 + 0.8 * (w('xy ') + 9 + 5)), 1);
    expect([z.from.y, z.size]).toEqual([30 + 2 * 160, 20]);
  });

  it.each([90, 180, 270])('finds text written at %i degrees', async (angle) => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    doc.addPage([600, 600]).drawText('id ABCDE1234F end', { x: 300, y: 300, size: 12, font, rotate: degrees(angle) });
    const { lines, glyphs } = await scan(doc);
    const [m] = findMatches(lines, glyphs, PATTERNS.pan.re);
    const [a, b] = [font.widthOfTextAtSize('id ', 12), font.widthOfTextAtSize('id ABCDE1234F', 12)];
    const [dx, dy] = [Math.round(Math.cos((angle * Math.PI) / 180)), Math.round(Math.sin((angle * Math.PI) / 180))];
    for (const d of [a, b]) expect(contains(m.rect, { x: 300 + dx * d, y: 300 + dy * d })).toBe(true);
    expect(contains(m.rect, { x: 300 + dx * (b + 6), y: 300 + dy * (b + 6) })).toBe(false);
  });

  it('covers the whole line when the letters cannot be located', () => {
    const l = line('name Asha Verma');
    expect(findMatches([l], [], /Asha/g)).toEqual([{ rect: l.rect, text: 'Asha' }]);
  });

  it.each([
    ['email', 'write to a.b+c@mail.example.in now', ['a.b+c@mail.example.in']],
    ['phone', 'call +91 98765 43210 or 022-2345-6789', ['+91 98765 43210', '022-2345-6789']],
    ['phone', 'years 2019-2024, dated 12-05-2024, total 1,234,567.00', []],
    ['phone', 'US (415) 555-2671 or 415.555.2671, Paris +33 1 42 68 53 00, London +44 20 7946 0958', ['(415) 555-2671', '415.555.2671', '+33 1 42 68 53 00', '+44 20 7946 0958']],
    ['phone', 'version 12.05.2024 of 100.200.3000.1', []],
    ['card', 'card 4111 1111 1111 1111 ok', ['4111 1111 1111 1111']],
    ['aadhaar', 'uid 2345 6789 0123, 1234-5678-9012 or 234567890123, year 2024', ['2345 6789 0123', '1234-5678-9012', '234567890123']],
    ['currency', 'Rs. 18,500 or ₹1,20,000/- or $1,234.56, £20 and € 7,5', ['Rs. 18,500', '₹1,20,000/-', '$1,234.56', '£20', '€ 7,5']],
    ['currency', 'Rs 5 lakh, INR 200, 1.234,56 € and 1 500 €', ['Rs 5 lakh', 'INR 200', '1.234,56 €', '1 500 €']],
    ['currency', '18,500 rupees, 1 rupee, 2.5 lakh, 3 crore rupees, 40 dollars and 1.5 million euros', ['18,500 rupees', '1 rupee', '2.5 lakh', '3 crore rupees', '40 dollars', '1.5 million euros']],
    ['currency', '99 USD, 500 Rs., 20k pounds, 750 inr or 18,500/-', ['99 USD', '500 Rs.', '20k pounds', '750 inr', '18,500/-']],
    ['currency', 'cars 500, section 4, page 12 of 30, in 2024, call 98765 43210 or 022-2345-6789', []],
    ['currency', '5 lakes, 3 cranes, 4 millions of people, 2 million people, 7 kg, 20 eurostars, 10k runs, 1,234.56', []],
    ['pan', 'PAN ABCDE1234F but not ABCDE12345', ['ABCDE1234F']],
  ] as const)('recognises %s', (key, text, expected) => {
    expect([...text.matchAll(PATTERNS[key].re)].map((m) => m[0])).toEqual(expected);
  });

  it('does not mark the same place twice', () => {
    const at = (x: number, pageId = 'p1') => ({ ...makeMark(pageRef({ id: pageId }), { x, y: 700, width: 80, height: 14 }, 'Asha Verma', 'Search', '#000000') });
    const existing = [at(60), at(300)];
    // The same search again finds the same boxes, give or take rounding.
    expect(notYetMarked([at(60.2), at(300)], existing)).toEqual([]);
    const [next, other, ...rest] = notYetMarked([at(60), at(61), at(60, 'p2'), at(61)], existing);
    expect([next.rect.x, next.pageId, other.rect.x, other.pageId, rest.length]).toEqual([61, 'p1', 60, 'p2', 0]);
  });

  it('says what a search did, and blames scanning only where a page has no text', () => {
    expect(searchSummary(3, 0, 0)).toBe('Marked 3 matches. Check them before applying.');
    expect(searchSummary(1, 2, 1)).toBe('Marked 1 match. Check them before applying. 2 more were marked already.');
    expect(searchSummary(0, 5, 0)).toBe('Already marked.');
    expect(searchSummary(0, 0, 0)).toBe('No matches.');
    expect(searchSummary(0, 0, 2)).toBe('No matches. Scanned pages need OCR first.');
  });

  it('keeps the lines of a drawn mark apart', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([600, 800]);
    ['Patient: John Smith', 'DOB 01/02/1980', 'not covered'].forEach((t, i) => page.drawText(t, { x: 50, y: 700 - i * 20, size: 14, font }));
    const { lines, glyphs } = await scan(doc);
    expect(textUnder(lines, glyphs, { x: 40, y: 672, width: 300, height: 46 })).toBe('Patient: John Smith\nDOB 01/02/1980');
  });

  it('searches literally, ignoring case and spacing', () => {
    expect('A.B  Corp and AxB corp'.match(literalPattern('a.b corp'))).toEqual(['A.B  Corp']);
  });
});

describe('redaction', () => {
  const mark = (text: string) => makeMark(pageRef(), area, text, 'Search', '#000000');
  const plan = { marks: new Map([[0, [mark('Account 5555-1234-9999'), mark('ab')]]]) };

  it('fails the audit while anything is left', async () => {
    const report = await auditRedaction(await leakyPdf(), plan, 200, null);
    expect(report.passed).toBe(false);
    expect(report.leakedSnippets).toMatchObject([{ pageNumber: 1, leakedText: expect.stringContaining('5555-1234-9999') }]);
    expect(report.metadataStripped).toBe(false);
    expect(report.checks.filter((c) => !c.ok).length).toBeGreaterThanOrEqual(3);
  });

  it('removes the page text and every hidden copy, and keeps other pages intact', async () => {
    const out = await applyRedactions(await leakyPdf(), plan, new Map([[0, BLACK_JPEG]]));
    const report = await auditRedaction(out, plan, 200, null);
    expect(report.checks.filter((c) => !c.ok)).toEqual([]);
    expect(report).toMatchObject({ passed: true, leakedSnippets: [], metadataStripped: true, pagesAudited: 2, rasterDpiUsed: 200 });
    expect(Date.now() - report.auditedAt).toBeLessThan(60_000);
    expect(await textOf(out)).toEqual(['', 'Public page']);
  });

  it('leaves the content and resources of unmarked pages byte for byte as they were', async () => {
    const src = await leakyPdf();
    const page2 = async (bytes: Uint8Array) => {
      const { node, doc } = (await loadPdf(bytes)).getPage(1);
      const streams = node.Contents();
      const list = (streams instanceof PDFArray ? streams.asArray().map((r) => doc.context.lookup(r)) : [streams]) as PDFRawStream[];
      return { drawing: list.map((s) => [...s.contents]), fonts: node.Resources()?.lookup(PDFName.of('Font'), PDFDict).keys().map(String), box: node.MediaBox()?.toString() };
    };
    const before = await page2(src);
    expect(before.drawing.flat().length).toBeGreaterThan(20);
    expect(await page2(await applyRedactions(src, plan, new Map([[0, BLACK_JPEG]])))).toEqual(before);
  });

  it('reports the same text on pages that were not marked', async () => {
    const src = await (await textPdf(['Asha Verma', 'Letter to Asha Verma'])).save();
    const p = { marks: new Map([[0, [mark('Asha Verma')]]]) };
    const report = await auditRedaction(await applyRedactions(src, p, new Map([[0, BLACK_JPEG]])), p, 200, null);
    expect(report).toMatchObject({ passed: true, elsewhere: [{ term: 'asha verma', pages: [1] }] });
  });

  it('refuses to export marks that were never applied', async () => {
    const bytes = await (await textPdf(['Secret'])).save();
    const content = { ...contentFor({ a: 1 }, [pageRef()]), redactions: [mark('Secret')] };
    await expect(buildPdf(content, async () => bytes)).rejects.toThrow(/redaction marks/);
    // A mark on a page that is gone has nothing left to hide.
    const gone = { ...content, pages: [pageRef({ deleted: true }), pageRef({ id: 'p2' })] };
    expect(await textOf(await buildPdf(gone, async () => bytes))).toEqual(['Secret']);
  });

  it('does not search for fragments that match everywhere', () => {
    expect(needlesOf(['ab', ' Asha  Verma ', 'asha verma']).lines.map((l) => l.text)).toEqual(['asha verma']);
  });
});
