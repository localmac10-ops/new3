import { describe, expect, it } from 'vitest';
import { PDFDict, PDFDocument, PDFRawStream, StandardFonts } from 'pdf-lib';
import { buildPdf } from '../core/pdfExporter';
import { loadPdf, N } from '../core/pdfOps';
import { BLACK_JPEG, contentFor, refs, textOf } from './helpers';

const reader = (files: Record<string, Uint8Array>) => async (meta: { blobKey: string }) => files[meta.blobKey];
const images = (doc: PDFDocument) => doc.context.enumerateIndirectObjects().filter(([, o]) => o instanceof PDFRawStream && o.dict.get(N('Subtype')) === N('Image')).length;

/**
 * Two pages the way FPDF and TCPDF write them: one resource dictionary for the whole file, so each page
 * lists the pictures of the other. Page 1 is a full-page scan, page 2 has a small logo and a line of text.
 */
async function sharedFile(how: 'one dictionary' | 'inherited'): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const [scan, logo] = [await doc.embedJpg(BLACK_JPEG), await doc.embedJpg(BLACK_JPEG)];
  const [first, second] = [doc.addPage([600, 800]), doc.addPage([600, 800])];
  const shared = doc.context.obj({});
  for (const page of [first, second]) page.node.set(N('Resources'), shared);
  first.drawImage(scan, { x: 0, y: 0, width: 600, height: 800 });
  second.drawImage(logo, { x: 0, y: 700, width: 100, height: 100 });
  second.drawText('Public page', { x: 50, y: 600, size: 14, font });
  const sharedRef = doc.context.register(shared);
  for (const page of [first, second]) {
    if (how === 'one dictionary') page.node.set(N('Resources'), sharedRef);
    else page.node.delete(N('Resources'));
  }
  if (how === 'inherited') doc.catalog.Pages().set(N('Resources'), sharedRef);
  return doc.save();
}

describe('pages taken out of a file that shares its pictures between pages', () => {
  it.each(['one dictionary', 'inherited'] as const)('a deleted page takes its picture with it (%s)', async (how) => {
    const src = await sharedFile(how);
    expect(images(await loadPdf(src))).toBe(2);
    const out = await buildPdf(contentFor({ a: 2 }, [refs('a', 2)[1]]), reader({ a: src }));
    const saved = await loadPdf(out);
    expect(saved.getPageCount()).toBe(1);
    // Only the logo of the page that stayed. The scan is out of the file, not merely off the page.
    expect(images(saved)).toBe(1);
    expect(saved.getPage(0).node.Resources()?.lookup(N('XObject'), PDFDict).keys()).toHaveLength(1);
    expect(await textOf(out)).toEqual(['Public page']);
  });

  it('a page brought in from another file leaves that file\'s other pictures behind', async () => {
    const plain = await PDFDocument.create();
    plain.addPage([600, 800]).drawText('Cover', { x: 50, y: 700, size: 14, font: await plain.embedFont(StandardFonts.Helvetica) });
    const files = { a: await plain.save(), b: await sharedFile('one dictionary') };
    const out = await buildPdf(contentFor({ a: 1, b: 2 }, [refs('a', 1)[0], refs('b', 2)[1]]), reader(files));
    expect(images(await loadPdf(out))).toBe(1);
    expect(await textOf(out)).toEqual(['Cover', 'Public page']);
  });

  it('putting pages in another order removes nothing', async () => {
    const src = await sharedFile('one dictionary');
    const [p1, p2] = refs('a', 2);
    const out = await loadPdf(await buildPdf(contentFor({ a: 2 }, [p2, p1]), reader({ a: src })));
    expect(images(out)).toBe(2);
    expect(out.getPage(0).node.Resources()?.lookup(N('XObject'), PDFDict).keys()).toHaveLength(2);
  });
});
