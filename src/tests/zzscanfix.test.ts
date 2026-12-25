import { describe, it } from 'vitest';
import { findPage, flattenQuad, quadSize, rimToTrim, warpQuad, sidesOnBorder, type Quad } from '../core/docDetect';
import { applyScanFilter } from '../core/imageOps';
import { drawScene, sheetAt, wood, cornerError, type Scene } from './photoScenes';

const shrink = (rgba: Uint8ClampedArray, w: number, h: number, k: number) => {
  const [sw, sh] = [Math.floor(w / k), Math.floor(h / k)];
  const out = new Uint8ClampedArray(sw * sh * 4);
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) for (let c = 0; c < 4; c++) {
    let s = 0;
    for (let j = 0; j < k; j++) for (let i = 0; i < k; i++) s += rgba[((y * k + j) * w + x * k + i) * 4 + c];
    out[(y * sw + x) * 4 + c] = s / (k * k);
  }
  return { rgba: out, w: sw, h: sh };
};
const dirt = (rgba: Uint8ClampedArray, w: number, h: number, band: number, floor: number) => {
  let [n, bad, low] = [0, 0, 255];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (x >= band && x < w - band && y >= band && y < h - band) continue;
    const g = (rgba[(y * w + x) * 4] * 77 + rgba[(y * w + x) * 4 + 1] * 150 + rgba[(y * w + x) * 4 + 2] * 29) >> 8;
    n++; if (g < floor) bad++; low = Math.min(low, g);
  }
  return { share: +(bad / n).toFixed(4), low };
};
describe('explore', () => {
  const cases: [string, number, number, number, Omit<Scene, 'w' | 'h' | 'sheet'>, Parameters<typeof sheetAt>[2]][] = [
    ['small turn', 320, 240, 1, { text: true }, { turn: 8, lean: 0.15 }],
    ['small wood noise', 320, 240, 1, { text: true, desk: wood, noise: 14 }, { turn: 8, lean: 0.15 }],
    ['small -12', 320, 240, 1, {}, { turn: -12, sw: 0.45, sh: 0.8 }],
    ['small lean', 320, 240, 1, { text: true }, { sw: 0.5, sh: 0.7, lean: 0.3, turn: -18 }],
    ['big upright', 720, 960, 3, { text: true }, { turn: -4, sw: 0.64, sh: 0.68 }],
    ['big wood', 720, 960, 3, { text: true, desk: wood, noise: 6 }, { turn: 9, lean: 0.2, sw: 0.6, sh: 0.6 }],
  ];
  it.each(cases)('%s', (name, w, h, k, shot, pose) => {
    const sheet = sheetAt(w, h, pose);
    const photo = drawScene({ w, h, sheet, ...shot });
    const small = k > 1 ? shrink(photo, w, h, k) : { rgba: photo, w, h };
    const quad = findPage(small.rgba, small.w, small.h);
    if (!quad) return console.log(name, 'NOT FOUND');
    const size = quadSize(quad, w, h);
    const plain = warpQuad(photo, w, h, quad, size.w, size.h);
    const trim = rimToTrim(plain, size.w, size.h, sidesOnBorder(quad));
    const d0 = dirt(plain, size.w, size.h, 2, 190);
    const flat = flattenQuad(photo, w, h, quad, size.w, size.h);
    const d1 = dirt(flat.rgba, flat.w, flat.h, 2, 190);
    const m0 = dirt(applyScanFilter(plain.slice(), size.w, size.h, 'magic'), size.w, size.h, 2, 200);
    const m1 = dirt(applyScanFilter(flat.rgba.slice(), flat.w, flat.h, 'magic'), flat.w, flat.h, 2, 200);
    console.log(name, 'err', cornerError(quad, sheet as Quad, w, h).toFixed(4), 'size', size, 'trim', trim, 'plain', d0, 'clean', d1, 'magic', m0, m1);
  });
});
