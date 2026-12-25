import { decodePDFRawStream, PDFArray, PDFDict, PDFName, PDFNumber, PDFPageLeaf, PDFRawStream, PDFRef, PDFStream, type PDFContext, type PDFDocument, type PDFObject } from 'pdf-lib';
import type { CompressionPreset } from '../types/pdf';
import { disposeCanvas } from './canvasPool';
import { clampCanvasSize, getProfile } from './deviceTier';
import { grayToRgba, jpegOrientation, toGray } from './imageOps';
import { canvasToBlob } from './pdfLoader';
import { loadPdf, N, savePdf } from './pdfOps';
import { multiply, type Matrix } from './coordinates';
import type { JobContext } from '../workers/jobQueue';

export const PRESETS: Record<CompressionPreset, { label: string; hint: string; dpi: number; quality: number }> = {
  lossless: { label: 'Lossless', hint: 'Cleans up structure only. Images stay identical.', dpi: 0, quality: 0 },
  high: { label: 'High', hint: '220 DPI images. For printing.', dpi: 220, quality: 0.86 },
  ebook: { label: 'Ebook', hint: '150 DPI images. For email and reading.', dpi: 150, quality: 0.72 },
  screen: { label: 'Screen', hint: '110 DPI images. Smallest file.', dpi: 110, quality: 0.55 },
};
/** Common upload limits. */
export const SIZE_LIMITS = [100e3, 200e3, 500e3, 1e6, 2e6, 5e6, 10e6, 25e6];

export interface CompressionResult {
  bytes: Uint8Array<ArrayBuffer>;
  before: number;
  after: number;
  /** False when the original was already smaller and is returned untouched. */
  improved: boolean;
  imagesTotal: number;
  imagesChanged: number;
  /** Images that hold more pixels than this device can work on. They are in the file as they were. */
  imagesTooLarge: number;
}

/** Never-Bloat guard: hands back the original unless the new file is really smaller. */
export function neverBloat(original: Uint8Array<ArrayBuffer>, candidate: Uint8Array<ArrayBuffer>): { bytes: Uint8Array<ArrayBuffer>; improved: boolean } {
  return candidate.byteLength < original.byteLength
    ? { bytes: candidate, improved: true }
    : { bytes: original, improved: false };
}

/** `grayscale` drops the colour of images. Text and drawings keep theirs. */
export async function compressPdf(original: Uint8Array<ArrayBuffer>, level: CompressionPreset, job: JobContext, grayscale = false): Promise<CompressionResult> {
  const doc = await loadPdf(original);
  let imagesTotal = 0;
  let imagesChanged = 0;
  let imagesTooLarge = 0;
  if (level !== 'lossless') {
    const { dpi, quality } = PRESETS[level];
    job.detail('Measuring images');
    const images = [...imagePlacements(doc)];
    imagesTotal = images.length;
    await job.each(images, async ([ref, size]) => {
      job.detail('Shrinking images');
      const done = await shrinkImage(doc.context, ref, size, dpi, quality, grayscale).catch((err: unknown) => {
        // The device ran out of memory for this one picture. The others can still shrink.
        if (!(err instanceof RangeError)) throw err;
        console.warn(err);
        return 'too large' as const;
      });
      if (done === 'too large') imagesTooLarge++;
      else if (done) imagesChanged++;
    });
  }
  job.detail('Packing');
  optimizeStructure(doc);
  const { bytes, improved } = neverBloat(original, await savePdf(doc));
  return {
    bytes, improved, before: original.byteLength, after: bytes.byteLength,
    imagesTotal, imagesChanged: improved ? imagesChanged : 0, imagesTooLarge,
  };
}

/* ---------- Lossless structure ---------- */

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Drops thumbnails and editor leftovers, deflates raw streams and merges identical ones. */
export function optimizeStructure(doc: PDFDocument): void {
  const { context } = doc;
  for (const [ref, obj] of context.enumerateIndirectObjects()) {
    if (obj instanceof PDFPageLeaf) {
      obj.delete(N('Thumb'));
      obj.delete(N('PieceInfo'));
    }
    if (obj instanceof PDFRawStream && !obj.dict.has(N('Filter')) && obj.contents.length > 64 && obj.dict.get(N('Type')) !== N('Metadata')) {
      const packed = context.flateStream(obj.contents);
      if (packed.contents.length < obj.contents.length) {
        obj.dict.set(N('Filter'), N('FlateDecode'));
        context.assign(ref, PDFRawStream.of(obj.dict, packed.contents));
      }
    }
  }
  // Merging can make two parents identical, so repeat until nothing changes.
  for (let round = 0; round < 3 && mergeDuplicateStreams(context); round++);
}

function mergeDuplicateStreams(context: PDFContext): boolean {
  const buckets = new Map<string, [PDFRef, PDFRawStream][]>();
  const replace = new Map<PDFRef, PDFRef>();
  for (const [ref, obj] of context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const c = obj.contents;
    let hash = c.length;
    for (let i = 0; i < c.length; i += Math.max(1, c.length >> 10)) hash = (hash * 31 + c[i]) | 0;
    const key = `${hash}|${c.length}|${obj.dict.toString()}`;
    const bucket = buckets.get(key) ?? [];
    const twin = bucket.find(([, o]) => sameBytes(o.contents, c));
    if (twin) replace.set(ref, twin[0]);
    else buckets.set(key, [...bucket, [ref, obj]]);
  }
  if (replace.size === 0) return false;
  const fix = (o: PDFObject | undefined): void => {
    if (o instanceof PDFStream) fix(o.dict);
    else if (o instanceof PDFDict) {
      for (const [k, v] of o.entries()) {
        const to = v instanceof PDFRef ? replace.get(v) : undefined;
        if (to) o.set(k, to);
        else fix(v);
      }
    } else if (o instanceof PDFArray) {
      for (let i = 0; i < o.size(); i++) {
        const v = o.get(i);
        const to = v instanceof PDFRef ? replace.get(v) : undefined;
        if (to) o.set(i, to);
        else fix(v);
      }
    }
  };
  for (const [ref, obj] of context.enumerateIndirectObjects()) if (!replace.has(ref)) fix(obj);
  for (const ref of replace.keys()) context.delete(ref);
  return true;
}

/* ---------- How big is each image really shown? ---------- */

type Token = number | string;

/** Minimal content-stream reader: numbers, names (with slash) and operators. Strings and dicts are skipped. */
export function* contentTokens(src: Uint8Array): Generator<Token> {
  const WS = new Set([0, 9, 10, 12, 13, 32]);
  const DELIM = new Set([...'()<>[]{}/%'].map((c) => c.charCodeAt(0)));
  let i = 0;
  const word = () => {
    const from = i;
    while (i < src.length && !WS.has(src[i]) && !DELIM.has(src[i])) i++;
    return String.fromCharCode(...src.subarray(from, i));
  };
  while (i < src.length) {
    const c = src[i];
    if (WS.has(c)) i++;
    else if (c === 0x25) while (i < src.length && src[i] !== 10 && src[i] !== 13) i++;
    else if (c === 0x28) {
      let depth = 0;
      do {
        if (src[i] === 0x5c) i++;
        else if (src[i] === 0x28) depth++;
        else if (src[i] === 0x29) depth--;
        i++;
      } while (depth > 0 && i < src.length);
    } else if (c === 0x3c && src[i + 1] !== 0x3c) {
      while (i < src.length && src[i] !== 0x3e) i++;
      i++;
    } else if (c === 0x2f) {
      i++;
      yield `/${word()}`;
    } else if (DELIM.has(c)) i++;
    else {
      const w = word();
      if (w === '') {
        i++;
        continue;
      }
      const n = Number(w);
      yield Number.isNaN(n) ? w : n;
      if (w === 'ID') {
        // Inline image data: skip to EI standing alone between white space.
        while (i < src.length && !(WS.has(src[i]) && src[i + 1] === 0x45 && src[i + 2] === 0x49 && (i + 3 >= src.length || WS.has(src[i + 3])))) i++;
        i += 3;
      }
    }
  }
}

function streamBytes(context: PDFContext, contents: PDFObject | undefined): Uint8Array {
  const parts: Uint8Array[] = [];
  const add = (o: PDFObject | undefined) => {
    const s = context.lookup(o);
    if (s instanceof PDFArray) s.asArray().forEach(add);
    else if (s instanceof PDFRawStream) parts.push(decodePDFRawStream(s).decode());
  };
  add(contents);
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length + 1, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length + 1;
    out[at - 1] = 10;
  }
  return out;
}

/** Largest size, in points, at which each image XObject is painted anywhere in the document. */
export function imagePlacements(doc: PDFDocument): Map<PDFRef, { w: number; h: number }> {
  const { context } = doc;
  const found = new Map<PDFRef, { w: number; h: number }>();
  const walk = (data: Uint8Array, resources: PDFDict | undefined, start: Matrix, depth: number) => {
    const xobjects = resources?.lookupMaybe(N('XObject'), PDFDict);
    if (!xobjects) return;
    let ctm = start;
    const stack: Matrix[] = [];
    let args: Token[] = [];
    for (const t of contentTokens(data)) {
      if (typeof t === 'number' || t.startsWith('/')) {
        args.push(t);
        continue;
      }
      if (t === 'q') stack.push(ctm);
      else if (t === 'Q') ctm = stack.pop() ?? start;
      else if (t === 'cm') {
        const m = args.slice(-6);
        if (m.length === 6 && m.every((v) => typeof v === 'number')) ctm = multiply(ctm, m as unknown as Matrix);
      } else if (t === 'Do') {
        const name = String(args[args.length - 1] ?? '').slice(1);
        const ref = xobjects.get(PDFName.of(name));
        const x = context.lookup(ref);
        if (ref instanceof PDFRef && x instanceof PDFRawStream) {
          const subtype = x.dict.lookup(N('Subtype'));
          if (subtype === N('Image')) {
            const size = { w: Math.hypot(ctm[0], ctm[1]), h: Math.hypot(ctm[2], ctm[3]) };
            const old = found.get(ref);
            found.set(ref, old ? { w: Math.max(old.w, size.w), h: Math.max(old.h, size.h) } : size);
          } else if (subtype === N('Form') && depth < 6) {
            const m = x.dict.lookupMaybe(N('Matrix'), PDFArray)?.asArray().map((v) => (v instanceof PDFNumber ? v.asNumber() : 0));
            const inner = m?.length === 6 ? multiply(ctm, m as unknown as Matrix) : ctm;
            walk(streamBytes(context, x), x.dict.lookupMaybe(N('Resources'), PDFDict) ?? resources, inner, depth + 1);
          }
        }
      }
      args = [];
    }
  };
  for (const page of doc.getPages()) {
    const res = context.lookup(page.node.getInheritableAttribute(N('Resources')));
    try {
      walk(streamBytes(context, page.node.get(N('Contents'))), res instanceof PDFDict ? res : undefined, [1, 0, 0, 1, 0, 0], 0);
    } catch {
      // A content stream we cannot read only means its images keep their size.
    }
  }
  return found;
}

/* ---------- Image re-encoding ---------- */

/** Undoes PNG row prediction, which pdf-lib's decoder leaves in place. */
export function undoPredictor(data: Uint8Array, columns: number, colors: number): Uint8Array {
  const row = columns * colors;
  const rows = Math.floor(data.length / (row + 1));
  const out = new Uint8Array(rows * row);
  for (let y = 0; y < rows; y++) {
    const type = data[y * (row + 1)];
    for (let x = 0; x < row; x++) {
      const raw = data[y * (row + 1) + 1 + x];
      const left = x >= colors ? out[y * row + x - colors] : 0;
      const up = y > 0 ? out[(y - 1) * row + x] : 0;
      const corner = y > 0 && x >= colors ? out[(y - 1) * row + x - colors] : 0;
      let p = 0;
      if (type === 1) p = left;
      else if (type === 2) p = up;
      else if (type === 3) p = (left + up) >> 1;
      else if (type === 4) {
        const e = left + up - corner;
        const [a, b, c] = [Math.abs(e - left), Math.abs(e - up), Math.abs(e - corner)];
        p = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      out[y * row + x] = raw + p;
    }
  }
  return out;
}

function componentsOf(context: PDFContext, cs: PDFObject | undefined): number {
  const o = context.lookup(cs);
  if (o === N('DeviceRGB')) return 3;
  if (o === N('DeviceGray')) return 1;
  if (o instanceof PDFArray) {
    const kind = o.lookup(0);
    if (kind === N('CalRGB')) return 3;
    if (kind === N('CalGray')) return 1;
    if (kind === N('ICCBased')) {
      const profile = o.lookup(1);
      const n = profile instanceof PDFStream ? profile.dict.lookup(N('N')) : undefined;
      return n instanceof PDFNumber ? n.asNumber() : 0;
    }
  }
  return 0;
}

/** Decodes a deflated 8-bit gray or RGB image. Null for formats better left alone. */
function decodeFlate(context: PDFContext, stream: PDFRawStream, w: number, h: number, comps: number): ImageData | null {
  const bpc = stream.dict.lookup(N('BitsPerComponent'));
  if (!(bpc instanceof PDFNumber) || bpc.asNumber() !== 8 || (comps !== 1 && comps !== 3)) return null;
  let data = decodePDFRawStream(stream).decode();
  const parmsRaw = context.lookup(stream.dict.get(N('DecodeParms')));
  const parms = parmsRaw instanceof PDFArray ? parmsRaw.lookup(0) : parmsRaw;
  const predictor = parms instanceof PDFDict ? parms.lookup(N('Predictor')) : undefined;
  if (predictor instanceof PDFNumber && predictor.asNumber() > 1) {
    if (predictor.asNumber() < 10) return null;
    data = undoPredictor(data, w, comps);
  }
  if (data.length < w * h * comps) return null;
  const img = new ImageData(w, h);
  for (let i = 0, j = 0; j < w * h * 4; i += comps, j += 4) {
    img.data[j] = data[i];
    img.data[j + 1] = data[comps === 3 ? i + 1 : i];
    img.data[j + 2] = data[comps === 3 ? i + 2 : i];
    img.data[j + 3] = 255;
  }
  return img;
}

/** How many times the device's canvas limit a packed image may hold and still be unpacked: 4 means 16 bytes of memory per canvas pixel. */
const UNPACK_FACTOR = 4;

/**
 * The parts of a JPEG without its EXIF segments, when it carries a rotation tag. A PDF shows the picture as stored;
 * the browser's decoder would obey the tag and hand back a turned picture.
 */
export function withoutExif(jpeg: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer>[] {
  if (jpegOrientation(jpeg) === 1) return [jpeg];
  const v = new DataView(jpeg.buffer, jpeg.byteOffset, jpeg.byteLength);
  const parts = [jpeg.subarray(0, 2)];
  let p = 2;
  while (p + 4 <= jpeg.length && jpeg[p] === 0xff && jpeg[p + 1] !== 0xda) {
    const end = p + 2 + v.getUint16(p + 2);
    const exif = jpeg[p + 1] === 0xe1 && p + 8 <= jpeg.length && v.getUint32(p + 4) === 0x45786966;
    if (!exif) parts.push(jpeg.subarray(p, end));
    p = end;
  }
  parts.push(jpeg.subarray(p));
  return parts;
}

/** Re-encodes one image if that makes it smaller, or if its colour has to go. */
async function shrinkImage(context: PDFContext, ref: PDFRef, shown: { w: number; h: number }, dpi: number, quality: number, grayscale: boolean): Promise<boolean | 'too large'> {
  const stream = context.lookup(ref);
  if (!(stream instanceof PDFRawStream)) return false;
  const { dict } = stream;
  const wObj = dict.lookup(N('Width'));
  const hObj = dict.lookup(N('Height'));
  if (!(wObj instanceof PDFNumber) || !(hObj instanceof PDFNumber)) return false;
  const [w, h] = [wObj.asNumber(), hObj.asNumber()];
  if (w * h < 64 * 64 || dict.lookup(N('ImageMask'))?.toString() === 'true' || dict.has(N('Mask')) || dict.has(N('Decode'))) return false;
  const filterRaw = context.lookup(dict.get(N('Filter')));
  const filter = filterRaw instanceof PDFArray ? (filterRaw.size() === 1 ? filterRaw.lookup(0) : null) : filterRaw;
  const comps = componentsOf(context, dict.get(N('ColorSpace')));

  let source: ImageBitmap | ImageData | null = null;
  if (filter === N('DCTDecode') && (comps === 1 || comps === 3)) {
    source = await createImageBitmap(new Blob(withoutExif(stream.contents as Uint8Array<ArrayBuffer>), { type: 'image/jpeg' })).catch(() => null);
  } else if (filter === N('FlateDecode')) {
    // Unpacked, this kind of image takes four bytes a pixel, all at once.
    if (w * h > getProfile().maxCanvasPixels * UNPACK_FACTOR) return 'too large';
    source = decodeFlate(context, stream, w, h, comps);
  }
  if (!source) return false;

  // Never enlarge. Images hardly over the target keep their pixels and only change quality.
  const k = Math.min(1, Math.max((shown.w / 72) * dpi / w, (shown.h / 72) * dpi / h));
  const scale = k > 0.9 ? 1 : k;
  // A poster-sized page can ask for more pixels than a small phone can hold.
  const { w: nw, h: nh } = clampCanvasSize(Math.round(w * scale), Math.round(h * scale), getProfile().maxCanvasPixels);
  const canvas = document.createElement('canvas');
  try {
    canvas.width = nw;
    canvas.height = nh;
    const ctx = canvas.getContext('2d');
    if (!ctx) return false;
    ctx.imageSmoothingQuality = 'high';
    if (source instanceof ImageData) {
      const bmp = await createImageBitmap(source);
      ctx.drawImage(bmp, 0, 0, nw, nh);
      bmp.close();
    } else {
      ctx.drawImage(source, 0, 0, nw, nh);
      source.close();
    }
    const decolour = grayscale && comps === 3;
    if (decolour) {
      const px = ctx.getImageData(0, 0, nw, nh);
      grayToRgba(toGray(px.data), px.data);
      ctx.putImageData(px, 0, 0);
    }
    const jpeg = new Uint8Array(await (await canvasToBlob(canvas, 'image/jpeg', quality)).arrayBuffer());
    if (jpeg.length >= stream.contents.length && !decolour) return false;
    dict.set(N('Width'), PDFNumber.of(nw));
    dict.set(N('Height'), PDFNumber.of(nh));
    dict.set(N('BitsPerComponent'), PDFNumber.of(8));
    dict.set(N('ColorSpace'), N('DeviceRGB'));
    dict.set(N('Filter'), N('DCTDecode'));
    dict.delete(N('DecodeParms'));
    context.assign(ref, PDFRawStream.of(dict, jpeg));
    return true;
  } finally {
    disposeCanvas(canvas);
  }
}
