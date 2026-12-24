// @ts-expect-error The worker build ships without types.
import * as pdfjsWorker from 'pdfjs-dist/legacy/build/pdf.worker.mjs';
import { readFile } from 'node:fs/promises';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import type { DocContent, PageDescriptor, SourceMeta } from '../types/pdf';
import { untouched } from '../core/docContent';
import { setFontLoader } from '../core/fontEngine';
import type { JobContext } from '../workers/jobQueue';

// pdf.js runs its worker code on the main thread when it finds it here.
(globalThis as Record<string, unknown>).pdfjsWorker = pdfjsWorker;
setFontLoader(async (path) => new Uint8Array(await readFile(`public${path}`)));

export const BLACK_JPEG = Uint8Array.from(atob('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAIAAgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD5/ooooA//2Q=='), (c) => c.charCodeAt(0));

export const job: JobContext = {
  signal: new AbortController().signal,
  detail: () => undefined,
  async each(items, step) {
    const out = [];
    for (let i = 0; i < items.length; i++) out.push(await step(items[i], i));
    return out;
  },
};

export function pageRef(patch: Partial<PageDescriptor> = {}): PageDescriptor {
  return { id: 'p1', sourceDocId: 'a', sourcePageIndex: 0, view: [0, 0, 600, 800], widthPt: 600, heightPt: 800, deleted: false, userUnit: 1, baseRotation: 0, rotation: 0, ...patch };
}

/** One page per string, the text at (50, 700). */
export async function textPdf(pages: string[]): Promise<PDFDocument> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const t of pages) doc.addPage([600, 800]).drawText(t, { x: 50, y: 700, size: 14, font });
  return doc;
}

export const sourceFor = (id: string, pageCount: number): SourceMeta => ({ id, name: id, size: 0, pages: refs(id, pageCount), blobKey: id });

export function contentFor(sources: Record<string, number>, pages: PageDescriptor[]): DocContent {
  const known = Object.fromEntries(Object.entries(sources).map(([id, n]) => [id, sourceFor(id, n)]));
  return { ...untouched(known, Object.keys(sources)[0]), pages };
}

export async function textOf(bytes: Uint8Array): Promise<string[]> {
  const { openWithPdfjs, closePdfjs } = await import('../core/pdfLoader');
  const doc = await openWithPdfjs(bytes.slice());
  const out: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const tc = await (await doc.getPage(i)).getTextContent();
    out.push(tc.items.map((it) => ('str' in it ? it.str : '')).join('').trim());
  }
  await closePdfjs(doc);
  return out;
}

export const refs = (source: string, n: number) => Array.from({ length: n }, (_, i) => pageRef({ id: `${source}${i}`, sourceDocId: source, sourcePageIndex: i }));
