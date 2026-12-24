import { describe, expect, it } from 'vitest';
import { fitText, wrapText } from '../../src/engines/textLayout';
import { needsUnicodeFont, splitRuns, standardFontName, unsupportedChars } from '../../src/engines/fontEngine';
import { inkPath, thinPoints } from '../../src/engines/annotationEngine';
import { strokeOutline, vectorSignature } from '../../src/engines/signatureEngine';
import { numberLabel, numberAnchor, DEFAULT_NUMBERING, DEFAULT_WATERMARK, watermarkCentres } from '../../src/engines/stampLayout';
import { sampleColors } from '../../src/engines/textEditEngine';
import './helpers';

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
    const fit = fitText('a longer replacement text', { w: 60, h: 14 }, 12, mono);
    expect(fit.overflow).toBe(false);
    expect(fit.size).toBeLessThan(12);
    expect(fit.height).toBeLessThanOrEqual(14.5);
    expect(fitText('x '.repeat(500), { w: 20, h: 10 }, 12, mono)).toMatchObject({ overflow: true, size: 4 });
  });
});

describe('fonts', () => {
  it('uses the right font per script', () => {
    expect(splitRuns('Hello नमस्ते ok')).toEqual([
      { text: 'Hello ', font: 'std' }, { text: 'नमस्ते ', font: 'deva' }, { text: 'ok', font: 'std' },
    ]);
    expect(needsUnicodeFont('Café – 5 €')).toBe(false);
    expect(needsUnicodeFont('₹500')).toBe(true);
  });
  it('names the standard font', () => {
    expect(standardFontName({ font: 'serif', bold: true, italic: true })).toBe('Times-BoldItalic');
  });
  it('lists characters no bundled font has', async () => {
    expect(await unsupportedChars('Hello ₹ नमस्ते')).toEqual([]);
    expect(await unsupportedChars('ok 漢')).toEqual(['漢']);
  });
});

describe('ink', () => {
  it('draws smooth paths and drops redundant points', () => {
    expect(inkPath([0, 0, 10, 0, 20, 10], 6, 'svg')).toMatch(/^M.*C/);
    const pts = Array.from({ length: 100 }, (_, i) => ({ x: i * 0.1, y: 0 }));
    expect(thinPoints(pts, 1).length).toBeLessThan(15);
  });
  it('turns pointer strokes into a cropped filled signature', () => {
    const stroke = Array.from({ length: 40 }, (_, i) => ({ x: 50 + i * 4, y: 60 + Math.sin(i / 4) * 20, t: i * 12 }));
    expect(strokeOutline(stroke)).toMatch(/Z\s*$/i);
    const sig = vectorSignature([stroke], '#111827');
    expect(sig).toMatchObject({ kind: 'vector', color: '#111827' });
    expect(sig?.w).toBeGreaterThan(150);
    expect(sig?.w).toBeLessThan(180);
    expect(sig?.data).not.toMatch(/NaN/);
  });
});

describe('stamps', () => {
  it('numbers pages, with an offset and an optional cover page', () => {
    const n = { ...DEFAULT_NUMBERING, format: '{n} / {total}' };
    expect(numberLabel(n, 0, 5)).toBe('1 / 5');
    expect(numberLabel({ ...n, skipFirst: true }, 0, 5)).toBeNull();
    expect(numberLabel({ ...n, skipFirst: true, start: 10 }, 1, 5)).toMatch(/^10 \//);
  });
  it('places numbers inside the page and tiles watermarks over all of it', () => {
    for (const pos of ['tl', 'tc', 'tr', 'bl', 'bc', 'br'] as const) {
      const a = numberAnchor(pos, 600, 800, 10);
      expect(a.x > 0 && a.x < 600 && a.y > 0 && a.y < 800).toBe(true);
    }
    expect(watermarkCentres(DEFAULT_WATERMARK, 600, 800)).toEqual([{ x: 300, y: 400 }]);
    expect(watermarkCentres({ ...DEFAULT_WATERMARK, tiled: true }, 600, 800).length).toBeGreaterThan(4);
  });
});

describe('replacing a line', () => {
  it('reads paper and ink colour from the page', () => {
    const [w, h] = [60, 20];
    const data = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) data.set(i % w > 10 && i % w < 50 && i % 3 === 0 && i > w * 6 && i < w * 14 ? [200, 0, 0, 255] : [240, 240, 220, 255], i * 4);
    const c = sampleColors({ data, width: w, height: h } as ImageData, { x: 4, y: 4, w: 52, h: 12 });
    expect(c.bg.toLowerCase()).toBe('#f0f0dc');
    expect(parseInt(c.ink.slice(1, 3), 16)).toBeGreaterThan(150);
    expect(parseInt(c.ink.slice(3, 5), 16)).toBeLessThan(90);
  });
});
