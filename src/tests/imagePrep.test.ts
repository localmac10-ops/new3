import { describe, expect, it, vi } from 'vitest';
import type { ImagePrepRequest, ImagePrepResponse, SignatureCutoutRequest } from '../types/workers';
import { applyScanFilter, binarize, estimateSkew, extractSignature, jpegOrientation, otsu, prepareForOcr, rotateGray, stretchContrast, toGray, undoDeskew, dragCorner, FULL_CROP, turnCrop } from '../core/imageOps';

const W = 400;
const H = 500;
/** Fake text page: dark dashes in rows on gray paper. */
function page(ink = 60, paper = 200): Uint8Array {
  const g = new Uint8Array(W * H).fill(paper);
  for (let row = 60; row < 440; row += 24) {
    for (let y = row; y < row + 8; y++) for (let x = 50; x < 350; x++) if (x % 14 < 10) g[y * W + x] = ink;
  }
  return g;
}
const rgba = (gray: Uint8Array) => Uint8ClampedArray.from({ length: gray.length * 4 }, (_, i) => (i % 4 === 3 ? 255 : gray[i >> 2]));

describe('image preparation', () => {
  it('converts to gray by brightness', () => {
    expect([...toGray(new Uint8Array([255, 255, 255, 255, 0, 0, 0, 255, 0, 255, 0, 255]))]).toEqual([255, 0, 149]);
  });

  it('stretches faint scans to full range and leaves blank pages alone', () => {
    const g = stretchContrast(page(120, 170));
    expect([...new Set(g)].sort()).toEqual([0, 255]);
    expect(new Set(stretchContrast(new Uint8Array(1000).fill(200)))).toEqual(new Set([200]));
  });

  it('cuts off the darkest and brightest two percent', () => {
    const g = new Uint8Array(1000).fill(150);
    g.fill(90, 0, 100);
    g.fill(0, 0, 15); // specks
    g.fill(255, 985); // glare
    g.fill(210, 900, 985);
    const out = stretchContrast(g);
    expect([out[50], out[950], out[500]]).toEqual([0, 255, 128]);
  });

  it('finds the threshold between ink and paper', () => {
    const { threshold, separation } = otsu(page(60, 200));
    expect(threshold).toBeGreaterThanOrEqual(60);
    expect(threshold).toBeLessThan(200);
    expect(separation).toBeGreaterThan(0.9);
    expect([...new Set(binarize(page(60, 200), threshold))].sort()).toEqual([0, 255]);
  });

  it.each([-4, -1.5, 0, 2, 5])('measures a skew of %f degrees', (deg) => {
    const tilted = rotateGray(page(), W, H, deg);
    expect(Math.abs(Math.abs(estimateSkew(tilted, W, H, 130)) - Math.abs(deg))).toBeLessThan(0.5);
  });

  it('leaves tilts under 0.7 degrees alone', () => {
    const angle = (deg: number) => Math.abs(prepareForOcr(rgba(rotateGray(page(), W, H, deg)), W, H, { applyOtsu: true, applyDeskew: true }).skewAngleDeg);
    expect(angle(0.5)).toBe(0);
    expect(angle(1)).toBeGreaterThanOrEqual(0.7);
    expect(angle(9)).toBeLessThanOrEqual(5);
  });

  it('straightens a tilted page and maps points back onto the original', () => {
    const tilted = rotateGray(page(), W, H, 3);
    const { gray, skewAngleDeg: angle } = prepareForOcr(rgba(tilted), W, H, { applyOtsu: true, applyDeskew: true });
    expect(Math.abs(angle)).toBeGreaterThan(2.4);
    expect(Math.abs(estimateSkew(gray, W, H, 130))).toBeLessThan(0.6);
    const c = undoDeskew(W / 2, H / 2, W, H, angle);
    expect([c.x, c.y]).toEqual([W / 2, H / 2]);
    // An ink pixel of the straightened page must land on ink in the tilted one.
    const x = 60;
    const y = 64;
    const row = Array.from({ length: 30 }, (_, i) => y + i).find((yy) => gray[yy * W + x] === 0) as number;
    const p = undoDeskew(x, row + 3, W, H, angle);
    expect(tilted[Math.round(p.y) * W + Math.round(p.x)]).toBeLessThan(170);
  });
});

describe('scan filters', () => {
  it('leaves the original untouched', () => {
    const px = rgba(page());
    expect(applyScanFilter(px.slice(), W, H, 'original')).toEqual(px);
  });

  it('black and white survives a shadow across the page', () => {
    const g = page(60, 210);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) g[y * W + x] = g[y * W + x] * (1 - (0.55 * x) / W);
    const out = applyScanFilter(rgba(g), W, H, 'bw');
    const at = (x: number, y: number) => out[(y * W + x) * 4];
    expect(new Set([out[0], at(200, 250), at(380, 480)])).toEqual(new Set([255]));
    expect(at(60, 64)).toBe(0);
    expect(at(340, 64)).toBe(0);
  });

  it('magic levels a shadow and keeps ink dark, and a blank page stays clean', () => {
    const g = page(60, 210);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) g[y * W + x] = g[y * W + x] * (1 - (0.55 * x) / W);
    const out = applyScanFilter(rgba(g), W, H, 'magic');
    const at = (x: number, y: number) => out[(y * W + x) * 4];
    for (const x of [5, 100, 200, 300, 395]) expect(at(x, 30)).toBeGreaterThan(230); // paper, bright side to dark side
    expect(at(60, 64)).toBeLessThan(110);
    expect(at(340, 64)).toBeLessThan(110);
    let seed = 7;
    const grain = Uint8Array.from({ length: W * H }, () => 190 + ((seed = (seed * 16807) % 2147483647) % 17));
    expect(new Set(applyScanFilter(rgba(grain), W, H, 'bw'))).toEqual(new Set([255]));
  });

  it('black and white removes colour, magic colour keeps it', () => {
    const px = new Uint8ClampedArray(W * H * 4).fill(255);
    for (let i = 0; i < W * 40 * 4; i += 4) px.set([200, 40, 40], i);
    const bw = applyScanFilter(px.slice(), W, H, 'bw');
    expect(bw[0] === bw[1] && bw[1] === bw[2]).toBe(true);
    const color = applyScanFilter(px.slice(), W, H, 'magic');
    expect(color[0] - color[1]).toBeGreaterThan(80);
  });
});

describe('photo signature', () => {
  it('cuts out the ink with a transparent background', () => {
    const g = new Uint8Array(W * H).fill(215);
    for (let i = 0; i < 200; i++) for (let t = 0; t < 5; t++) g[(200 + (i >> 2) + t) * W + 100 + i] = 40;
    const s = extractSignature(rgba(g), W, H);
    expect(s).not.toBeNull();
    if (!s) return;
    expect(s.w).toBeGreaterThan(190);
    expect(s.w).toBeLessThan(240);
    const alpha = (x: number, y: number) => s.rgba[(y * s.w + x) * 4 + 3];
    expect(alpha(s.w - 1, 0)).toBe(0); // paper above the end of a stroke that runs downhill
    expect(alpha(2, 2)).toBeGreaterThan(200);
  });
  it('never keeps pixels brighter than paper', () => {
    const g = new Uint8Array(W * H).fill(255);
    for (let y = 200; y < 210; y++) g.fill(214, y * W + 100, y * W + 300); // a faint crease
    for (let y = 240; y < 246; y++) g.fill(50, y * W + 100, y * W + 300);
    expect(extractSignature(rgba(g), W, H)).toMatchObject({ w: 200, h: 6 });
  });
  it('says so when there is no ink', () => {
    expect(extractSignature(rgba(new Uint8Array(W * H).fill(230)), W, H)).toBeNull();
  });
});

describe('scan crop', () => {
  it('moves one corner, keeps the opposite one, and stays inside the image', () => {
    const cut = dragCorner(FULL_CROP, 'tl', 0.2, 0.3);
    expect(cut).toEqual({ x: 0.2, y: 0.3, w: 0.8, h: 0.7 });
    expect(dragCorner(cut, 'br', 5, 5)).toEqual(cut);
    const tiny = dragCorner(cut, 'br', 0, 0);
    expect([tiny.x, tiny.y]).toEqual([0.2, 0.3]);
    expect(tiny.w).toBeCloseTo(0.1);
    expect(tiny.h).toBeCloseTo(0.1);
  });

  it('follows the image through four quarter turns', () => {
    const cut = { x: 0.1, y: 0.2, w: 0.5, h: 0.3 };
    const once = turnCrop(cut);
    expect([once.x, once.y, once.w, once.h].map((v) => Math.round(v * 100))).toEqual([50, 10, 30, 50]);
    const back = turnCrop(turnCrop(turnCrop(once)));
    for (const k of ['x', 'y', 'w', 'h'] as const) expect(back[k]).toBeCloseTo(cut[k]);
  });
});

describe('image worker messages', () => {
  const ask = async (req: ImagePrepRequest | SignatureCutoutRequest) => {
    const scope = { postMessage: vi.fn(), onmessage: (_: { data: typeof req }) => {} };
    vi.stubGlobal('self', scope);
    vi.resetModules();
    await import('../workers/imagePrep.worker');
    scope.onmessage({ data: req });
    vi.unstubAllGlobals();
    expect(scope.postMessage).toHaveBeenCalledTimes(1);
    const [reply, transfer] = scope.postMessage.mock.calls[0] as [ImagePrepResponse, ArrayBuffer[]];
    if (reply.ok) expect(transfer).toEqual([reply.rgbaBuffer]); // moved, not copied
    return reply;
  };
  const size = { id: '7', width: W, height: H };
  const tilted = () => rgba(rotateGray(page(), W, H, 3)).buffer as ArrayBuffer;

  it('prepares a page for OCR and reports what it did', async () => {
    const r = await ask({ ...size, op: 'OCR_PREPROCESS', rgbaBuffer: tilted(), applyOtsu: true, applyDeskew: true });
    if (!r.ok) throw new Error(r.error);
    expect(r).toMatchObject(size);
    expect(Math.abs(r.skewAngleDeg ?? 0)).toBeGreaterThan(2.4);
    expect(r.otsuThreshold).toBeGreaterThan(0);
    const px = new Uint8ClampedArray(r.rgbaBuffer);
    expect(px.length).toBe(W * H * 4);
    expect(new Set(px)).toEqual(new Set([0, 255]));
    expect(px.every((v, i) => i % 4 !== 3 || v === 255)).toBe(true);
  });

  it('does only the steps it was asked for', async () => {
    const r = await ask({ ...size, op: 'OCR_PREPROCESS', rgbaBuffer: tilted(), applyOtsu: false, applyDeskew: false });
    if (!r.ok) throw new Error(r.error);
    expect(r.skewAngleDeg).toBe(0);
    expect(r.otsuThreshold).toBeUndefined();
    expect(new Set(new Uint8ClampedArray(r.rgbaBuffer)).size).toBeGreaterThan(2);
  });

  it('answers a failure with the same id', async () => {
    const blank = rgba(new Uint8Array(W * H).fill(230)).buffer as ArrayBuffer;
    expect(await ask({ ...size, op: 'SIGNATURE_CUTOUT', rgbaBuffer: blank })).toEqual({ id: '7', ok: false, error: expect.stringContaining('No ink found') });
  });
});

/** The smallest JPEG start that carries a rotation tag: SOI, optional JFIF, EXIF with one entry, start of scan. */
function taggedJpeg(turn: number, little: boolean, withJfif = false): Uint8Array {
  const u16 = (n: number) => (little ? [n & 255, n >> 8] : [n >> 8, n & 255]);
  const u32 = (n: number) => (little ? [...u16(n & 0xffff), ...u16(n >>> 16)] : [...u16(n >>> 16), ...u16(n & 0xffff)]);
  const tiff = [...(little ? [0x49, 0x49] : [0x4d, 0x4d]), ...u16(42), ...u32(8), ...u16(1), ...u16(0x0112), ...u16(3), ...u32(1), ...u16(turn), 0, 0, ...u32(0)];
  const exif = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
  const jfif = withJfif ? [0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0] : [];
  return new Uint8Array([0xff, 0xd8, ...jfif, 0xff, 0xe1, (exif.length + 2) >> 8, (exif.length + 2) & 255, ...exif, 0xff, 0xda, 0, 2]);
}

describe('photo rotation tag', () => {
  it('reads the tag in both byte orders, also behind a JFIF header', () => {
    expect(jpegOrientation(taggedJpeg(6, true))).toBe(6);
    expect(jpegOrientation(taggedJpeg(8, false))).toBe(8);
    expect(jpegOrientation(taggedJpeg(3, false, true))).toBe(3);
    expect(jpegOrientation(taggedJpeg(1, true))).toBe(1);
  });

  it('treats a missing, broken or cut-off tag as upright', () => {
    expect(jpegOrientation(new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0, 2]))).toBe(1);
    expect(jpegOrientation(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe(1);
    expect(jpegOrientation(new Uint8Array(0))).toBe(1);
    expect(jpegOrientation(taggedJpeg(9, true))).toBe(1);
    const whole = taggedJpeg(6, true);
    // The entry ends at byte 34: any cut before that has no complete tag.
    for (let n = 2; n < 34; n++) expect(jpegOrientation(whole.subarray(0, n))).toBe(1);
  });
});
