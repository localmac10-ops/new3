import { describe, expect, it } from 'vitest';
import { degrees, PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFString, rgb, StandardFonts, type PDFObject } from 'pdf-lib';
import type { PdfRect, RedactionAuditResult } from '../types/pdf';
import { applyRedactions, auditRedaction, type RedactionPlan } from '../core/redactionEngine';
import { makeMark } from '../core/redactionMarks';
import { clean, isTelling, needlesOf, repeatsIn } from '../core/redactionTerms';
import { loadPdf } from '../core/pdfOps';
import { BLACK_JPEG, pageRef, textPdf } from './helpers';

const area: PdfRect = { x: 40, y: 690, width: 400, height: 30 };
const LINE = 'Patient: John Smith DOB 01/02/1980';
const N = (s: string) => PDFName.of(s);

interface Bookmark {
  title: string;
  /** Page index, or the name of a named destination. */
  to: number | string;
  kids?: Bookmark[];
}

function addOutline(doc: PDFDocument, items: Bookmark[]): void {
  const { context, catalog } = doc;
  const build = (list: Bookmark[], parent: PDFRef): PDFRef[] => {
    const refs = list.map(() => context.nextRef());
    list.forEach((b, i) => {
      const dict = context.obj({ Parent: parent, Dest: typeof b.to === 'number' ? [doc.getPage(b.to).ref, 'Fit'] : PDFString.of(b.to) });
      dict.set(N('Title'), PDFHexString.fromText(b.title));
      if (i > 0) dict.set(N('Prev'), refs[i - 1]);
      if (i < list.length - 1) dict.set(N('Next'), refs[i + 1]);
      context.assign(refs[i], dict);
      if (b.kids?.length) {
        const kids = build(b.kids, refs[i]);
        dict.set(N('First'), kids[0]);
        dict.set(N('Last'), kids[kids.length - 1]);
        dict.set(N('Count'), PDFNumber.of(b.kids.length));
      }
    });
    return refs;
  };
  const root = context.nextRef();
  const top = build(items, root);
  context.assign(root, context.obj({ Type: 'Outlines', First: top[0], Last: top[top.length - 1], Count: items.length }));
  catalog.set(N('Outlines'), root);
}

async function withPdfjs<T>(bytes: Uint8Array, work: (doc: import('pdfjs-dist').PDFDocumentProxy) => Promise<T>): Promise<T> {
  const { openWithPdfjs, closePdfjs } = await import('../core/pdfLoader');
  const doc = await openWithPdfjs(bytes.slice());
  try {
    return await work(doc);
  } finally {
    await closePdfjs(doc);
  }
}

type Tree = (string | [string, Tree])[];
const bookmarks = (bytes: Uint8Array) => withPdfjs(bytes, async (doc) => {
  const shape = (items: { title: string; items: never[] }[]): Tree => items.map((i) => (i.items.length ? [i.title, shape(i.items)] : i.title));
  return shape(((await doc.getOutline()) ?? []) as never[]);
});

/** Every text string and every name used as a dictionary key or value, anywhere in the file. */
async function everyString(bytes: Uint8Array): Promise<string> {
  const doc = await loadPdf(bytes);
  const out: string[] = [];
  const visit = (o: PDFObject | undefined): void => {
    if (o instanceof PDFString || o instanceof PDFHexString) out.push(o.decodeText());
    else if (o instanceof PDFName) out.push(o.decodeText());
    else if (o instanceof PDFArray) o.asArray().forEach(visit);
    else if (o instanceof PDFDict) for (const [k, v] of o.entries()) [k, v].forEach(visit);
    else if (o && 'dict' in o) visit((o as unknown as { dict: PDFDict }).dict);
  };
  for (const [, o] of doc.context.enumerateIndirectObjects()) visit(o);
  return out.join('\n');
}

const drawn = (text: string) => makeMark(pageRef(), area, text, 'Drawn', '#000000');
const planFor = (text: string): RedactionPlan => ({ marks: new Map([[0, [drawn(text)]]]) });
const redact = (src: Uint8Array, plan: RedactionPlan) => applyRedactions(src, plan, new Map([...plan.marks.keys()].map((i) => [i, BLACK_JPEG])));
const line = (r: RedactionAuditResult, label: string) => r.checks.find((c) => c.label === label);
const failed = (r: RedactionAuditResult) => r.checks.filter((c) => !c.ok).map((c) => c.label);

describe('what the audit searches for', () => {
  it.each([
    ['Smith', true], ['Pune', true], ['Roy', true], ['1980', true], ['01/02/1980', true], ['A-1204', true], ['asha.verma@example.in', true],
    ['with', false], ['The', false], ['the', false], ['roy', false], ['of', false], ['12', false], ['3rd', false], ['Page', false], ['DOB', false],
  ])('%s on its own: %s', (word, telling) => {
    expect(isTelling(word)).toBe(telling);
  });

  it('keeps whole lines, and single words only when they tell something', () => {
    expect(needlesOf(['ab', ' Asha  Verma ', 'asha verma', 'with', 'to be']).lines.map((l) => l.text)).toEqual(['asha verma', 'to be']);
    expect(needlesOf(['ab', 'with', '12', '']).lines).toEqual([]);
  });

  const marked = needlesOf([`${LINE}\nto be or not to be`, 'Roy', 'Card 4111 1111 1111 1111']);
  it.each([
    ['Chapter 3 - John Smith', ['john smith']],
    ['Smith, John (patient)', ['patient', 'john', 'smith']],
    ['scan_JohnSmith_final.pdf', ['smith']],
    ['born 01/02/1980 in Pune', ['01/02/1980']],
    ['Born 01-02-1980', ['01/02/1980']],
    ['Mr Roy called', ['roy']],
    ['paid with 4111111111111111', ['4111 1111 1111 1111']],
    ['To be or not to be', ['to be or not to be']],
    [LINE, [clean(LINE)]],
  ])('finds it in "%s"', (text, found) => {
    expect(repeatsIn(marked, clean(text)).sort()).toEqual([...found].sort());
  });

  it.each(['The patent was not to be found', 'Destroy the royal cards', 'Chapter 3', 'Page 12 of 19800', 'Johnson and Smyth', 'Or not'])('finds nothing in "%s"', (text) => {
    expect(repeatsIn(marked, clean(text))).toEqual([]);
  });
});

describe('bookmarks and other hidden text', () => {
  it('removes a bookmark that repeats a part of a drawn mark, and says so', async () => {
    const doc = await textPdf([LINE, 'Public page']);
    addOutline(doc, [{ title: 'Chapter 3 - John Smith', to: 1 }, { title: 'Appendix', to: 1 }]);
    const plan = planFor(LINE);
    const out = await redact(await doc.save(), plan);
    expect(await bookmarks(out)).toEqual(['Appendix']);
    expect(await everyString(out)).not.toMatch(/john|smith|1980/i);
    const report = await auditRedaction(out, plan, 200, null);
    expect(failed(report)).toEqual([]);
    expect(line(report, 'Removed with the redaction')?.detail).toBe('1 bookmark, because it repeated redacted text');
    expect(line(report, 'No hidden copies in document strings')?.ok).toBe(true);
  });

  it('fails the audit when such a bookmark is still there', async () => {
    const plan = planFor(LINE);
    const redacted = await redact(await (await textPdf([LINE, 'Public page'])).save(), plan);
    const doc = await loadPdf(redacted);
    addOutline(doc, [{ title: 'Chapter 3 - John Smith', to: 1 }]);
    const report = await auditRedaction(await doc.save(), plan, 200, null);
    expect(report.passed).toBe(false);
    expect(failed(report)).toEqual(['No hidden copies in document strings']);
  });

  it('removes every bookmark of a page that was marked where no text can be read, and keeps the rest of the tree', async () => {
    const doc = await textPdf(['', 'Public page', 'Third page']);
    addOutline(doc, [
      { title: 'Discharge summary - John Smith', to: 0, kids: [{ title: 'Lab results', to: 1 }, { title: 'Signature of J. Smith', to: 0 }] },
      { title: 'Public', to: 1, kids: [{ title: 'Scan of the ID card', to: 0 }, { title: 'Details', to: 2 }] },
    ]);
    // A bookmark that survives may link into the structure tree, which repeats the text of every page.
    const tree = doc.context.register(doc.context.obj({ Type: 'StructTreeRoot' }));
    const heading = doc.context.register(doc.context.obj({ Type: 'StructElem', S: 'H1', P: tree, ActualText: PDFString.of('ID card of J. Smith') }));
    doc.catalog.set(N('StructTreeRoot'), tree);
    doc.catalog.lookup(N('Outlines'), PDFDict).lookup(N('Last'), PDFDict).set(N('SE'), heading);
    const plan = planFor('');
    const out = await redact(await doc.save(), plan);
    expect(await bookmarks(out)).toEqual(['Lab results', ['Public', ['Details']]]);
    expect(await everyString(out)).not.toMatch(/smith|card/i);
    const root = (await loadPdf(out)).catalog.lookup(N('Outlines'), PDFDict);
    expect(root.lookup(N('Count'), PDFNumber).asNumber()).toBe(3);
    const report = await auditRedaction(out, plan, 200, null);
    expect(failed(report)).toEqual([]);
    expect(line(report, 'Removed with the redaction')?.detail).toBe('3 bookmarks, because they pointed at a page marked where no text could be read');
    expect(line(report, 'Nothing names the pages marked without readable text')).toMatchObject({ ok: true, detail: 'No bookmark, link target or page label points at page 1 any more' });
    // Nothing was searched for, so the report must not say that a search found nothing.
    expect(line(report, 'No hidden copies in document strings')).toBeUndefined();
  });

  it('fails the audit when a bookmark still points at such a page', async () => {
    const doc = await textPdf(['', 'Public page']);
    const plan = planFor('');
    const redacted = await loadPdf(await redact(await doc.save(), plan));
    addOutline(redacted, [{ title: 'Discharge summary - John Smith', to: 0 }]);
    const report = await auditRedaction(await redacted.save(), plan, 200, null);
    expect(report.passed).toBe(false);
    expect(failed(report)).toEqual(['Nothing names the pages marked without readable text']);
  });

  it('treats a mark over text too common to search for like a mark over a picture', async () => {
    const doc = await textPdf(['of', 'Public page']);
    addOutline(doc, [{ title: 'First', to: 0 }, { title: 'Second', to: 1 }]);
    const out = await redact(await doc.save(), planFor('of'));
    expect(await bookmarks(out)).toEqual(['Second']);
  });

  it('reports parts of a drawn mark that are still readable on other pages', async () => {
    const src = await (await textPdf([LINE, 'Letter to John Smith about the visit', 'Nothing here', 'Born 01/02/1980, patient no. 7'])).save();
    const plan = planFor(LINE);
    const report = await auditRedaction(await redact(src, plan), plan, 200, null);
    expect(report.passed).toBe(true);
    expect(report.elsewhere).toEqual([{ term: 'john smith', pages: [1] }, { term: '01/02/1980', pages: [3] }, { term: 'patient', pages: [3] }]);
  });

  /** A scan on page 1 and everything else in a PDF that can name a page. */
  async function namedEverywhere(): Promise<PDFDocument> {
    const doc = await textPdf(['', 'Public page']);
    const { context, catalog } = doc;
    const [p0, p1] = [doc.getPage(0).ref, doc.getPage(1).ref];
    const leaf = context.register(context.obj({
      Limits: [PDFString.of('Intro'), PDFString.of('John Smith record')],
      Names: [PDFString.of('Intro'), [p1, 'Fit'], PDFString.of('John Smith record'), context.obj({ D: [p0, 'Fit'] })],
    }));
    catalog.set(N('Names'), context.obj({
      Dests: { Kids: [leaf] },
      Pages: { Names: [PDFString.of('Smith intake form'), p0] },
    }));
    catalog.set(N('Dests'), context.obj({ 'Smith#20J': [p0, 'Fit'], Contents: [p1, 'Fit'] }));
    catalog.set(N('PageLabels'), context.obj({ Nums: [0, { P: PDFString.of('Smith-'), S: 'D' }, 1, { S: 'r' }] }));
    const link = (dest: PDFObject) => context.register(context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [50, 600, 200, 620], Dest: dest }));
    const action = context.register(context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [50, 560, 200, 580], A: { S: 'GoTo', D: PDFString.of('John Smith record') } }));
    doc.getPage(1).node.set(N('Annots'), context.obj([link(PDFString.of('John Smith record')), link(N('Smith J')), link(PDFString.of('Intro')), action]));
    addOutline(doc, [{ title: 'Record', to: 'John Smith record' }, { title: 'Intro', to: 'Intro' }]);
    return doc;
  }

  it('removes link targets, page labels and named pages that point at such a page', async () => {
    const plan = planFor('');
    const out = await redact(await (await namedEverywhere()).save(), plan);
    expect(await everyString(out)).not.toMatch(/smith/i);
    expect(await bookmarks(out)).toEqual(['Intro']);
    await withPdfjs(out, async (doc) => {
      expect(await doc.getDestination('Intro')).not.toBeNull();
      expect(await doc.getDestination('John Smith record')).toBeNull();
      expect(await doc.getPageLabels()).toBeNull();
      // The link to the page that was not marked still works.
      const links = await (await doc.getPage(2)).getAnnotations();
      expect(links.map((l) => l.dest ?? null)).toEqual([null, null, 'Intro', null]);
    });
    const report = await auditRedaction(out, plan, 200, null);
    expect(failed(report)).toEqual([]);
    expect(line(report, 'Removed with the redaction')?.detail).toBe('1 bookmark, 2 link targets, the page labels and 1 other hidden entry, because they pointed at a page marked where no text could be read');
  });

  it('fails the audit when a link target or a page label still names such a page', async () => {
    const plan = planFor('');
    const report = await auditRedaction(await (await namedEverywhere()).save(), plan, 200, null);
    expect(line(report, 'Nothing names the pages marked without readable text')).toMatchObject({
      ok: false,
      detail: 'a bookmark still points at page 1; a link target still points at page 1; page labels with text of their own are still there; a list of named pages is still there',
    });
  });

  it('finds redacted words in link targets, page labels, layer names and document settings', async () => {
    const doc = await textPdf([LINE, 'Public page']);
    const { context, catalog } = doc;
    const p1 = doc.getPage(1).ref;
    catalog.set(N('Names'), context.obj({ Dests: { Names: [PDFString.of('smith_john_1980'), [p1, 'Fit'], PDFString.of('intro'), [p1, 'Fit']] } }));
    catalog.set(N('PageLabels'), context.obj({ Nums: [0, { S: 'D' }, 1, { P: PDFString.of('Smith file '), S: 'D' }] }));
    const layer = context.register(context.obj({ Type: 'OCG', Name: PDFString.of('Stamp for John Smith') }));
    catalog.set(N('OCProperties'), context.obj({ OCGs: [layer], D: { ON: [layer] } }));
    doc.getPage(1).node.Resources()?.set(N('Properties'), context.obj({ MC0: layer }));
    catalog.set(N('URI'), context.obj({ Base: PDFString.of('https://example.org/patients/john-smith/') }));
    catalog.set(N('Lang'), PDFString.of('en-GB'));
    const src = await doc.save();
    const plan = planFor(LINE);

    const before = await auditRedaction(src, plan, 200, null);
    expect(line(before, 'No hidden copies in document strings')?.ok).toBe(false);

    const out = await redact(src, plan);
    expect(await everyString(out)).not.toMatch(/john|smith|1980/i);
    const after = await loadPdf(out);
    expect(after.catalog.lookup(N('Lang'), PDFString).decodeText()).toBe('en-GB');
    expect(after.catalog.lookup(N('OCProperties'), PDFDict).lookup(N('OCGs'), PDFArray).size()).toBe(1);
    const report = await auditRedaction(out, plan, 200, null);
    expect(failed(report)).toEqual([]);
    expect(line(report, 'Removed with the redaction')?.detail).toBe('1 link target, 1 layer name, the page labels and 1 other hidden entry, because they repeated redacted text');
  });

  it('does not mistake font data for a hidden copy', async () => {
    const doc = await textPdf(['Adobe Identity Times Roman', 'Public page']);
    const { context } = doc;
    const descriptor = context.register(context.obj({ Type: 'FontDescriptor', FontName: 'Times-Roman', FontFamily: PDFString.of('Times Roman') }));
    const cid = context.register(context.obj({ Type: 'Font', Subtype: 'CIDFontType2', FontDescriptor: descriptor, CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Identity'), Supplement: 0 } }));
    doc.getPage(1).node.Resources()?.lookup(N('Font'), PDFDict).set(N('F9'), context.register(context.obj({ Type: 'Font', Subtype: 'Type0', DescendantFonts: [cid] })));
    const plan = planFor('Adobe Identity Times Roman');
    const report = await auditRedaction(await redact(await doc.save(), plan), plan, 200, null);
    expect(failed(report)).toEqual([]);
  });

  it('says so when a comment, link or form field on another page repeats redacted text', async () => {
    const doc = await textPdf([LINE, 'Public page', 'Third page']);
    const { context } = doc;
    const uri = context.register(context.obj({ S: 'URI', URI: PDFString.of('mailto:john.smith@example.org') }));
    doc.getPage(1).node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [50, 600, 200, 620], A: uri })));
    const field = doc.getForm().createTextField('patient_name');
    field.setText('Mr Smith');
    field.addToPage(doc.getPage(2), { x: 50, y: 100, width: 200, height: 20 });
    const plan = planFor(LINE);
    const report = await auditRedaction(await redact(await doc.save(), plan), plan, 200, null);
    expect(report.passed).toBe(true);
    expect(line(report, 'Comments, links and form fields on other pages')?.detail).toBe('Redacted text also appears in a comment, link or form field on pages 2 and 3. Those pages were not marked, so it is still there.');
  });
});

describe('pictures shared between pages', () => {
  const images = (doc: PDFDocument) => doc.context.enumerateIndirectObjects().filter(([, o]) => o instanceof PDFRawStream && o.dict.get(N('Subtype')) === N('Image')).length;

  it.each(['one resource dictionary for every page', 'resources inherited from the page tree'])('takes the picture of a redacted page out of %s', async (how) => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const [scan, logo] = [await doc.embedJpg(BLACK_JPEG), await doc.embedJpg(BLACK_JPEG)];
    const [first, second] = [doc.addPage([600, 800]), doc.addPage([600, 800])];
    // The way FPDF and TCPDF write a file: every page lists every picture.
    const shared = doc.context.obj({ ColorSpace: { DefaultRGB: 'DeviceRGB', Spot: 'DeviceGray' } });
    for (const page of [first, second]) page.node.set(N('Resources'), shared);
    first.drawImage(scan, { x: 0, y: 0, width: 600, height: 800 });
    second.drawImage(logo, { x: 0, y: 700, width: 100, height: 100 });
    second.drawText('Public page', { x: 50, y: 600, size: 14, font });
    const sharedRef = doc.context.register(shared);
    for (const page of [first, second]) {
      if (how.startsWith('one')) page.node.set(N('Resources'), sharedRef);
      else page.node.delete(N('Resources'));
    }
    if (!how.startsWith('one')) doc.catalog.Pages().set(N('Resources'), sharedRef);
    const src = await doc.save();
    expect(images(await loadPdf(src))).toBe(2);
    const xobjects = (d: PDFDocument) => d.getPage(1).node.Resources()?.lookup(N('XObject'), PDFDict).keys().map(String);
    expect(xobjects(await loadPdf(src))).toHaveLength(2);

    const plan = planFor('');
    const out = await loadPdf(await redact(src, plan));
    // The burned page and the logo of the other page. The scan is gone from the file, not merely from the page.
    expect(images(out)).toBe(2);
    expect(xobjects(out)).toHaveLength(1);
    // A default colour space works without being mentioned by the page, so it stays.
    expect(out.getPage(1).node.Resources()?.lookup(N('ColorSpace'), PDFDict).keys().map(String)).toEqual(['/DefaultRGB']);
    expect(out.getPage(1).node.Resources()?.lookup(N('Font'), PDFDict).keys()).toHaveLength(1);
    expect(await withPdfjs(await out.save(), async (d) => (await (await d.getPage(2)).getTextContent()).items.map((i) => ('str' in i ? i.str : '')).join(''))).toBe('Public page');
    const ops = await withPdfjs(await out.save(), async (d) => (await (await d.getPage(2)).getOperatorList()).fnArray.length);
    expect(ops).toBe(await withPdfjs(src, async (d) => (await (await d.getPage(2)).getOperatorList()).fnArray.length));
  });
});

describe('where the redacted image lands', () => {
  const SCALE = 2;
  /** The page as the redaction renders it: its visible box, unrotated. */
  async function render(bytes: Uint8Array) {
    return withPdfjs(bytes, async (doc) => {
      const page = await doc.getPage(1);
      const viewport = page.getViewport({ scale: SCALE / (page.userUnit || 1), rotation: 0 });
      const factory = (doc as unknown as { canvasFactory: { create(w: number, h: number): { canvas: { toBuffer(type: string, quality?: number): Uint8Array; width: number; height: number }; context: CanvasRenderingContext2D } } }).canvasFactory;
      const { canvas, context } = factory.create(Math.round(viewport.width), Math.round(viewport.height));
      await page.render({ canvas: canvas as never, canvasContext: context, viewport, background: '#ffffff' } as never).promise;
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
      /** Bounding box of the pixels of one colour, in pixels from the top left. */
      const box = (isIt: (r: number, g: number, b: number) => boolean) => {
        let [x0, y0, x1, y1] = [Infinity, Infinity, -1, -1];
        for (let i = 0; i < data.length; i += 4) {
          if (!isIt(data[i], data[i + 1], data[i + 2])) continue;
          const [x, y] = [(i / 4) % canvas.width, Math.floor(i / 4 / canvas.width)];
          [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
        }
        return [x0, y0, x1, y1];
      };
      return {
        view: [...page.view], rotate: page.rotate, userUnit: page.userUnit, size: [canvas.width, canvas.height],
        red: box((r, g, b) => r > 180 && g < 90 && b < 90), blue: box((r, g, b) => b > 180 && r < 90 && g < 90),
        jpeg: new Uint8Array(canvas.toBuffer('image/jpeg', 95)),
      };
    });
  }

  it.each([
    ['a crop box larger than the page', [0, 0, 600, 800], [-100, -100, 900, 1100], 0, 1],
    ['a crop box that sticks out on one side', [0, 0, 600, 800], [100, 50, 700, 900], 0, 1],
    ['a crop box inside a page that does not start at zero', [-20, -30, 580, 770], [40, 60, 440, 660], 0, 1],
    ['no crop box and an origin away from zero', [30, 40, 630, 840], null, 0, 1],
    ['a quarter turn', [0, 0, 600, 800], [-100, -100, 900, 1100], 90, 1],
    ['a half turn', [-20, -30, 580, 770], [40, 60, 440, 660], 180, 1],
    ['three quarter turns', [0, 0, 600, 800], [100, 50, 700, 900], 270, 1],
    ['a user unit', [0, 0, 600, 800], [-100, -100, 900, 1100], 0, 2],
  ] as const)('keeps size and position with %s', async (_, media, crop, rotation, unit) => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([600, 800]);
    page.drawRectangle({ x: 150, y: 250, width: 60, height: 40, color: rgb(1, 0, 0) });
    page.drawRectangle({ x: 320, y: 520, width: 30, height: 90, color: rgb(0, 0, 1) });
    page.node.set(N('MediaBox'), doc.context.obj([...media]));
    if (crop) page.node.set(N('CropBox'), doc.context.obj([...crop]));
    page.setRotation(degrees(rotation));
    if (unit !== 1) page.node.set(N('UserUnit'), PDFNumber.of(unit));
    const src = await doc.save();
    const before = await render(src);
    // Both markers are inside every visible box above.
    expect(before.red[2] - before.red[0]).toBeGreaterThan(60 * SCALE - 3);
    expect(before.blue[3] - before.blue[1]).toBeGreaterThan(90 * SCALE - 3);

    const plan: RedactionPlan = { marks: new Map([[0, [makeMark(pageRef(), { x: 400, y: 300, width: 20, height: 20 }, '', 'Drawn', '#000000')]]]) };
    const after = await render(await applyRedactions(src, plan, new Map([[0, before.jpeg]])));
    expect(after).toMatchObject({ view: before.view, rotate: before.rotate, userUnit: before.userUnit, size: before.size });
    for (const colour of ['red', 'blue'] as const) {
      after[colour].forEach((edge, i) => expect(Math.abs(edge - before[colour][i]), `${colour} edge ${i}`).toBeLessThanOrEqual(2));
    }
  });
});
