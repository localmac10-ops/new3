/* Photos of a sheet of paper on a desk, drawn in code, for the page finder's tests. */
import { squareToQuad, type Point, type Quad } from '../core/docDetect';

type Rgb = [number, number, number];

export interface Scene {
  w: number;
  h: number;
  /** Where the sheet lies. Corners may be outside the photo. */
  sheet: Quad | null;
  paper?: Rgb;
  /** Colour of the desk at a pixel. */
  desk?: (x: number, y: number) => Rgb;
  /** Brightness of the light at a place in the photo (0..1 both ways); 1 leaves colours alone. */
  light?: (x: number, y: number) => number;
  /** Anything lying on top: gets a place in the photo (0..1 both ways) and the colour under it, returns the colour seen. */
  over?: (x: number, y: number, under: Rgb) => Rgb;
  /** Rows of print on the sheet. */
  text?: boolean;
  /** Sensor noise, in gray levels either way. */
  noise?: number;
}

/** Always the same "random" numbers, so a failing test fails every time. */
export function dice(seed = 7): () => number {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
}

/**
 * A sheet `sw` by `sh` (shares of the photo's width and height) centred at (cx, cy), turned by `turn` degrees
 * and leaning back by `lean` (0 flat, 0.4 strongly foreshortened at the top) or sideways by `leanX`.
 */
export function sheetAt(w: number, h: number, o: { cx?: number; cy?: number; sw?: number; sh?: number; turn?: number; lean?: number; leanX?: number }): Quad {
  const { cx = 0.5, cy = 0.5, sw = 0.6, sh = 0.7, turn = 0, lean = 0, leanX = 0 } = o;
  const rad = (turn * Math.PI) / 180;
  return ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const).map(([ax, ay]) => {
    const depth = 1 - (lean * ay) / 2 - (leanX * ax) / 2;
    const [x, y] = [(ax * sw * w) / 2 / depth, (ay * sh * h) / 2 / depth];
    return { x: cx + (x * Math.cos(rad) - y * Math.sin(rad)) / w, y: cy + (x * Math.sin(rad) + y * Math.cos(rad)) / h };
  }) as Quad;
}

/** Where a place in the photo lies on the sheet (0..1 across and down it), or null beside the sheet. */
export function ontoSheet(sheet: Quad): (p: Point) => Point | null {
  // The projection from the sheet into the photo, turned around.
  const [a, b, c, d, e, f, g, k] = squareToQuad(sheet);
  const back = [e - f * k, c * k - b, b * f - c * e, f * g - d, a - c * g, c * d - a * f, d * k - e * g, b * g - a * k, a * e - b * d];
  return (p) => {
    const inside = sheet.every((q, i) => {
      const r = sheet[(i + 1) % 4];
      return (r.x - q.x) * (p.y - q.y) - (r.y - q.y) * (p.x - q.x) >= 0;
    });
    if (!inside) return null;
    const z = back[6] * p.x + back[7] * p.y + back[8];
    return { x: (back[0] * p.x + back[1] * p.y + back[2]) / z, y: (back[3] * p.x + back[4] * p.y + back[5]) / z };
  };
}

export function drawScene({ w, h, sheet, paper = [236, 234, 228], desk = () => [52, 46, 44], light = () => 1, over, text = false, noise = 0 }: Scene): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4);
  const rnd = dice();
  const place = sheet && ontoSheet(sheet);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const sum = [0, 0, 0];
      // Nine samples per pixel give the soft edges of a real photo.
      for (let n = 0; n < 9; n++) {
        const p = { x: (x + ((n % 3) + 0.5) / 3) / w, y: (y + (Math.floor(n / 3) + 0.5) / 3) / h };
        let rgb = desk(x, y);
        const on = place?.(p);
        if (on) {
          const row = Math.floor(on.y * 26);
          const ink = text && on.x > 0.1 && on.x < 0.9 && on.y > 0.08 && on.y < 0.92 && on.y * 26 - row < 0.38 && (on.x * 9 + row * 0.37) % 1 < 0.82;
          rgb = ink ? [40, 40, 48] : paper;
        }
        if (over) rgb = over(p.x, p.y, rgb);
        const lit = light(p.x, p.y);
        for (let c = 0; c < 3; c++) sum[c] += rgb[c] * lit;
      }
      const grain = noise ? (rnd() - 0.5) * 2 * noise : 0;
      const i = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) out[i + c] = sum[c] / 9 + grain + (noise ? (rnd() - 0.5) * noise : 0);
      out[i + 3] = 255;
    }
  }
  return out;
}

/** The largest distance between a found corner and the true one, as a share of the photo's longer side. */
export function cornerError(found: Quad, truth: Quad, w: number, h: number): number {
  return Math.max(...truth.map((p, i) => Math.hypot((found[i].x - p.x) * w, (found[i].y - p.y) * h))) / Math.max(w, h);
}

/** Wood: long streaks of lighter and darker brown. */
export const wood = (x: number, y: number): [number, number, number] => {
  const streak = Math.sin(y * 0.9 + Math.sin(x * 0.05) * 3) * 22 + Math.sin(y * 0.23 + x * 0.01) * 14;
  return [150 + streak, 104 + streak * 0.8, 62 + streak * 0.5];
};
/** A checked tablecloth. */
export const cloth = (x: number, y: number): [number, number, number] => ((Math.floor(x / 14) + Math.floor(y / 14)) % 2 ? [96, 36, 40] : [150, 60, 64]);
