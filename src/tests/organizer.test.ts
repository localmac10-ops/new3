import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { buildPdf } from '../core/pdfExporter';
import { looksLikePdf } from '../core/pdfLoader';
import { everyN, splitPdf } from '../core/organizerEngine';
import { deleteDeltas, duplicateDeltas, movePages, nudgePages, parseRanges, rotateDeltas } from '../core/pageOrder';
import { applyDelta } from '../store/documentStore';
import { livePages } from '../core/docContent';
import { contentFor, job, refs, textOf, textPdf } from './helpers';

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
    const order = (x: typeof p) => x.map((q) => q.sourcePageIndex).join('');
    expect(order(movePages(p, new Set(['a0', 'a2']), 4))).toBe('1302');
    expect(order(nudgePages(p, new Set(['a1']), 1))).toBe('0213');
    expect(order(nudgePages(p, new Set(['a0']), -1))).toBe('0123');
    const c = contentFor({ a: 4 }, p);
    expect(rotateDeltas(new Set(['a1']), -90).reduce(applyDelta, c).pages[1].rotation).toBe(270);
    // A deleted page in between must not shift where the copies go.
    const cut = deleteDeltas(new Set(['a0'])).reduce(applyDelta, c);
    const dup = duplicateDeltas(cut.pages, new Set(['a1', 'a3'])).reduce(applyDelta, cut);
    expect(order(livePages(dup))).toBe('11233');
    expect(new Set(dup.pages.map((q) => q.id)).size).toBe(6);
  });

  it('merges, reorders, repeats and removes pages in the written file', async () => {
    const files = { a: await make(['A1', 'A2 confidential', 'A3']), b: await make(['B1', 'B2']) };
    const [a, b] = [refs('a', 3), refs('b', 2)];
    const pages = [b[1], a[2], { ...a[1], deleted: true }, a[0], { ...a[0], id: 'again', rotation: 90 as const }, b[0]];
    const out = await buildPdf(contentFor({ a: 3, b: 2 }, pages), reader(files));
    expect(await textOf(out)).toEqual(['B2', 'A3', 'A1', 'A1', 'B1']);
    const doc = await PDFDocument.load(out);
    expect(doc.getPages().map((p) => p.getRotation().angle)).toEqual([0, 0, 0, 90, 0]);
    // The dropped page is really gone, not just unlinked.
    const streams = doc.context.enumerateIndirectObjects().filter(([, o]) => o.toString().includes('/Type /Page\n'));
    expect(streams).toHaveLength(5);
    // Split counts the pages the reader sees, not the deleted ones.
    const part = await splitPdf(contentFor({ a: 3, b: 2 }, pages), reader(files), [[1, 2]], 'x', job);
    expect(part.name).toBe('x-p2-3.pdf');
    expect(await textOf(new Uint8Array(await part.blob.arrayBuffer()))).toEqual(['A3', 'A1']);
  });
});

describe('opening files', () => {
  const bytes = (s: string) => new TextEncoder().encode(s);
  it('needs the %PDF- mark within the first kilobyte', () => {
    expect(looksLikePdf(bytes('%PDF-1.7\n'))).toBe(true);
    expect(looksLikePdf(bytes(`${'x'.repeat(400)}%PDF-1.4`))).toBe(true);
    expect(looksLikePdf(bytes(`${'x'.repeat(1100)}%PDF-1.4`))).toBe(false);
    expect(looksLikePdf(bytes('<html>'))).toBe(false);
    expect(looksLikePdf(new Uint8Array())).toBe(false);
  });
});
