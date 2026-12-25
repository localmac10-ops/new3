/* Finds the sheet of paper in a photo and straightens it. Pure typed-array math: runs in the image worker and in unit tests. */
import { histogram, toGray } from './imageOps';

type Bytes = Uint8Array | Uint8ClampedArray;

/** A place in an image, 0..1 from its top left corner. */
export interface Point { x: number; y: number }
/** Top left, top right, bottom right, bottom left. */
export type Quad = [Point, Point, Point, Point];
export const FULL_QUAD: Quad = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];

/* ---------- The four corners of a cut ---------- */

/** Two neighbouring sides must span at least this much area, so no corner folds flat or shut. */
const MIN_SPAN = 0.01;
const turnAt = (a: Point, b: Point, c: Point) => (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);

/** Corners in order, every corner a real corner, nothing folded over. */
export function isUsableQuad(q: Quad): boolean {
  return q.every((p, i) => turnAt(p, q[(i + 1) % 4], q[(i + 2) % 4]) >= MIN_SPAN);
}

/**
 * Moves one corner to the allowed place nearest to (x, y): inside the image, and where the four corners still make a
 * usable shape. A corner dragged past a limit slides along it.
 */
export function moveCorner(q: Quad, corner: number, x: number, y: number): Quad {
  const put = (p: Point) => q.map((old, i) => (i === corner ? p : old)) as Quad;
  // A finger that drifts off the photo still steers the corner along its edge.
  x = Math.min(1, Math.max(0, x));
  y = Math.min(1, Math.max(0, y));
  // Every rule is a straight limit for the moving corner: gx * x + gy * y + rest >= 0.
  const limits: [number, number, number][] = [[1, 0, 0], [-1, 0, 1], [0, 1, 0], [0, -1, 1]];
  for (const i of [corner, (corner + 2) % 4, (corner + 3) % 4]) {
    const span = (p: Point) => {
      const at = put(p);
      return turnAt(at[i], at[(i + 1) % 4], at[(i + 2) % 4]) - MIN_SPAN - 1e-9;
    };
    const rest = span({ x: 0, y: 0 });
    limits.push([span({ x: 1, y: 0 }) - rest, span({ x: 0, y: 1 }) - rest, rest]);
  }
  const allowed = (p: Point) => limits.every(([gx, gy, rest]) => gx * p.x + gy * p.y + rest >= -1e-12);
  // The nearest allowed place is the wish itself, its foot on one limit, or a point where two limits cross.
  const tries: Point[] = [{ x, y }];
  limits.forEach(([gx, gy, rest], n) => {
    const over = (gx * x + gy * y + rest) / (gx * gx + gy * gy || 1);
    tries.push({ x: x - gx * over, y: y - gy * over });
    for (const [hx, hy, other] of limits.slice(n + 1)) {
      const det = gx * hy - gy * hx;
      if (Math.abs(det) > 1e-9) tries.push({ x: (gy * other - hy * rest) / det, y: (hx * rest - gx * other) / det });
    }
  });
  let best: Point | null = null;
  for (const p of tries) {
    if (allowed(p) && (!best || Math.hypot(p.x - x, p.y - y) < Math.hypot(best.x - x, best.y - y))) best = p;
  }
  // The crossing of two limits can miss 0 or 1 by a rounding error.
  return best ? put({ x: Math.min(1, Math.max(0, best.x)), y: Math.min(1, Math.max(0, best.y)) }) : q;
}

/** The same cut after the image turned 90 degrees clockwise. */
export function turnQuad(q: Quad): Quad {
  const turned = (p: Point) => ({ x: 1 - p.y, y: p.x });
  return [turned(q[3]), turned(q[0]), turned(q[1]), turned(q[2])];
}

const NEAR = 1e-4;

/** The box of a cut whose sides run along the image's sides, or null for a slanted one. */
export function quadRect(q: Quad): { x: number; y: number; w: number; h: number } | null {
  const level = Math.abs(q[0].y - q[1].y) < NEAR && Math.abs(q[3].y - q[2].y) < NEAR;
  const plumb = Math.abs(q[0].x - q[3].x) < NEAR && Math.abs(q[1].x - q[2].x) < NEAR;
  if (!level || !plumb || q[1].x <= q[0].x || q[3].y <= q[0].y) return null;
  return { x: q[0].x, y: q[0].y, w: q[1].x - q[0].x, h: q[3].y - q[0].y };
}

export function isFullQuad(q: Quad): boolean {
  return q.every((p, i) => Math.abs(p.x - FULL_QUAD[i].x) < NEAR && Math.abs(p.y - FULL_QUAD[i].y) < NEAR);
}

/** Pixel size of the straightened cut from an image of `sw` by `sh` pixels: the mean of opposite sides. */
export function quadSize(q: Quad, sw: number, sh: number): { w: number; h: number } {
  const side = (a: Point, b: Point) => Math.hypot((b.x - a.x) * sw, (b.y - a.y) * sh);
  return {
    w: Math.max(1, Math.round((side(q[0], q[1]) + side(q[3], q[2])) / 2)),
    h: Math.max(1, Math.round((side(q[0], q[3]) + side(q[1], q[2])) / 2)),
  };
}

/* ---------- Straightening ---------- */

/**
 * The projection that carries the unit square onto four points:
 * x = (a u + b v + c) / (g u + h v + 1), y = (d u + e v + f) / (g u + h v + 1).
 */
export function squareToQuad(p: readonly Point[]): [number, number, number, number, number, number, number, number] {
  const [sx, sy] = [p[0].x - p[1].x + p[2].x - p[3].x, p[0].y - p[1].y + p[2].y - p[3].y];
  const [dx1, dy1, dx2, dy2] = [p[1].x - p[2].x, p[1].y - p[2].y, p[3].x - p[2].x, p[3].y - p[2].y];
  const det = dx1 * dy2 - dx2 * dy1;
  const g = det ? (sx * dy2 - dx2 * sy) / det : 0;
  const h = det ? (dx1 * sy - sx * dy1) / det : 0;
  return [p[1].x - p[0].x + g * p[1].x, p[3].x - p[0].x + h * p[3].x, p[0].x, p[1].y - p[0].y + g * p[1].y, p[3].y - p[0].y + h * p[3].y, p[0].y, g, h];
}

/**
 * Pulls the four corners of `quad` out to an upright image of `dw` by `dh` pixels. Each pixel is blended from its four
 * nearest. Pixels are handled as whole 32-bit words, two colour channels at a time, which is what makes six megapixels
 * take a fraction of a second.
 */
export function warpQuad(src: Bytes, sw: number, sh: number, quad: Quad, dw: number, dh: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(dw * dh * 4);
  const to = new Uint32Array(out.buffer);
  // Word access needs the pixels to start on a four-byte boundary.
  const from = src.byteOffset % 4 === 0 ? new Uint32Array(src.buffer, src.byteOffset, sw * sh) : new Uint32Array(src.slice(0, sw * sh * 4).buffer);
  const [a, b, c, d, e, f, g, h] = squareToQuad(quad.map((p) => ({ x: p.x * sw, y: p.y * sh })));
  const maxX = sw - 1;
  const maxY = sh - 1;
  const EVEN = 0x00ff00ff;
  const HALF = 0x00800080;
  for (let j = 0, o = 0; j < dh; j++) {
    const v = (j + 0.5) / dh;
    const xn = b * v + c;
    const yn = e * v + f;
    const zn = h * v + 1;
    for (let i = 0; i < dw; i++, o++) {
      const u = (i + 0.5) / dw;
      const z = 1 / (g * u + zn);
      // Pixel centres sit half a pixel in from the corner of the image.
      let x = (a * u + xn) * z - 0.5;
      let y = (d * u + yn) * z - 0.5;
      x = x < 0 ? 0 : x > maxX ? maxX : x;
      y = y < 0 ? 0 : y > maxY ? maxY : y;
      const x0 = x | 0;
      const y0 = y | 0;
      // Shares of the right and the lower neighbour, in 256ths.
      const fx = ((x - x0) * 256 + 0.5) | 0;
      const fy = ((y - y0) * 256 + 0.5) | 0;
      const at = y0 * sw + x0;
      const right = x0 < maxX ? 1 : 0;
      const below = y0 < maxY ? sw : 0;
      const p00 = from[at];
      const p01 = from[at + right];
      const p10 = from[at + below];
      const p11 = from[at + below + right];
      const gx = 256 - fx;
      const gy = 256 - fy;
      // Bytes 0 and 2 of a pixel leave room between them for the blend to carry into; bytes 1 and 3 do once shifted down.
      // Whole-number multiplication that wraps at 32 bits is exact here: no sum passes 255 * 256 per byte.
      const topA = ((Math.imul(p00 & EVEN, gx) + Math.imul(p01 & EVEN, fx) + HALF) >>> 8) & EVEN;
      const topB = ((Math.imul((p00 >>> 8) & EVEN, gx) + Math.imul((p01 >>> 8) & EVEN, fx) + HALF) >>> 8) & EVEN;
      const lowA = ((Math.imul(p10 & EVEN, gx) + Math.imul(p11 & EVEN, fx) + HALF) >>> 8) & EVEN;
      const lowB = ((Math.imul((p10 >>> 8) & EVEN, gx) + Math.imul((p11 >>> 8) & EVEN, fx) + HALF) >>> 8) & EVEN;
      to[o] = (((Math.imul(topA, gy) + Math.imul(lowA, fy) + HALF) >>> 8) & EVEN) | ((((Math.imul(topB, gy) + Math.imul(lowB, fy) + HALF) >>> 8) & EVEN) << 8);
    }
  }
  return out;
}

/* ---------- Clean edges ---------- */

/** How deep the rim of a straightened cut is looked at, as a share of the side across it, and at least this many pixels. */
const RIM_SHARE = 0.02;
const RIM_MIN = 3;
/** A rim pixel belongs to the desk when it is this far from the paper further in: in gray levels, and as a share of the paper's brightness. */
const RIM_STEP = 18;
const RIM_STEP_SHARE = 0.1;
/** One line in ten may keep a trace: a bent corner or a stray shadow must not cost the whole side its margin. */
const RIM_LINES = 0.9;

/** Which sides of a cut (top, right, bottom, left) run along the border of the photo. Nothing lies beyond those. */
export function sidesOnBorder(q: Quad): boolean[] {
  const along = (a: Point, b: Point) => (a.x < NEAR && b.x < NEAR) || (a.x > 1 - NEAR && b.x > 1 - NEAR) || (a.y < NEAR && b.y < NEAR) || (a.y > 1 - NEAR && b.y > 1 - NEAR);
  return q.map((p, i) => along(p, q[(i + 1) % 4]));
}

/**
 * How many pixels to take off the top, right, bottom and left of a straightened cut so that no sliver of the desk
 * stays along it. A corner set a pixel or two outside the sheet leaves such a sliver, and a filter turns it into a
 * dark broken line. Each line across a side is followed inwards from the rim for as long as it differs from the
 * paper just beyond the strip that is looked at; a line that differs all the way is print or a picture, not a sliver,
 * and counts as clean. `skip` names the sides to leave alone.
 */
export function rimToTrim(rgba: Bytes, w: number, h: number, skip: boolean[] = []): [number, number, number, number] {
  const gray = (x: number, y: number) => {
    const i = (y * w + x) * 4;
    return (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8;
  };
  const side = (n: number): number => {
    const flat = n % 2 === 0;
    const [across, along] = flat ? [h, w] : [w, h];
    const deep = Math.max(RIM_MIN, Math.ceil(across * RIM_SHARE));
    if (skip[n] || across < deep * 4 || along < 8) return 0;
    // `d` pixels in from the rim, at place `t` along it.
    const at = (t: number, d: number) => (n === 0 ? gray(t, d) : n === 1 ? gray(w - 1 - d, t) : n === 2 ? gray(t, h - 1 - d) : gray(d, t));
    const runs = new Uint16Array(along);
    for (let t = 0; t < along; t++) {
      const paper = (at(t, deep) + at(t, deep + 1) + at(t, deep + 2)) / 3;
      const step = Math.max(RIM_STEP, paper * RIM_STEP_SHARE);
      let run = 0;
      while (run < deep && Math.abs(at(t, run) - paper) > step) run++;
      runs[t] = run < deep ? run : 0;
    }
    const worst = runs.sort()[Math.min(along - 1, Math.floor(along * RIM_LINES))];
    // The last pixel of a sliver is a blend of desk and paper, too faint to count but not to see.
    return worst ? Math.min(deep, worst + 2) : 0;
  };
  return [side(0), side(1), side(2), side(3)];
}

/** Pulls a cut straight and takes the slivers of desk off its rim. The result can be a few pixels smaller than asked for. */
export function flattenQuad(src: Bytes, sw: number, sh: number, quad: Quad, dw: number, dh: number): { rgba: Uint8ClampedArray; w: number; h: number } {
  const flat = warpQuad(src, sw, sh, quad, dw, dh);
  const [top, right, bottom, left] = rimToTrim(flat, dw, dh, sidesOnBorder(quad));
  const [w, h] = [dw - left - right, dh - top - bottom];
  if (w === dw && h === dh) return { rgba: flat, w, h };
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) rgba.set(flat.subarray(((y + top) * dw + left) * 4, ((y + top) * dw + left + w) * 4), y * w * 4);
  return { rgba, w, h };
}

/* ---------- Finding the page ---------- */

/** A smaller sheet is more likely something lying on the desk than the page meant. */
const MIN_AREA = 0.2;
/** How much of the found shape and the four-cornered outline must agree. A blob or a crumpled sheet stays below. */
const MIN_FIT = 0.9;
/** The paper must be this much lighter than what lies beside it, along every side: in gray levels, and as a share of its own brightness. */
const MIN_DROP = 16;
const MIN_DROP_SHARE = 0.15;
/** A corner that left the photo by more than this share of it cannot be put back by guessing. */
const MAX_OUTSIDE = 0.05;
/** A sheet seen at an angle keeps its corners within this of square. */
const MIN_CORNER_DEG = 50;

interface Px { x: number; y: number }
/** nx * x + ny * y = c, with (nx, ny) one pixel long and pointing away from the page. */
interface Line { nx: number; ny: number; c: number }
interface Found { quad: Quad; score: number }

/**
 * The paper in a small photo (256 to 400 pixels on the long side), or null when no sheet stands out clearly.
 * Light areas are cut out at several brightness levels; the one that is nearly a four-cornered shape, at least a fifth
 * of the photo and clearly lighter than its surroundings on every side wins. Its sides are then laid along the
 * strongest edge nearby and crossed to give the corners.
 */
export function findPage(rgba: Bytes, w: number, h: number): Quad | null {
  if (w < 48 || h < 48 || rgba.length < w * h * 4) return null;
  // White paper is light in every colour; wood and cloth are not. Coloured paper needs plain brightness.
  for (const channel of [whiteness(rgba), toGray(rgba)]) {
    const sums = integral(channel, w, h);
    const soft = boxMean(sums, w, h, 2);
    const fine = boxMean(sums, w, h, 1);
    let best: Found | null = null;
    for (const mask of lightAreas(soft, w, h)) {
      for (const region of bigRegions(mask, w, h)) {
        const found = fitQuad(region.page, region.area, fine, w, h);
        if (found && (!best || found.score > best.score)) best = found;
      }
    }
    if (best) return best.quad;
  }
  return null;
}

function whiteness(rgba: Bytes): Uint8Array {
  const out = new Uint8Array(rgba.length / 4);
  for (let i = 0, j = 0; j < out.length; i += 4, j++) out[j] = Math.min(rgba[i], rgba[i + 1], rgba[i + 2]);
  return out;
}

/** Running totals, so the sum of any box costs four lookups. */
function integral(v: Uint8Array, w: number, h: number): Float64Array {
  const sums = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += v[y * w + x];
      sums[(y + 1) * (w + 1) + x + 1] = sums[y * (w + 1) + x + 1] + row;
    }
  }
  return sums;
}

function boxMean(sums: Float64Array, w: number, h: number, r: number, scale = 1): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(w, x + r + 1);
      const s = sums[y1 * (w + 1) + x1] - sums[y0 * (w + 1) + x1] - sums[y1 * (w + 1) + x0] + sums[y0 * (w + 1) + x0];
      out[y * w + x] = (s * scale) / ((x1 - x0) * (y1 - y0));
    }
  }
  return out;
}

/**
 * Candidate cut-outs of "light" pixels. Three use one brightness level for the whole photo: between the two main
 * tones, and between the tones of each half. Two compare each pixel with its wider neighbourhood instead, which
 * follows the page through shadow and lamp falloff.
 */
function* lightAreas(v: Uint8Array, w: number, h: number): Generator<Uint8Array> {
  const counts = histogram(v);
  const mid = split(counts, 0, 255);
  const mask = new Uint8Array(v.length);
  for (const level of new Set([mid, split(counts, mid + 1, 255), split(counts, 0, mid)])) {
    for (let i = 0; i < v.length; i++) mask[i] = v[i] > level ? 1 : 0;
    yield mask;
  }
  const around = integral(v, w, h);
  const reach = Math.round(Math.max(w, h) / 8);
  for (const share of [0.9, 0.95]) {
    const floor = boxMean(around, w, h, reach, share);
    for (let i = 0; i < v.length; i++) mask[i] = v[i] > floor[i] ? 1 : 0;
    yield mask;
  }
}

/** Otsu's level between the two main tones among the brightness values `lo` to `hi`. */
function split(counts: Uint32Array, lo: number, hi: number): number {
  let [total, sum] = [0, 0];
  for (let g = lo; g <= hi; g++) {
    total += counts[g];
    sum += g * counts[g];
  }
  let [best, level, below, sumBelow] = [-1, lo, 0, 0];
  for (let g = lo; g < hi; g++) {
    below += counts[g];
    sumBelow += g * counts[g];
    if (below === 0 || below === total) continue;
    const gap = sumBelow / below - (sum - sumBelow) / (total - below);
    const between = below * (total - below) * gap * gap;
    if (between > best) [best, level] = [between, g];
  }
  return level;
}

/** Spreads from the pixels on the stack through their four neighbours, turning every `from` it reaches into `to`. Returns how many it took. */
function flood(grid: Uint8Array | Int32Array, w: number, stack: Int32Array, top: number, from: number, to: number): number {
  const n = grid.length;
  let count = 0;
  while (top > 0) {
    const i = stack[--top];
    const x = i % w;
    count++;
    if (x > 0 && grid[i - 1] === from) {
      grid[i - 1] = to;
      stack[top++] = i - 1;
    }
    if (x < w - 1 && grid[i + 1] === from) {
      grid[i + 1] = to;
      stack[top++] = i + 1;
    }
    if (i >= w && grid[i - w] === from) {
      grid[i - w] = to;
      stack[top++] = i - w;
    }
    if (i + w < n && grid[i + w] === from) {
      grid[i + w] = to;
      stack[top++] = i + w;
    }
  }
  return count;
}

/** Every joined light area that could be the page, with the print and pictures inside it filled in. */
function* bigRegions(mask: Uint8Array, w: number, h: number): Generator<{ page: Uint8Array; area: number }> {
  const n = w * h;
  const stack = new Int32Array(n);
  // -1 light and not looked at yet, 0 dark, otherwise the number of its area.
  const label = new Int32Array(n);
  for (let i = 0; i < n; i++) label[i] = -mask[i];
  for (let start = 0, id = 1; start < n; start++) {
    if (label[start] !== -1) continue;
    const mine = id++;
    label[start] = mine;
    stack[0] = start;
    if (flood(label, w, stack, 1, -1, mine) < n * MIN_AREA * 0.6) continue;
    // What the photo's border reaches without crossing the area is outside. The rest is the page, holes included.
    const page = new Uint8Array(n);
    for (let i = 0; i < n; i++) page[i] = label[i] === mine ? 2 : 1;
    let top = 0;
    const seed = (i: number) => {
      if (page[i] !== 1) return;
      page[i] = 0;
      stack[top++] = i;
    };
    for (let x = 0; x < w; x++) (seed(x), seed(n - 1 - x));
    for (let y = 0; y < h; y++) (seed(y * w), seed(y * w + w - 1));
    yield { page, area: n - flood(page, w, stack, top, 1, 0) };
  }
}

/** The four-cornered outline of a filled area, or null when it is not a sheet of paper. */
function fitQuad(page: Uint8Array, area: number, v: Uint8Array, w: number, h: number): Found | null {
  let shape = outline(page, w, h);
  if (shape.length < 4) return null;
  // Drop the corners that add next to nothing, then the short sides: rounded corners, a folded tip, the border of the photo.
  shape = fourSides(simplify(shape, 4, area * 0.004), w, h);
  if (shape.length !== 4) return null;

  // Lay each side along the strongest edge near it and note how much lighter the page is than what lies beyond.
  let cutSides = 0;
  let weakest = 255;
  const lines: Line[] = [];
  for (let i = 0; i < 4; i++) {
    const [a, b] = [shape[i], shape[(i + 1) % 4]];
    const edge = border(a, w, h) & border(b, w, h);
    if (edge) {
      cutSides++;
      lines.push(edge & 1 ? { nx: -1, ny: 0, c: 0.5 } : edge & 2 ? { nx: 1, ny: 0, c: w - 0.5 } : edge & 4 ? { nx: 0, ny: -1, c: 0.5 } : { nx: 0, ny: 1, c: h - 0.5 });
      continue;
    }
    // The rough side can be a few pixels off at one end. The second pass starts from the first one's answer.
    const first = followEdge(v, w, h, a, b);
    const side = first && followEdge(v, w, h, onto(first.line, a), onto(first.line, b));
    if (!side || side.drop < Math.max(MIN_DROP, side.level * MIN_DROP_SHARE)) return null;
    weakest = Math.min(weakest, side.drop);
    lines.push(side.line);
  }
  // With three sides on the border the photo shows one edge of something, not a page.
  if (cutSides > 2) return null;
  const corners: Px[] = [];
  for (let i = 0; i < 4; i++) {
    const p = cross(lines[(i + 3) % 4], lines[i]);
    if (!p || !within(p, w, h, MAX_OUTSIDE)) return null;
    corners.push({ x: Math.min(w - 0.5, Math.max(-0.5, p.x)), y: Math.min(h - 0.5, Math.max(-0.5, p.y)) });
  }
  for (let i = 0; i < 4; i++) {
    const [a, b, c] = [corners[(i + 3) % 4], corners[i], corners[(i + 1) % 4]];
    const cos = ((a.x - b.x) * (c.x - b.x) + (a.y - b.y) * (c.y - b.y)) / (dist(a, b) * dist(c, b) || 1);
    if (Math.abs(cos) > Math.cos((MIN_CORNER_DEG * Math.PI) / 180)) return null;
  }
  const fit = agreement(page, area, corners, w, h);
  if (fit < MIN_FIT) return null;
  const quad = upright(corners.map((p) => ({ x: (p.x + 0.5) / w, y: (p.y + 0.5) / h })) as Quad);
  const size = quad.reduce((sum, p, i) => sum + p.x * quad[(i + 1) % 4].y - quad[(i + 1) % 4].x * p.y, 0) / 2;
  if (!isUsableQuad(quad) || size < MIN_AREA) return null;
  return { quad, score: fit + size * 0.1 + Math.min(1, weakest / 100) * 0.1 };
}

const dist = (a: Px, b: Px) => Math.hypot(b.x - a.x, b.y - a.y);
/** Which borders of the photo a point lies on: 1 left, 2 right, 4 top, 8 bottom. */
const border = (p: Px, w: number, h: number) => (p.x <= 1.5 ? 1 : 0) | (p.x >= w - 2.5 ? 2 : 0) | (p.y <= 1.5 ? 4 : 0) | (p.y >= h - 2.5 ? 8 : 0);
const within = (p: Px, w: number, h: number, slack: number) => p.x >= -0.5 - w * slack && p.x <= w - 0.5 + w * slack && p.y >= -0.5 - h * slack && p.y <= h - 0.5 + h * slack;

function through(a: Px, b: Px): Line {
  const len = dist(a, b) || 1;
  const [nx, ny] = [(b.y - a.y) / len, (a.x - b.x) / len];
  return { nx, ny, c: nx * a.x + ny * a.y };
}

/** The place on a line nearest to a point. */
function onto(l: Line, p: Px): Px {
  const off = l.nx * p.x + l.ny * p.y - l.c;
  return { x: p.x - l.nx * off, y: p.y - l.ny * off };
}

function cross(l: Line, m: Line): Px | null {
  const det = l.nx * m.ny - l.ny * m.nx;
  // Sides that run nearly the same way do not make a corner.
  if (Math.abs(det) < 0.2) return null;
  return { x: (l.c * m.ny - m.c * l.ny) / det, y: (l.nx * m.c - m.nx * l.c) / det };
}

/** The tight outline around an area, clockwise as seen on screen: a band stretched around it. */
function outline(page: Uint8Array, w: number, h: number): Px[] {
  // Only the first and last pixel of each row can touch the band.
  const pts: Px[] = [];
  for (let y = 0; y < h; y++) {
    let [first, last] = [-1, -1];
    for (let x = 0; x < w; x++) {
      if (!page[y * w + x]) continue;
      if (first < 0) first = x;
      last = x;
    }
    if (first < 0) continue;
    pts.push({ x: first, y });
    if (last > first) pts.push({ x: last, y });
  }
  if (pts.length < 3) return [];
  const turn = (a: Px, b: Px, c: Px) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const half = (list: Px[]) => {
    const out: Px[] = [];
    for (const p of list) {
      while (out.length >= 2 && turn(out[out.length - 2], out[out.length - 1], p) <= 0) out.pop();
      out.push(p);
    }
    out.pop();
    return out;
  };
  // Sorted by row, then column: one pass down the right side, one back up the left.
  return [...half(pts), ...half(pts.reverse())];
}

/** Removes the corner that adds the least area, again and again, down to `keep` corners or until one would cost more than `limit` pixels. */
function simplify(shape: Px[], keep: number, limit: number): Px[] {
  const out = [...shape];
  while (out.length > keep) {
    let [least, at] = [Infinity, -1];
    for (let i = 0; i < out.length; i++) {
      const [a, b, c] = [out[(i + out.length - 1) % out.length], out[i], out[(i + 1) % out.length]];
      const cost = Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) / 2;
      if (cost < least) [least, at] = [cost, i];
    }
    if (least > limit) break;
    out.splice(at, 1);
  }
  return out;
}

/**
 * Removes sides until four are left: each time the one whose two neighbours, drawn on until they meet, add the least
 * area. A corner cut off by the border of the photo or folded over is put back this way, where it would have been.
 */
function fourSides(shape: Px[], w: number, h: number): Px[] {
  const out = [...shape];
  while (out.length > 4) {
    const k = out.length;
    let [least, at] = [Infinity, -1];
    let corner: Px | null = null;
    for (let i = 0; i < k; i++) {
      const [a, b] = [out[i], out[(i + 1) % k]];
      const meet = cross(through(out[(i + k - 1) % k], a), through(b, out[(i + 2) % k]));
      const side = through(a, b);
      // The neighbours must meet beyond this side, and not far outside the photo.
      if (!meet || side.nx * meet.x + side.ny * meet.y < side.c - 0.5 || !within(meet, w, h, MAX_OUTSIDE * 2)) continue;
      const added = Math.abs((b.x - a.x) * (meet.y - a.y) - (b.y - a.y) * (meet.x - a.x)) / 2;
      if (added < least) [least, at, corner] = [added, i, meet];
    }
    if (!corner) return simplify(out, 4, Infinity);
    out[at] = corner;
    out.splice((at + 1) % k, 1);
  }
  return out;
}

/** Brightness between pixels. Beyond the photo the border pixel repeats. */
function sample(v: Uint8Array, w: number, h: number, x: number, y: number): number {
  x = Math.min(w - 1, Math.max(0, x));
  y = Math.min(h - 1, Math.max(0, y));
  const [x0, y0] = [Math.min(w - 2, x | 0), Math.min(h - 2, y | 0)];
  const [fx, fy] = [x - x0, y - y0];
  const i = y0 * w + x0;
  return (v[i] * (1 - fx) + v[i + 1] * fx) * (1 - fy) + (v[i + w] * (1 - fx) + v[i + w + 1] * fx) * fy;
}

const SEARCH = 3;
const APART = 3;
const middle = (list: number[]) => [...list].sort((a, b) => a - b)[list.length >> 1] ?? 0;

/**
 * The straight line through the light-to-dark steps found along a rough side from `a` to `b`.
 * `drop` is how much brightness falls across it, `level` the brightness of the page just inside.
 */
function followEdge(v: Uint8Array, w: number, h: number, a: Px, b: Px): { line: Line; drop: number; level: number } | null {
  const rough = through(a, b);
  const len = dist(a, b);
  if (len < 8) return null;
  const count = Math.max(8, Math.min(48, Math.round(len / 3)));
  const reach = SEARCH + APART;
  const f = new Float64Array(reach * 2 + 1);
  const xs: number[] = [];
  const ys: number[] = [];
  const drops: number[] = [];
  const levels: number[] = [];
  for (let n = 0; n < count; n++) {
    // The ends are left out: corners are often bent, torn or under a thumb.
    const t = 0.08 + (0.84 * (n + 0.5)) / count;
    const [x, y] = [a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t];
    for (let k = -reach; k <= reach; k++) f[k + reach] = sample(v, w, h, x + rough.nx * k, y + rough.ny * k);
    const step = (k: number) => f[k - 1 + reach] - f[k + 1 + reach];
    let at = -SEARCH;
    for (let k = -SEARCH + 1; k <= SEARCH; k++) if (step(k) > step(at)) at = k;
    if (step(at) <= 0) {
      drops.push(0);
      continue;
    }
    // The top of the curve through the three steps around the strongest one sits between pixels.
    const bend = step(at - 1) - 2 * step(at) + step(at + 1);
    const s = at + (bend < 0 ? Math.max(-1, Math.min(1, (0.5 * (step(at - 1) - step(at + 1))) / bend)) : 0);
    // A step at the very end of the search may be the foot of one further out: it counts as an edge, not as a place.
    if (Math.abs(at) < SEARCH) {
      xs.push(x + rough.nx * s);
      ys.push(y + rough.ny * s);
    }
    drops.push(f[at - APART + reach] - f[at + APART + reach]);
    levels.push(f[at - APART + reach]);
  }
  let line = rough;
  let [px, py] = [xs, ys];
  // Fit twice: the second time without the points that a shadow, a fold or a finger pulled away.
  for (let pass = 0; pass < 2 && px.length >= 6; pass++) {
    const [mx, my] = [px.reduce((s, x) => s + x, 0) / px.length, py.reduce((s, y) => s + y, 0) / py.length];
    let [sxx, sxy, syy] = [0, 0, 0];
    for (let i = 0; i < px.length; i++) {
      sxx += (px[i] - mx) ** 2;
      sxy += (px[i] - mx) * (py[i] - my);
      syy += (py[i] - my) ** 2;
    }
    const along = 0.5 * Math.atan2(2 * sxy, sxx - syy);
    let [nx, ny] = [-Math.sin(along), Math.cos(along)];
    if (nx * rough.nx + ny * rough.ny < 0) [nx, ny] = [-nx, -ny];
    line = { nx, ny, c: nx * mx + ny * my };
    const off = px.map((x, i) => Math.abs(line.nx * x + line.ny * py[i] - line.c));
    const far = Math.max(1, middle(off) * 3);
    [px, py] = [px.filter((_, i) => off[i] <= far), py.filter((_, i) => off[i] <= far)];
  }
  return { line, drop: middle(drops), level: middle(levels) };
}

/** Shared area of the filled shape and the four-cornered outline, divided by the area either covers. */
function agreement(page: Uint8Array, area: number, corners: Px[], w: number, h: number): number {
  const sides = corners.map((p, i) => through(p, corners[(i + 1) % 4]));
  const y0 = Math.max(0, Math.floor(Math.min(...corners.map((p) => p.y))));
  const y1 = Math.min(h - 1, Math.ceil(Math.max(...corners.map((p) => p.y))));
  const x0 = Math.max(0, Math.floor(Math.min(...corners.map((p) => p.x))));
  const x1 = Math.min(w - 1, Math.ceil(Math.max(...corners.map((p) => p.x))));
  let [inside, both] = [0, 0];
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (sides.some((l) => l.nx * x + l.ny * y > l.c)) continue;
      inside++;
      if (page[y * w + x]) both++;
    }
  }
  return both / Math.max(1, area + inside - both);
}

/** Starts the corners at the one nearest the top left of the photo, so the page comes out the way it was held. */
function upright(q: Quad): Quad {
  let [best, shift] = [Infinity, 0];
  for (let s = 0; s < 4; s++) {
    const d = FULL_QUAD.reduce((sum, p, i) => sum + (q[(i + s) % 4].x - p.x) ** 2 + (q[(i + s) % 4].y - p.y) ** 2, 0);
    if (d < best) [best, shift] = [d, s];
  }
  return [0, 1, 2, 3].map((i) => q[(i + shift) % 4]) as Quad;
}
