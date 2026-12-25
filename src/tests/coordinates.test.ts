import { describe, expect, it } from 'vitest';
import type { Rotation } from '../types/pdf';
import {
  apply, clampRect, displaySize, displayToPdf, intersects, invert, localToDisplay, localToPdf, mapRect, multiply, normalizeRotation, pdfToDisplay,
} from '../core/coordinates';

const ROTATIONS: Rotation[] = [0, 90, 180, 270];
const view: [number, number, number, number] = [10, 20, 610, 820]; // crop box that does not start at zero

describe('coordinates', () => {
  it.each(ROTATIONS)('goes from PDF to display and back at %i degrees', (rot) => {
    const there = pdfToDisplay(view, rot);
    const p = apply(there, 123, 456);
    const back = apply(displayToPdf(view, rot), p.x, p.y);
    expect(back.x).toBeCloseTo(123);
    expect(back.y).toBeCloseTo(456);
  });

  it.each(ROTATIONS)('keeps every page corner inside the displayed page at %i degrees', (rot) => {
    const size = displaySize({ widthPt: 600, heightPt: 800 }, rot);
    expect(mapRect(pdfToDisplay(view, rot), { x: 10, y: 20, width: 600, height: 800 })).toEqual({ x: 0, y: 0, width: size.w, height: size.h });
  });

  it('puts the PDF top-left corner where /Rotate says', () => {
    // /Rotate 90 turns the page clockwise: the old top-left ends up top-right.
    expect(apply(pdfToDisplay(view, 90), 10, 820)).toEqual({ x: 800, y: 0 });
    expect(apply(pdfToDisplay(view, 180), 10, 820)).toEqual({ x: 600, y: 800 });
    expect(apply(pdfToDisplay(view, 270), 10, 820)).toEqual({ x: 0, y: 600 });
  });

  it.each(ROTATIONS)('draws upright local content at %i degrees', (rot) => {
    const rect = { x: 100, y: 200, width: 80, height: 40 };
    const m = localToDisplay(rect, rot, view, rot);
    // Upright means: no shear, x to the right, y down.
    expect(m.slice(0, 4).map((v) => Math.round(v) + 0)).toEqual([1, 0, 0, 1]);
    const box = mapRect(pdfToDisplay(view, rot), rect);
    expect(apply(m, 0, 0)).toEqual({ x: box.x, y: box.y });
    const origin = apply(localToPdf(rect, rot), 0, 0);
    expect(origin.x === 100 || origin.x === 180).toBe(true);
  });

  it('inverts matrices and refuses flat ones', () => {
    const m = [2, 1, -1, 3, 5, 7] as const;
    multiply([...m], invert([...m])).forEach((v, i) => expect(v).toBeCloseTo([1, 0, 0, 1, 0, 0][i]));
    expect(() => invert([1, 1, 1, 1, 0, 0])).toThrow();
  });

  it('normalizes rotations, clamps and intersects rectangles', () => {
    expect([-90, 450, 720, 89].map(normalizeRotation)).toEqual([270, 90, 0, 90]);
    expect(clampRect({ x: 600, y: -50, width: 100, height: 60 }, view)).toEqual({ x: 510, y: 20, width: 100, height: 60 });
    expect(intersects({ x: 0, y: 0, width: 10, height: 10 }, { x: 10, y: 0, width: 5, height: 5 })).toBe(false);
  });
});
