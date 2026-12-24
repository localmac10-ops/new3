import { StandardFontEmbedder, StandardFonts, type PDFDocument, type PDFFont } from 'pdf-lib';
import type { FontFamily, InlineTextEdit } from '../types/pdf';
import { getModel } from './storage';
import type { Measure } from './textLayout';

export type FontStyle = Pick<InlineTextEdit, 'fontFamily' | 'bold' | 'italic'>;
type RunFont = 'std' | 'noto' | 'deva';
export interface TextRun {
  text: string;
  font: RunFont;
}

const NOTO = { noto: '/fonts/NotoSans-Regular.ttf', deva: '/fonts/NotoSansDevanagari-Regular.ttf' } as const;
const NOTO_FAMILY = { noto: 'Redline Noto', deva: 'Redline Devanagari' } as const;

type FontLoader = (path: string) => Promise<Uint8Array>;
let loadFont: FontLoader = getModel;
/** Tests read fonts from disk. */
export function setFontLoader(fn: FontLoader): void {
  loadFont = fn;
}

/** Loaded with the first text that needs an embedded font. */
async function loadFontkit() {
  // fontkit's Devanagari shaper calls this global but the package does not ship it.
  // @ts-expect-error The package has no types, and only its side effect matters.
  await import('regenerator-runtime/runtime');
  return (await import('@pdf-lib/fontkit')).default;
}

const WIN_ANSI_EXTRA = new Set([...'€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ'].map((c) => c.codePointAt(0)));

function fontFor(cp: number): RunFont {
  if ((cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0xff) || WIN_ANSI_EXTRA.has(cp)) return 'std';
  if ((cp >= 0x900 && cp <= 0x97f) || (cp >= 0xa8e0 && cp <= 0xa8ff) || cp === 0x200c || cp === 0x200d) return 'deva';
  return 'noto';
}

/** Splits text so each piece uses one font. Spaces stay with the piece before them. Noto Sans also draws what the standard fonts could. */
export function splitRuns(text: string, family: FontFamily = 'Helvetica'): TextRun[] {
  const runs: TextRun[] = [];
  for (const ch of text) {
    const last = runs[runs.length - 1];
    const own = fontFor(ch.codePointAt(0) as number);
    const font = ch === ' ' && last ? last.font : own === 'std' && family === 'NotoSans' ? 'noto' : own;
    if (last?.font === font) last.text += ch;
    else runs.push({ text: ch, font });
  }
  return runs;
}

export const needsUnicodeFont = (text: string) => splitRuns(text).some((r) => r.font !== 'std');

export function standardFontName({ fontFamily: font, bold, italic }: FontStyle): StandardFonts {
  const i = (bold ? 1 : 0) + (italic ? 2 : 0);
  const S = StandardFonts;
  if (font === 'TimesRoman') return [S.TimesRoman, S.TimesRomanBold, S.TimesRomanItalic, S.TimesRomanBoldItalic][i];
  if (font === 'Courier') return [S.Courier, S.CourierBold, S.CourierOblique, S.CourierBoldOblique][i];
  return [S.Helvetica, S.HelveticaBold, S.HelveticaOblique, S.HelveticaBoldOblique][i];
}

/* ---------- Screen measuring ---------- */

const faces = new Map<string, Promise<void>>();

/** Makes the bundled Noto fonts available to the preview, only when the text needs them. */
export async function ensureScreenFonts(text: string, family?: FontFamily): Promise<void> {
  const kinds = new Set(splitRuns(text, family).map((r) => r.font));
  for (const kind of ['noto', 'deva'] as const) {
    if (!kinds.has(kind)) continue;
    let p = faces.get(kind);
    if (!p) {
      p = loadFont(NOTO[kind]).then(async (bytes) => {
        const face = new FontFace(NOTO_FAMILY[kind], bytes as Uint8Array<ArrayBuffer>);
        document.fonts.add(await face.load());
      });
      p.catch(() => faces.delete(kind));
      faces.set(kind, p);
    }
    await p;
  }
}

let ctx: CanvasRenderingContext2D | null = null;
function measureNoto(text: string, kind: 'noto' | 'deva', size: number): number {
  ctx ??= document.createElement('canvas').getContext('2d');
  if (!ctx) return text.length * size * 0.55;
  ctx.font = `100px "${NOTO_FAMILY[kind]}"`;
  return (ctx.measureText(text).width * size) / 100;
}

const embedders = new Map<string, StandardFontEmbedder>();

/** Measures with the metrics the exported PDF will use. */
export function screenMeasure(style: FontStyle): Measure {
  const name = standardFontName(style);
  let std = embedders.get(name);
  if (!std) {
    std = StandardFontEmbedder.for(name as unknown as Parameters<typeof StandardFontEmbedder.for>[0]);
    embedders.set(name, std);
  }
  const font = std;
  return (text, size) =>
    splitRuns(text, style.fontFamily).reduce(
      (w, r) => w + (r.font === 'std' ? font.widthOfTextAtSize(r.text, size) : measureNoto(r.text, r.font, size)),
      0,
    );
}

/* ---------- PDF embedding ---------- */

/** Embeds each font at most once per document. */
export class FontBook {
  private readonly fonts = new Map<string, Promise<PDFFont>>();

  constructor(private readonly doc: PDFDocument) {}

  get(run: RunFont, style: FontStyle): Promise<PDFFont> {
    const key = run === 'std' ? standardFontName(style) : run;
    let p = this.fonts.get(key);
    if (!p) {
      p = run === 'std' ? this.doc.embedFont(key as StandardFonts) : this.embedNoto(run);
      this.fonts.set(key, p);
    }
    return p;
  }

  /** One font for a whole string, as form fields need. Devanagari wins when scripts are mixed. */
  forValue(text: string, style: FontStyle): Promise<PDFFont> {
    const kinds = new Set(splitRuns(text, style.fontFamily).map((r) => r.font));
    return this.get(kinds.has('deva') ? 'deva' : kinds.has('noto') ? 'noto' : 'std', style);
  }

  private async embedNoto(run: 'noto' | 'deva'): Promise<PDFFont> {
    this.doc.registerFontkit(await loadFontkit());
    return this.doc.embedFont(await loadFont(NOTO[run]), { subset: true });
  }
}

/** Characters none of the bundled fonts can draw. */
export async function unsupportedChars(text: string, family?: FontFamily): Promise<string[]> {
  const missing = new Set<string>();
  const runs = splitRuns(text, family).filter((r) => r.font !== 'std');
  if (!runs.length) return [];
  const fontkit = await loadFontkit();
  for (const kind of new Set(runs.map((r) => r.font as 'noto' | 'deva'))) {
    const font = fontkit.create(await loadFont(NOTO[kind])) as unknown as { hasGlyphForCodePoint(cp: number): boolean };
    for (const r of runs) {
      if (r.font !== kind) continue;
      for (const ch of r.text) if (!font.hasGlyphForCodePoint(ch.codePointAt(0) as number)) missing.add(ch);
    }
  }
  return [...missing];
}
