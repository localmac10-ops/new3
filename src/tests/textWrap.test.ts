import { describe, expect, it } from 'vitest';
import { fitText, MIN_FONT_PT, overflows, wrapText } from '../core/textLayout';
import { needsUnicodeFont, splitRuns, standardFontName, unsupportedChars } from '../core/fontEngine';
import { inkPath, thinPoints } from '../core/annotationEngine';
import { strokeOutline, vectorSignature } from '../core/signatureEngine';
import { numberLabel, numberAnchor, watermarkCentres } from '../core/stampLayout';
import { NO_STAMPS } from '../core/docContent';
import { newText, relayout, sampleColors } from '../core/textEditEngine';
import type { StampConfig } from '../types/pdf';
import { pageRef } from './helpers';

const mono = (t: string, size: number) => t.length * size * 0.5;

describe('text layout', () => {
  it('wraps at words, keeps line breaks and splits words that are too long', () => {
    expect(wrapText('one two three', 40, 10, mono)).toEqual(['one two', 'three']);
    expect(wrapText('a\n\nb', 40, 10, mono)).toEqual(['a', '', 'b']);
    expect(wrapText('abcdefghijkl', 25, 10, mono)).toEqual(['abcde', 'fghij', 'kl']);
  });

  it('never separates a Devanagari vowel sign from its letter', () => {
    const lines = wrapText('किताबकिताब', 15, 10, mono);
    expect(lines.join('')).toBe('किताबकिताब');
    for (const l of lines) expect(l).not.toMatch(/^\p{M}/u);
  });

  it('shrinks to fit the box and reports when it cannot', () => {
    const fit = fitText('a longer replacement text', { w: 60, h: 18 }, 12, mono);
    expect(fit.overflow).toBe(false);
    expect(fit.size).toBeLessThan(12);
    expect(fit.height).toBeLessThanOrEqual(18.5);
    expect(fitText('x '.repeat(500), { w: 20, h: 10 }, 12, mono)).toMatchObject({ overflow: true, size: 7 });
    expect(MIN_FONT_PT).toBe(7);
    // Text that was tiny to begin with is not blown up to the floor.
    expect(fitText('x '.repeat(500), { w: 20, h: 10 }, 5, mono)).toMatchObject({ overflow: true, size: 5 });
  });
});

describe('fonts', () => {
  it('uses the right font per script', () => {
    expect(splitRuns('Hello नमस्ते ok')).toEqual([
      { text: 'Hello ', font: 'std' }, { text: 'नमस्ते ', font: 'deva' }, { text: 'ok', font: 'std' },
    ]);
    // Noto Sans takes over the Latin letters too, but not the Devanagari ones.
    expect(splitRuns('Hello नमस्ते', 'NotoSans')).toEqual([{ text: 'Hello ', font: 'noto' }, { text: 'नमस्ते', font: 'deva' }]);
    expect(needsUnicodeFont('Café – 5 €')).toBe(false);
    expect(needsUnicodeFont('₹500')).toBe(true);
  });
  it('names the standard font', () => {
    expect(standardFontName({ fontFamily: 'TimesRoman', bold: true, italic: true })).toBe('Times-BoldItalic');
  });
  it('lists characters no bundled font has', async () => {
    expect(await unsupportedChars('Hello ₹ नमस्ते')).toEqual([]);
    expect(await unsupportedChars('ok 漢')).toEqual(['漢']);
  });
});

describe('ink', () => {
  it('draws smooth paths and drops redundant points', () => {
    expect(inkPath([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 10 }], 6, 'svg')).toMatch(/^M.*C/);
    const pts = Array.from({ length: 100 }, (_, i) => ({ x: i * 0.1, y: 0 }));
    expect(thinPoints(pts, 1).length).toBeLessThan(15);
  });
  it('turns pointer strokes into a cropped filled signature', () => {
    const stroke = Array.from({ length: 40 }, (_, i) => ({ x: 50 + i * 4, y: 60 + Math.sin(i / 4) * 20, t: i * 12 }));
    expect(strokeOutline(stroke)).toMatch(/Z\s*$/i);
    const sig = vectorSignature([stroke], '#111827', 'Mine');
    expect(sig).toMatchObject({ kind: 'vector', name: 'Mine', strokeColorHex: '#111827' });
    expect(sig?.aspectRatio).toBeGreaterThan(2.5);
    expect(sig?.aspectRatio).toBeLessThan(4.5);
    // The path fills a box 1000 wide, whatever the pad measured.
    const numbers = (sig?.svgPathData ?? '').match(/-?[\d.]+/g)?.map(Number) as number[];
    expect(numbers.every(Number.isFinite)).toBe(true);
    expect(Math.max(...numbers)).toBeGreaterThan(950);
    expect(Math.max(...numbers)).toBeLessThanOrEqual(1000);
  });
});

describe('stamps', () => {
  const n: StampConfig = { ...NO_STAMPS, pageNumberPosition: 'bottom-center', pageNumberFormat: '{n} / {total}' };
  it('numbers pages, with an offset and an optional cover page', () => {
    expect(numberLabel(NO_STAMPS, 0, 5)).toBeNull();
    expect(numberLabel(n, 0, 5)).toBe('1 / 5');
    expect(numberLabel({ ...n, pageNumberFormat: 'Page {n} of {total}' }, 4, 5)).toBe('Page 5 of 5');
    expect(numberLabel({ ...n, pageNumberSkipFirst: true }, 0, 5)).toBeNull();
    expect(numberLabel({ ...n, pageNumberSkipFirst: true, pageNumberStart: 10 }, 1, 5)).toBe('10 / 13');
  });
  it('places numbers in the named corner and tiles watermarks over the page', () => {
    expect(numberAnchor('bottom-center', 600, 800, 10)).toMatchObject({ x: 300, align: 0.5 });
    for (const pos of ['bottom-right', 'top-right'] as const) {
      const a = numberAnchor(pos, 600, 800, 10);
      expect(a.x > 500 && a.x < 600).toBe(true);
      expect(pos === 'top-right' ? a.y < 60 && a.y > 0 : a.y > 740 && a.y < 800).toBe(true);
    }
    const s = { ...NO_STAMPS, watermarkText: 'CONFIDENTIAL' };
    expect(watermarkCentres(s, 600, 800)).toEqual([{ x: 300, y: 400 }]);
    expect(watermarkCentres({ ...s, watermarkTiled: true }, 600, 800).length).toBeGreaterThan(4);
  });
});

describe('text blocks', () => {
  it('grows with its text, or keeps its size and shrinks the font', async () => {
    const page = pageRef();
    const block = await newText(page, { x: 50, y: 700 });
    expect(block).toMatchObject({ isNewBlock: true, originalText: '' });
    const long = { ...block, newText: 'several words that need more than one line '.repeat(4).trim() };
    const grown = await relayout(long, page);
    expect(grown.lines.length).toBeGreaterThan(1);
    expect(grown.fittedSizePt).toBe(14);
    expect(grown.rect.height).toBeCloseTo(grown.lines.length * 14 * 1.2, 1);
    const airy = await relayout({ ...long, lineHeightMultiplier: 2 }, page);
    expect(airy.rect.height).toBeCloseTo(airy.lines.length * 28, 1);
    // Top edge stays: the box grows downward.
    expect(airy.rect.y + airy.rect.height).toBeCloseTo(block.rect.y + block.rect.height, 1);
    const fixed = await relayout({ ...long, newText: 'several words that need more than one line '.repeat(2).trim(), autoExpandHeight: false }, page);
    expect(fixed.rect).toEqual(block.rect);
    expect(fixed.fittedSizePt).toBeLessThan(14);
    expect(overflows(fixed)).toBe(false);
    expect(overflows(await relayout({ ...fixed, newText: 'word '.repeat(900) }, page))).toBe(true);
  });
});

describe('replacing a line', () => {
  it('reads paper and ink colour from the page', () => {
    const [w, h] = [60, 20];
    const data = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) data.set(i % w > 10 && i % w < 50 && i % 3 === 0 && i > w * 6 && i < w * 14 ? [200, 0, 0, 255] : [240, 240, 220, 255], i * 4);
    const c = sampleColors({ data, width: w, height: h } as ImageData, { x: 4, y: 4, width: 52, height: 12 });
    expect(c.bg.toLowerCase()).toBe('#f0f0dc');
    expect(parseInt(c.ink.slice(1, 3), 16)).toBeGreaterThan(150);
    expect(parseInt(c.ink.slice(3, 5), 16)).toBeLessThan(90);
  });

  it('ignores rules and letters that touch the frame, unless the background itself is dark', () => {
    const [w, h] = [60, 20];
    const image = (at: (x: number, y: number) => number[]) => {
      const data = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < w * h; i++) data.set([...at(i % w, Math.floor(i / w)), 255], i * 4);
      return { data, width: w, height: h } as ImageData;
    };
    const box = { x: 4, y: 4, width: 52, height: 12 };
    // Black table rules above and below cover most of the frame.
    const ruled = image((_, y) => (y < 4 || y === 16 ? [10, 10, 10] : [250, 240, 230]));
    expect(sampleColors(ruled, box).bg).toBe('#faf0e6');
    const night = image((x, y) => (x === 20 && y > 5 && y < 14 ? [255, 255, 255] : [12, 16, 24]));
    expect(sampleColors(night, box)).toEqual({ bg: '#0c1018', ink: '#ffffff' });
  });
});
