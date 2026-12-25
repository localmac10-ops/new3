import { PDFOperator, PDFString, type PDFDocument, type PDFOperatorNames, type PDFPage, type PDFRef } from 'pdf-lib';
import type { OcrLanguage, PageDescriptor } from '../types/pdf';
import type { OcrPageResult } from '../types/workers';
import { apply, displayToPdf, pageRotation } from './coordinates';
import { getProfile } from './deviceTier';
import { undoDeskew } from './imageOps';
import { getPdfPage, getTextLines, renderPage } from './pdfLoader';
import { loadPdf, savePdf } from './pdfOps';
import { encodeResult, runImagePrep, takePixels } from '../workers/imagePrep';
import { recognizePage, startOcr, stopOcr } from '../workers/ocr';
import { isAbort, type JobContext } from '../workers/jobQueue';

/** Tesseract's 572-byte "glyphless" font (Apache-2.0): every character maps to one empty glyph. */
const GLYPHLESS =
  'AAEAAAAKAIAAAwAgT1MvMlbeyJQAAAEoAAAAYGNtYXAACgA0AAABkAAAAB5nbHlmFSJBJAAAAbgAAAAYaGVhZAt48WUAAACsAAAANmhoZWEMAgQCAAAA5AAAACRobXR4BAAAAAAAAYgAAAAIbG9jYQAMAAAAAAGwAAAABm1heHAABAAFAAABCAAAACBuYW1l8usW2gAAAdAAAABLcG9zdAABAAEAAAIcAAAAIAABAAAAAQAAsJRxEF8PPPUEBwgAAAAAAM+a/G4AAAAA1MOn8gAAAAAEAAgAAAAAEAACAAAAAAAAAAEAAAgA//8AAAQAAAAAAAQAAAEAAAAAAAAAAAAAAAAAAAACAAEAAAACAAQAAQAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAwAAAZAABQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAUAAQABAAAAAAAAAAAAAAAAAAAAAAAAAAAAR09PRwBAAAAAAAAB//8AAAABAAGAAAAAAAAAAAAAAAAAAAABAAAAAAAABAAAAAAAAAAIAAQAAAAAAFAADAAAAAAAUAAYACgAAAAAAAAAAAAAAAAMAAAAAQAAAAAEAAgAAAMAADEhESEEAPwACAAAAAADACoAAAADAAAABQAWAAAAAQAAAAAABQALABYAAwABBAkABQAWAAAAVgBlAHIAcwBpAG8AbgAgADEALgAwVmVyc2lvbiAxLjAAAAEAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAA=';

/**
 * Invisible-text font whose character codes are UTF-16 itself. Copying and searching therefore return
 * the exact Unicode order for any script, which shaped fonts cannot promise for Devanagari.
 */
export function addInvisibleFont(doc: PDFDocument): PDFRef {
  const { context } = doc;
  const file = Uint8Array.from(atob(GLYPHLESS), (c) => c.charCodeAt(0));
  const fontFile = context.register(context.flateStream(file, { Length1: file.length }));
  const gidMap = new Uint8Array(131072);
  for (let i = 1; i < gidMap.length; i += 2) gidMap[i] = 1;
  const descriptor = context.register(context.obj({
    Type: 'FontDescriptor', FontName: 'GlyphLessFont', Flags: 5, FontBBox: [0, 0, 500, 1000],
    ItalicAngle: 0, Ascent: 1000, Descent: -1, CapHeight: 1000, StemV: 80, FontFile2: fontFile,
  }));
  const cid = context.obj({
    Type: 'Font', Subtype: 'CIDFontType2', BaseFont: 'GlyphLessFont', DW: 500, FontDescriptor: descriptor,
    CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Identity'), Supplement: 0 },
    CIDToGIDMap: context.register(context.flateStream(gidMap)),
  });
  // bfrange may only vary the last byte, so there is one range per high byte.
  const hex = (n: number) => n.toString(16).padStart(2, '0').toUpperCase();
  const ranges = Array.from({ length: 256 }, (_, hi) => `<${hex(hi)}00> <${hex(hi)}FF> <${hex(hi)}00>`);
  const blocks = [];
  for (let i = 0; i < 256; i += 100) {
    const part = ranges.slice(i, i + 100);
    blocks.push(`${part.length} beginbfrange\n${part.join('\n')}\nendbfrange`);
  }
  const cmap =
    '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n' +
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n' +
    `1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n${blocks.join('\n')}\n` +
    'endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend';
  return context.register(context.obj({
    Type: 'Font', Subtype: 'Type0', BaseFont: 'GlyphLessFont', Encoding: 'Identity-H',
    DescendantFonts: [context.register(cid)], ToUnicode: context.register(context.flateStream(cmap)),
  }));
}

/** A recognised word on the page as rendered: its baseline from start to end, in pixels. */
export interface PlacedWord {
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  height: number;
}

/** Groups words into lines and turns their positions back by the skew that was removed before recognition. */
export function placeWords(words: OcrPageResult['words'], width: number, height: number, skewAngleDeg: number): PlacedWord[][] {
  const lines = new Map<number, PlacedWord[]>();
  for (const { text, bbox, line, baselineY, lineHeight } of words) {
    const bottom = Math.min(bbox.y1, baselineY);
    const a = undoDeskew(bbox.x0, bottom, width, height, skewAngleDeg);
    const b = undoDeskew(bbox.x1, bottom, width, height, skewAngleDeg);
    const placed = { text, x0: a.x, y0: a.y, x1: b.x, y1: b.y, height: lineHeight };
    lines.set(line, [...(lines.get(line) ?? []), placed]);
  }
  return [...lines.values()];
}

/** Writes recognised words behind the page image. `pxPerPt` is the scale the page was rendered at. */
export function addTextLayer(page: PDFPage, font: PDFRef, ref: PageDescriptor, lines: PlacedWord[][], pxPerPt: number): void {
  const key = page.node.newFontDictionary('OCR', font);
  const toPdf = displayToPdf(ref.view, pageRotation(ref));
  const f = (n: number) => n.toFixed(4);
  const ops: string[] = ['q', 'BT', '3 Tr'];
  for (const line of lines) {
    const last = line[line.length - 1];
    const [dx, dy] = [last.x1 - line[0].x0, last.y1 - line[0].y0];
    const level = Math.abs(dy) < Math.abs(dx) * 0.009; // about half a degree
    // One direction for the whole line. Readers start a new line when the angle changes between words.
    const from = apply(toPdf, 0, 0);
    const to = apply(toPdf, dx, level ? 0 : dy);
    const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
    const [cos, sin] = [(to.x - from.x) / length, (to.y - from.y) / length];
    const size = Math.max(1, (Math.max(...line.map((w) => w.height)) / pxPerPt) * 0.85);
    const words = line.map((word, i) => {
      const text = word.text + (i < line.length - 1 ? ' ' : '');
      const a = apply(toPdf, word.x0 / pxPerPt, word.y0 / pxPerPt);
      // Reach to the next word so the space has a real width and extraction keeps words apart.
      const next = line[i + 1];
      const b = next ? apply(toPdf, next.x0 / pxPerPt, next.y0 / pxPerPt) : apply(toPdf, word.x1 / pxPerPt, word.y1 / pxPerPt);
      return { text, a, stretch: (100 * Math.hypot(b.x - a.x, b.y - a.y)) / (text.length * 0.5 * size) };
    }).filter((w) => w.stretch > 0);
    // On tilted lines pdf.js also needs one stretch, so there the size changes to give each word its exact width.
    const middle = words.map((w) => w.stretch).sort((p, q) => p - q)[words.length >> 1];
    for (const { text, a, stretch } of words) {
      const [tz, fs] = level ? [stretch, size] : [middle, (size * stretch) / middle];
      let hex = '';
      for (let k = 0; k < text.length; k++) hex += text.charCodeAt(k).toString(16).padStart(4, '0');
      ops.push(
        `${key} ${f(fs)} Tf ${f(tz)} Tz ${f(cos)} ${f(sin)} ${f(-sin)} ${f(cos)} ${f(a.x)} ${f(a.y)} Tm <${hex}> Tj`,
      );
    }
  }
  ops.push('ET', 'Q');
  page.pushOperators(PDFOperator.of(ops.join('\n') as unknown as PDFOperatorNames));
}

export interface OcrOptions {
  language: OcrLanguage;
  dpi: number;
  /** Leave pages that already have selectable text alone. */
  skipTextPages: boolean;
}
export interface OcrOutcome {
  bytes: Uint8Array<ArrayBuffer>;
  text: string;
  pagesDone: number;
  pagesSkipped: number;
  /** Page numbers, from 1, that could not be read even at the lower resolution. */
  pagesFailed: number[];
  /** Mean confidence over recognised pages, 0..100. */
  confidence: number;
}

/**
 * `pages` and `bytes` must describe the same, already materialised document.
 * The engine restarts after every batch of pages, which gives its memory back. When it crashes, the page is read once
 * more with half the pixels and later batches are half as long.
 */
export async function ocrDocument(bytes: Uint8Array, pages: PageDescriptor[], targets: number[], opts: OcrOptions, job: JobContext): Promise<OcrOutcome> {
  const results = new Map<number, { result: OcrPageResult; lines: PlacedWord[][]; scale: number }>();
  const { maxCanvasPixels, recommendedBatchSize } = getProfile();
  let batch = recommendedBatchSize;
  let inBatch = 0;
  let skipped = 0;
  const pagesFailed: number[] = [];
  let lastError: unknown;

  const readPage = async (index: number, maxPixels: number) => {
    const page = pages[index];
    const { canvas, scale } = await renderPage(await getPdfPage(page), { scale: opts.dpi / 72, rotation: pageRotation(page), maxPixels });
    const prep = await runImagePrep(takePixels(canvas), { op: 'OCR_PREPROCESS', applyOtsu: true, applyDeskew: true }, job.signal);
    const png = await (await encodeResult(prep, 'image/png')).arrayBuffer();
    const result = await recognizePage(index + 1, png, job.signal, (percent) => job.detail(`Page ${index + 1}, ${percent}% read`));
    results.set(index, { result, lines: placeWords(result.words, prep.width, prep.height, prep.skewAngleDeg ?? 0), scale });
  };

  await startOcr(opts.language, job.detail, job.signal);
  await job.each(targets, async (index) => {
    const page = pages[index];
    job.detail(`Page ${index + 1}`);
    if (opts.skipTextPages) {
      const existing = (await getTextLines(page)).reduce((n, l) => n + l.text.length, 0);
      if (existing > 20) {
        skipped++;
        return;
      }
    }
    if (inBatch >= batch) {
      stopOcr();
      inBatch = 0;
    }
    for (const maxPixels of [maxCanvasPixels, maxCanvasPixels / 2]) {
      await startOcr(opts.language, job.detail, job.signal); // does nothing while the engine is running
      try {
        await readPage(index, maxPixels);
        inBatch++;
        return;
      } catch (err) {
        if (isAbort(err)) throw err;
        console.warn(err);
        lastError = err;
        stopOcr();
        inBatch = 0;
        batch = Math.max(1, batch >> 1);
        job.detail(`Page ${index + 1} failed, trying again with less memory`);
      }
    }
    pagesFailed.push(index + 1);
  });
  if (pagesFailed.length && !results.size) throw lastError;
  job.detail('Saving');
  const doc = await loadPdf(bytes);
  if (results.size) {
    const font = addInvisibleFont(doc);
    for (const [index, { lines, scale }] of results) addTextLayer(doc.getPage(index), font, pages[index], lines, scale);
  }
  const all = [...results.values()].map((r) => r.result);
  return {
    bytes: await savePdf(doc),
    text: all.map((r) => r.fullText.trim()).join('\n\n'),
    pagesDone: results.size,
    pagesSkipped: skipped,
    pagesFailed,
    confidence: all.length ? all.reduce((s, r) => s + r.confidence, 0) / all.length : 0,
  };
}
