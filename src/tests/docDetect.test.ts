import { describe, expect, it, vi } from 'vitest';
import { findPage, flattenQuad, FULL_QUAD, isFullQuad, isUsableQuad, moveCorner, quadRect, quadSize, rimToTrim, sidesOnBorder, turnQuad, warpQuad, type Point, type Quad } from '../core/docDetect';
import { applyScanFilter } from '../core/imageOps';
import type { ImagePrepResponse, PageFindRequest, PageFindResponse, ScanWarpRequest } from '../types/workers';
import { cloth, cornerError, dice, drawScene, ontoSheet, sheetAt, wood, type Scene } from './photoScenes';

const W = 320;
const H = 240;
type Rgb = [number, number, number];
type Shot = Omit<Scene, 'w' | 'h'>;
const find = (shot: Shot) => findPage(drawScene({ w: W, h: H, ...shot }), W, H);
/** What is left of a sheet that reaches beyond the photo. */
const inFrame = (q: Quad) => q.map((p) => ({ x: Math.min(1, Math.max(0, p.x)), y: Math.min(1, Math.max(0, p.y)) })) as Quad;
/** Corners must land within half a percent of the photo's long side: under two pixels here, fifteen on a full photo. */
const CLOSE = 0.005;
const expectFound = (shot: Shot & { sheet: Quad }, truth = shot.sheet) => {
  const found = find(shot);
  expect(found).not.toBeNull();
  expect(cornerError(found!, truth, W, H)).toBeLessThan(CLOSE);
};
const tilted = sheetAt(W, H, { turn: 8, lean: 0.15 });

describe('finding the page in a photo', () => {
  it.each([0, 5, -12, 20, 30, -30])('finds a sheet turned by %i degrees', (turn) => {
    expectFound({ sheet: sheetAt(W, H, { turn, sw: 0.45, sh: 0.8 }) });
  });

  it.each([
    ['leaning back', { lean: 0.2 }],
    ['leaning back strongly', { lean: 0.4 }],
    ['leaning forward', { lean: -0.3 }],
    ['leaning sideways and turned', { leanX: 0.3, turn: 15 }],
    ['leaning back and turned', { lean: 0.3, turn: -18 }],
  ])('finds a sheet %s', (_, pose) => {
    const sheet = sheetAt(W, H, { sw: 0.5, sh: 0.7, ...pose });
    expectFound({ sheet, text: true }, inFrame(sheet));
  });

  it('is not misled by print, sensor noise, a dark picture or a folded corner on the sheet', () => {
    expectFound({ sheet: tilted, text: true, noise: 14 });
    expectFound({ sheet: tilted, over: (x, y, under) => (x > 0.3 && x < 0.7 && y > 0.25 && y < 0.5 ? [40, 50, 60] : under) });
    expectFound({ sheet: tilted, text: true, over: (x, y, under) => (x + y < 0.42 ? [52, 46, 44] : under) });
  });

  it('follows the sheet through lamp falloff and a hard shadow', () => {
    expectFound({ sheet: sheetAt(W, H, { turn: 10 }), text: true, noise: 4, light: (x, y) => 0.45 + 0.55 * x * (1 - y * 0.3) });
    expectFound({ sheet: sheetAt(W, H, { turn: -7 }), text: true, light: (x, y) => (x + y > 1.1 ? 0.62 : 1) });
    // The dark end of the paper is darker than the bright end of this desk: no single brightness level separates them.
    expectFound({ sheet: sheetAt(W, H, { turn: 6 }), desk: () => [150, 150, 146], light: (x) => 0.5 + 0.5 * x, text: true, noise: 3 });
  });

  it('tells paper from wood grain, a checked cloth and a pale desk', () => {
    expectFound({ sheet: sheetAt(W, H, { turn: 12, lean: 0.2 }), desk: wood, text: true, noise: 5 });
    expectFound({ sheet: tilted, desk: wood, text: true, noise: 14 });
    expectFound({ sheet: sheetAt(W, H, { turn: -9 }), desk: cloth, text: true, noise: 10 });
    expectFound({ sheet: tilted, desk: () => [168, 166, 160], text: true, noise: 4 });
  });

  it('finds coloured paper by its brightness', () => {
    expectFound({ sheet: sheetAt(W, H, { turn: 6 }), paper: [250, 228, 60], desk: () => [120, 120, 120] });
  });

  it('keeps to the sheet with a thumb on it and a phone beside it', () => {
    const thumb = (x: number, y: number, under: Rgb): Rgb => (((x - 0.5) / 0.05) ** 2 + ((y - 0.95) / 0.16) ** 2 < 1 ? [150, 100, 80] : under);
    expectFound({ sheet: tilted, text: true, over: thumb });
    const phone = (x: number, y: number, under: Rgb): Rgb => (x > 0.78 && x < 0.95 && y > 0.3 && y < 0.7 ? [225, 225, 230] : under);
    expectFound({ sheet: sheetAt(W, H, { cx: 0.4, sw: 0.5, sh: 0.8, turn: 5 }), text: true, over: phone });
  });

  it('takes the border of the photo as a side when the sheet leaves it', () => {
    for (const pose of [{ cy: 0.3, sw: 0.5, sh: 0.9 }, { cx: 0.72, sw: 0.5, sh: 0.6, turn: 4 }, { cx: 0.7, cy: 0.7, sw: 0.8, sh: 0.9 }, { sw: 0.6, sh: 1.3 }]) {
      const sheet = sheetAt(W, H, pose);
      expectFound({ sheet, text: true }, inFrame(sheet));
    }
  });

  it('puts back a corner that the border of the photo cut off', () => {
    const sheet = sheetAt(W, H, { cy: 0.47, sw: 0.5, sh: 0.86, turn: 10 });
    expect(sheet[0].y).toBeLessThan(0);
    expectFound({ sheet }, inFrame(sheet));
  });

  it.each<[string, Shot]>([
    ['a photo that is all paper', { sheet: sheetAt(W, H, { sw: 1.4, sh: 1.4 }), text: true }],
    ['a page darker towards its corners', { sheet: sheetAt(W, H, { sw: 1.5, sh: 1.5 }), text: true, light: (x, y) => 1 - 1.6 * ((x - 0.5) ** 2 + (y - 0.5) ** 2) }],
    ['a flat image', { sheet: null, desk: () => [200, 200, 200] }],
    ['a screenshot full of boxes', { sheet: null, desk: (x, y) => (x % 80 < 60 && y % 60 < 40 ? [250, 250, 250] : [230, 232, 236]) }],
    ['paper barely lighter than the desk', { sheet: sheetAt(W, H, { turn: 5 }), paper: [200, 200, 200], desk: () => [184, 184, 184], noise: 3 }],
    ['white paper on a white desk', { sheet: tilted, paper: [240, 240, 240], desk: () => [236, 236, 232] }],
    ['a sheet under a fifth of the photo', { sheet: sheetAt(W, H, { sw: 0.3, sh: 0.4 }) }],
    ['a sheet with a single side in view', { sheet: sheetAt(W, H, { cx: 1, sw: 1, sh: 1.4 }) }],
    ['a bare wooden table', { sheet: null, desk: wood, noise: 5 }],
    ['a lamp spot on a table', { sheet: null, desk: wood, light: (x, y) => 0.5 + 0.9 * Math.exp(-(((x - 0.5) / 0.3) ** 2 + ((y - 0.5) / 0.3) ** 2)) }],
    ['a sheet with something white lying across its side', { sheet: sheetAt(W, H, { cx: 0.4, sw: 0.5, sh: 0.8 }), over: (x, y, under) => (x > 0.6 && x < 0.9 && y > 0.3 && y < 0.6 ? [230, 230, 230] : under) }],
  ])('finds no page in %s', (_, shot) => {
    expect(find(shot)).toBeNull();
  });

  it('gives up on an image too small to judge', () => {
    expect(findPage(new Uint8ClampedArray(40 * 40 * 4), 40, 40)).toBeNull();
  });

  it('starts the corners at the top left and goes round clockwise', () => {
    const found = find({ sheet: sheetAt(W, H, { turn: 25 }) })!;
    expect(isUsableQuad(found)).toBe(true);
    expect(found[0].x + found[0].y).toBeLessThan(found[2].x + found[2].y);
    expect(found[1].x).toBeGreaterThan(found[3].x);
  });
});

describe('straightening a cut', () => {
  /** A board of 8 by 6 fields with two coloured ones, as seen at a place on the sheet. */
  const board = (p: Point): Rgb => {
    const [col, row] = [Math.floor(p.x * 8), Math.floor(p.y * 6)];
    if (col === 1 && row === 1) return [220, 30, 30];
    if (col === 6 && row === 4) return [30, 60, 220];
    return (col + row) % 2 ? [20, 20, 20] : [240, 240, 240];
  };
  const [SW, SH] = [300, 220];
  const photoOf = (sheet: Quad) => {
    const place = ontoSheet(sheet);
    const rgba = new Uint8ClampedArray(SW * SH * 4).fill(255);
    for (let y = 0; y < SH; y++) {
      for (let x = 0; x < SW; x++) {
        const on = place({ x: (x + 0.5) / SW, y: (y + 0.5) / SH });
        rgba.set(on ? board(on) : [90, 140, 90], (y * SW + x) * 4);
      }
    }
    return rgba;
  };

  it.each([{ turn: 0 }, { turn: 17 }, { turn: -8, lean: 0.35 }, { turn: 25, leanX: 0.3 }])('puts every field of a board back in its place: %o', (pose) => {
    const sheet = sheetAt(SW, SH, { sw: 0.55, sh: 0.6, ...pose });
    const [dw, dh] = [160, 120];
    const flat = warpQuad(photoOf(sheet), SW, SH, sheet, dw, dh);
    expect(flat.length).toBe(dw * dh * 4);
    for (let row = 0; row < 6; row++) {
      for (let col = 0; col < 8; col++) {
        const i = (Math.floor((row + 0.5) * 20) * dw + Math.floor((col + 0.5) * 20)) * 4;
        const want = board({ x: (col + 0.5) / 8, y: (row + 0.5) / 6 });
        for (let c = 0; c < 3; c++) expect(Math.abs(flat[i + c] - want[c])).toBeLessThan(12);
        expect(flat[i + 3]).toBe(255);
      }
    }
    // Nothing of the green around the sheet is left, not even along the rim.
    let green = 0;
    for (let i = 0; i < flat.length; i += 4) if (flat[i + 1] > flat[i] + 30 && flat[i + 1] > flat[i + 2] + 30) green++;
    expect(green).toBeLessThan((dw + dh) * 2);
  });

  it('returns the same pixels for the whole image at its own size', () => {
    const rnd = dice(3);
    const [w, h] = [37, 23];
    const rgba = Uint8ClampedArray.from({ length: w * h * 4 }, () => rnd() * 256);
    expect(warpQuad(rgba, w, h, FULL_QUAD, w, h)).toEqual(rgba);
    // Also when the pixels do not start on a four-byte boundary.
    const shifted = new Uint8ClampedArray(rgba.length + 1);
    shifted.set(rgba, 1);
    expect(warpQuad(shifted.subarray(1), w, h, FULL_QUAD, w, h)).toEqual(rgba);
  });

  it('cuts a level box without blending in what lies outside', () => {
    const [w, h] = [40, 20];
    const rgba = new Uint8ClampedArray(w * h * 4).fill(255);
    for (let y = 0; y < h; y++) for (let x = 0; x < w / 2; x++) rgba.set([200, 0, 0], (y * w + x) * 4);
    const right: Quad = [{ x: 0.5, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0.5, y: 1 }];
    expect(new Set(warpQuad(rgba, w, h, right, 20, 20))).toEqual(new Set([255]));
  });

  it('straightens the same cut the same way after each quarter turn of the photo', () => {
    // A red mark near the sheet's top left corner, a blue one near its bottom right.
    const sheet: Quad = [{ x: 0.2, y: 0.1 }, { x: 0.9, y: 0.25 }, { x: 0.8, y: 0.95 }, { x: 0.1, y: 0.7 }];
    const place = ontoSheet(sheet);
    const mark = (p: Point): Rgb => (Math.hypot(p.x - 0.2, p.y - 0.15) < 0.08 ? [220, 30, 30] : Math.hypot(p.x - 0.8, p.y - 0.85) < 0.08 ? [30, 60, 220] : [240, 240, 240]);
    let [w, h] = [200, 120];
    let photo = new Uint8ClampedArray(w * h * 4).fill(255);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const on = place({ x: (x + 0.5) / w, y: (y + 0.5) / h });
        photo.set(on ? mark(on) : [90, 140, 90], (y * w + x) * 4);
      }
    }
    /** The picture turned 90 degrees clockwise, pixel for pixel. */
    const turned = (src: Uint8ClampedArray, sw: number, sh: number) => {
      const out = new Uint8ClampedArray(src.length);
      for (let y = 0; y < sw; y++) for (let x = 0; x < sh; x++) out.set(src.subarray(((sh - 1 - x) * sw + y) * 4, ((sh - 1 - x) * sw + y) * 4 + 4), (y * sh + x) * 4);
      return out;
    };
    const first = quadSize(sheet, w, h);
    let want = warpQuad(photo, w, h, sheet, first.w, first.h);
    let [ww, wh] = [first.w, first.h];
    // Where the marks are after 0, 1, 2 and 3 turns: red starts top left and goes round clockwise.
    const red = [[0.2, 0.15], [0.85, 0.2], [0.8, 0.85], [0.15, 0.8]];
    let quad = sheet;
    for (let turn = 0; turn < 4; turn++) {
      const size = quadSize(quad, w, h);
      expect([size.w, size.h]).toEqual([ww, wh]);
      const flat = warpQuad(photo, w, h, quad, size.w, size.h);
      const at = (x: number, y: number) => [...flat.subarray((Math.floor(y * size.h) * size.w + Math.floor(x * size.w)) * 4, (Math.floor(y * size.h) * size.w + Math.floor(x * size.w)) * 4 + 3)];
      expect(at(red[turn][0], red[turn][1])).toEqual([220, 30, 30]);
      expect(at(1 - red[turn][0], 1 - red[turn][1])).toEqual([30, 60, 220]);
      // And it is, to a rounding step, the first result turned along with the photo.
      expect(Math.max(...flat.map((v, i) => Math.abs(v - want[i])))).toBeLessThanOrEqual(2);
      [photo, want, quad] = [turned(photo, w, h), turned(want, ww, wh), turnQuad(quad)];
      [w, h, ww, wh] = [h, w, wh, ww];
    }
    expect(quad.every((p, i) => Math.abs(p.x - sheet[i].x) < 1e-9 && Math.abs(p.y - sheet[i].y) < 1e-9)).toBe(true);
  });

  it('never reads outside the photo, whatever shape it is given', () => {
    const [w, h] = [50, 40];
    const photo = new Uint8ClampedArray(w * h * 4).fill(200);
    const shapes: Quad[] = [
      [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 0.5, y: 0.5 }, { x: 0.2, y: 0.2 }], // all on one line
      [{ x: 0.5, y: 0.5 }, { x: 0.5, y: 0.5 }, { x: 0.5, y: 0.5 }, { x: 0.5, y: 0.5 }], // one point
      [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }, { x: 1, y: 1 }], // crossed over
      [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1e-9 }, { x: 0, y: 1 }], // a corner folded flat
      [{ x: -5, y: -5 }, { x: 7, y: 0 }, { x: 9, y: 9 }, { x: 0, y: 3 }], // far outside
      [{ x: NaN, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }],
    ];
    for (const shape of shapes) expect(new Set(warpQuad(photo, w, h, shape, 30, 30))).toEqual(new Set([200]));
  });

  it('sizes the result by the mean of opposite sides', () => {
    expect(quadSize(FULL_QUAD, 800, 600)).toEqual({ w: 800, h: 600 });
    expect(quadSize([{ x: 0.25, y: 0.1 }, { x: 0.75, y: 0.1 }, { x: 1, y: 0.9 }, { x: 0, y: 0.9 }], 1000, 500)).toEqual({ w: 750, h: Math.round(Math.hypot(250, 400)) });
    expect(quadSize(turnQuad(FULL_QUAD), 600, 800)).toEqual({ w: 600, h: 800 });
  });
});

describe('clean edges on a cut', () => {
  // The share of the outermost two pixels all round that is darker than paper, and the darkest of them.
  const rim = (rgba: Uint8ClampedArray, w: number, h: number, floor: number) => {
    let [n, bad, low] = [0, 0, 255];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (x >= 2 && x < w - 2 && y >= 2 && y < h - 2) continue;
      const g = (rgba[(y * w + x) * 4] * 77 + rgba[(y * w + x) * 4 + 1] * 150 + rgba[(y * w + x) * 4 + 2] * 29) >> 8;
      n++;
      if (g < floor) bad++;
      low = Math.min(low, g);
    }
    return { share: bad / n, low };
  };
  // A phone photo is far larger than the picture the page is searched in: the corners found are a pixel or two off.
  const shrink = (rgba: Uint8ClampedArray, w: number, h: number, k: number) => {
    const [sw, sh] = [Math.floor(w / k), Math.floor(h / k)];
    const out = new Uint8ClampedArray(sw * sh * 4);
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) for (let c = 0; c < 4; c++) {
      let sum = 0;
      for (let j = 0; j < k; j++) for (let i = 0; i < k; i++) sum += rgba[((y * k + j) * w + x * k + i) * 4 + c];
      out[(y * sw + x) * 4 + c] = sum / (k * k);
    }
    return { rgba: out, w: sw, h: sh };
  };
  const scenes: [string, number, number, number, Omit<Scene, 'w' | 'h' | 'sheet'>, Parameters<typeof sheetAt>[2]][] = [
    ['a sheet turned a little', 320, 240, 1, { text: true }, { turn: 8, lean: 0.15 }],
    ['a sheet on wood, with sensor noise', 320, 240, 1, { text: true, desk: wood, noise: 14 }, { turn: 8, lean: 0.15 }],
    ['a narrow sheet turned the other way', 320, 240, 1, {}, { turn: -12, sw: 0.45, sh: 0.8 }],
    ['a sheet seen from the side', 320, 240, 1, { text: true }, { sw: 0.5, sh: 0.7, lean: 0.3, turn: -18 }],
    ['a large photo, the page found in a third of its size', 720, 960, 3, { text: true }, { turn: -4, sw: 0.64, sh: 0.68 }],
    ['a large photo on wood', 720, 960, 3, { text: true, desk: wood, noise: 6 }, { turn: 9, lean: 0.2, sw: 0.6, sh: 0.6 }],
  ];

  it.each(scenes)('leaves no sliver of the desk round %s', (_, w, h, k, shot, pose) => {
    const photo = drawScene({ w, h, sheet: sheetAt(w, h, pose), ...shot });
    const small = k > 1 ? shrink(photo, w, h, k) : { rgba: photo, w, h };
    const quad = findPage(small.rgba, small.w, small.h);
    if (!quad) throw new Error('no page found');
    const size = quadSize(quad, w, h);
    // What the cut was before: the desk shows in the outermost pixels, and "Magic colour" turns it into a dark line.
    const plain = warpQuad(photo, w, h, quad, size.w, size.h);
    expect(rim(plain, size.w, size.h, 190).low).toBeLessThan(190);
    const flat = flattenQuad(photo, w, h, quad, size.w, size.h);
    expect(rim(flat.rgba, flat.w, flat.h, 190)).toMatchObject({ share: 0 });
    expect(rim(applyScanFilter(flat.rgba.slice(), flat.w, flat.h, 'magic'), flat.w, flat.h, 200)).toMatchObject({ share: 0 });
    // Paid for with a few pixels: never more than a fiftieth of a side, and a pixel of slack.
    expect(size.w - flat.w).toBeLessThanOrEqual(2 * Math.max(3, Math.ceil(size.w * 0.02)));
    expect(size.h - flat.h).toBeLessThanOrEqual(2 * Math.max(3, Math.ceil(size.h * 0.02)));
  });

  // A page of 200 x 300 with paper of one tone, to draw on.
  const page = (draw: (x: number, y: number) => number) => {
    const [w, h] = [200, 300];
    const rgba = new Uint8ClampedArray(w * h * 4).fill(255);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) rgba.fill(draw(x, y), (y * w + x) * 4, (y * w + x) * 4 + 3);
    return { rgba, w, h };
  };

  it('does not touch a photo that was not cut, even with print right at its edge', () => {
    const { rgba, w, h } = page((x, y) => (x < 2 || y % 20 < 3 ? 30 : 235));
    expect(sidesOnBorder(FULL_QUAD)).toEqual([true, true, true, true]);
    const flat = flattenQuad(rgba, w, h, FULL_QUAD, w, h);
    expect([flat.w, flat.h]).toEqual([w, h]);
    expect(flat.rgba).toEqual(rgba);
  });

  it('trims a side that was cut and leaves one that lies on the border of the photo', () => {
    // A dark line down the left and along the top, as a sliver of desk leaves it.
    const { rgba, w, h } = page((x, y) => (x < 2 || y < 2 ? 40 : 235));
    expect(rimToTrim(rgba, w, h)).toEqual([4, 0, 0, 4]);
    expect(rimToTrim(rgba, w, h, [true, false, false, false])).toEqual([0, 0, 0, 4]);
    const quad = [{ x: 0.1, y: 0 }, { x: 0.9, y: 0 }, { x: 0.9, y: 0.8 }, { x: 0.1, y: 0.8 }] as Quad;
    expect(sidesOnBorder(quad)).toEqual([true, false, false, false]);
  });

  it('keeps print that runs to the edge of the sheet', () => {
    // A black bar across the head of the page and a picture bleeding off its right side are print, not desk.
    const { rgba, w, h } = page((x, y) => (y < 40 || (x > 150 && y > 100 && y < 200) ? 20 : 235));
    expect(rimToTrim(rgba, w, h)).toEqual([0, 0, 0, 0]);
    // Lines of text that start at the very edge are deeper than any sliver: they stay too.
    const lines = page((x, y) => (x < 60 && y % 12 > 7 && y > 12 && y < 288 ? 20 : 235));
    expect(rimToTrim(lines.rgba, lines.w, lines.h)).toEqual([0, 0, 0, 0]);
  });

  it('never takes more than a fiftieth of a side', () => {
    // Desk five pixels deep down the left of a page 200 wide: the trim stops at four, the fiftieth.
    const { rgba, w, h } = page((x) => (x < 5 ? 40 : 235));
    expect(rimToTrim(rgba, w, h)[3]).toBeLessThanOrEqual(4);
  });
});

describe('the corners of a cut', () => {
  const slanted: Quad = [{ x: 0.2, y: 0.1 }, { x: 0.9, y: 0.25 }, { x: 0.8, y: 0.95 }, { x: 0.1, y: 0.7 }];

  it('follows the image through four quarter turns', () => {
    const once = turnQuad(slanted);
    // What was bottom left is top left after a clockwise turn.
    expect(once[0].x).toBeCloseTo(1 - slanted[3].y);
    expect(once[0].y).toBeCloseTo(slanted[3].x);
    expect(isUsableQuad(once)).toBe(true);
    const back = turnQuad(turnQuad(turnQuad(once)));
    back.forEach((p, i) => {
      expect(p.x).toBeCloseTo(slanted[i].x);
      expect(p.y).toBeCloseTo(slanted[i].y);
    });
    expect(isFullQuad(turnQuad(FULL_QUAD))).toBe(true);
  });

  it('moves one corner and leaves the other three', () => {
    const moved = moveCorner(FULL_QUAD, 0, 0.2, 0.3);
    expect(moved).toEqual([{ x: 0.2, y: 0.3 }, FULL_QUAD[1], FULL_QUAD[2], FULL_QUAD[3]]);
    expect(moveCorner(moved, 2, 0.7, 0.8)[2]).toEqual({ x: 0.7, y: 0.8 });
  });

  it('keeps a corner inside the image', () => {
    expect(moveCorner(slanted, 0, -3, -2)[0]).toEqual({ x: 0, y: 0 });
    const out = moveCorner(slanted, 2, 4, 0.5)[2];
    expect(out.x).toBe(1);
    expect(out.y).toBeCloseTo(0.5);
  });

  it('stops a corner before the shape folds over or shuts', () => {
    // Top left dragged far past the opposite corner.
    const crossed = moveCorner(FULL_QUAD, 0, 1, 1);
    expect(isUsableQuad(crossed)).toBe(true);
    expect(crossed[0].x + crossed[0].y).toBeLessThan(1);
    // Top right pushed in until the shape would get a dent.
    const dented = moveCorner(slanted, 1, 0.3, 0.6);
    expect(isUsableQuad(dented)).toBe(true);
    // Whatever is dragged wherever, the result stays a usable shape inside the image.
    const rnd = dice(11);
    let q = slanted;
    for (let n = 0; n < 2000; n++) {
      q = moveCorner(q, Math.floor(rnd() * 4), rnd() * 1.6 - 0.3, rnd() * 1.6 - 0.3);
      expect(isUsableQuad(q)).toBe(true);
      expect(q.every((p) => p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1)).toBe(true);
    }
  });

  it('slides along the limit instead of sticking to it', () => {
    // Pulled straight down past the bottom left corner, the top left one still follows sideways.
    const low = moveCorner(FULL_QUAD, 0, 0, 2);
    expect(low[0].x).toBe(0);
    expect(low[0].y).toBeCloseTo(0.99);
    const slid = moveCorner(low, 0, 0.6, 2);
    expect(slid[0].x).toBeGreaterThan(0.25);
    expect(slid[0].x + slid[0].y).toBeCloseTo(0.99);
    expect(isUsableQuad(slid)).toBe(true);
  });

  it('knows the whole image and a level box from a slanted cut', () => {
    expect(isFullQuad(FULL_QUAD)).toBe(true);
    expect(isFullQuad(slanted)).toBe(false);
    expect(quadRect(FULL_QUAD)).toEqual({ x: 0, y: 0, w: 1, h: 1 });
    expect(quadRect([{ x: 0.1, y: 0.2 }, { x: 0.6, y: 0.2 }, { x: 0.6, y: 0.5 }, { x: 0.1, y: 0.5 }])).toEqual({ x: 0.1, y: 0.2, w: 0.5, h: 0.3 });
    expect(quadRect(slanted)).toBeNull();
    expect(quadRect(moveCorner(FULL_QUAD, 0, 0.2, 0.3))).toBeNull();
  });
});

describe('image worker: page finding and straightening', () => {
  const ask = async (req: ScanWarpRequest | PageFindRequest) => {
    const scope = { postMessage: vi.fn(), onmessage: (_: { data: typeof req }) => {} };
    vi.stubGlobal('self', scope);
    vi.resetModules();
    await import('../workers/imagePrep.worker');
    scope.onmessage({ data: req });
    vi.unstubAllGlobals();
    expect(scope.postMessage).toHaveBeenCalledTimes(1);
    return scope.postMessage.mock.calls[0] as [ImagePrepResponse | PageFindResponse, ArrayBuffer[]];
  };
  const sheet = sheetAt(W, H, { turn: 12, lean: 0.2 });
  const photo = () => drawScene({ w: W, h: H, sheet, text: true }).buffer as ArrayBuffer;

  it('answers with the corners of the page, or with none', async () => {
    const [found] = await ask({ id: '3', op: 'FIND_PAGE', width: W, height: H, rgbaBuffer: photo() });
    if (!found.ok || !('quad' in found) || !found.quad) throw new Error('no page found');
    expect(found.id).toBe('3');
    expect(cornerError(found.quad, sheet, W, H)).toBeLessThan(CLOSE);
    const blank = new Uint8ClampedArray(W * H * 4).fill(230).buffer as ArrayBuffer;
    expect((await ask({ id: '4', op: 'FIND_PAGE', width: W, height: H, rgbaBuffer: blank }))[0]).toEqual({ id: '4', ok: true, quad: null });
  });

  it('straightens and filters in one step and hands over the new pixels', async () => {
    const [reply, transfer] = await ask({ id: '5', op: 'SCAN_WARP', width: W, height: H, rgbaBuffer: photo(), quad: sheet, outWidth: 150, outHeight: 200, filter: 'bw' });
    if (!reply.ok || !('rgbaBuffer' in reply)) throw new Error('no pixels');
    expect(reply.id).toBe('5');
    // The outermost pixels, where the desk shows through, are trimmed: the page comes back a little smaller than asked.
    const { width: w, height: h } = reply;
    expect(150 - w).toBeGreaterThanOrEqual(0);
    expect(150 - w).toBeLessThanOrEqual(6);
    expect(200 - h).toBeGreaterThanOrEqual(0);
    expect(200 - h).toBeLessThanOrEqual(8);
    expect(transfer).toEqual([reply.rgbaBuffer]); // moved, not copied
    const px = new Uint8ClampedArray(reply.rgbaBuffer);
    expect(px.length).toBe(w * h * 4);
    // Black print on white paper and nothing of the desk: the whole rim of the result is paper.
    expect(new Set(px)).toEqual(new Set([0, 255]));
    for (let x = 0; x < w; x++) for (const y of [0, h - 1]) expect(px[(y * w + x) * 4]).toBe(255);
    for (let y = 0; y < h; y++) for (const x of [0, w - 1]) expect(px[(y * w + x) * 4]).toBe(255);
  });
});
