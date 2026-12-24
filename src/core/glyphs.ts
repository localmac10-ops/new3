import { apply, multiply, type Matrix, type Point } from './coordinates';

/** One drawn character: where its baseline starts and ends in PDF space, and its height. */
export interface Glyph {
  text: string;
  from: Point;
  to: Point;
  size: number;
}

/** The operator codes the walker needs, passed in so this file does not load pdf.js itself. */
export type OpCodes = Record<
  'save' | 'restore' | 'transform' | 'beginText' | 'setCharSpacing' | 'setWordSpacing' | 'setHScale' | 'setLeading'
  | 'setFont' | 'setGState' | 'setTextRise' | 'moveText' | 'setLeadingMoveText' | 'setTextMatrix' | 'nextLine' | 'showText'
  | 'paintFormXObjectBegin' | 'paintFormXObjectEnd', number
>;

interface RawGlyph {
  unicode: string;
  width: number;
  isSpace: boolean;
  vmetric?: unknown;
}

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/**
 * Follows the text state through a page's drawing commands and returns the exact place of every character.
 * `getTextContent` only gives the width of whole runs, which is not enough to cover one word safely.
 */
export function walkGlyphs(
  ops: { fnArray: number[]; argsArray: unknown[] }, OPS: OpCodes, unitOf: (font: string) => number,
): Glyph[] {
  const out: Glyph[] = [];
  let s = { ctm: IDENTITY, size: 0, unit: 0.001, char: 0, word: 0, scale: 1, leading: 0, rise: 0 };
  const stack: typeof s[] = [];
  let tm = IDENTITY;
  let [x, y, lineX, lineY] = [0, 0, 0, 0];
  const move = (dx: number, dy: number) => {
    x = lineX += dx;
    y = lineY += dy;
  };
  const setFont = ([name, size]: [string, number]) => {
    s.size = size;
    s.unit = unitOf(name);
  };
  const push = () => stack.push({ ...s });
  const pop = () => {
    s = stack.pop() ?? s;
  };

  for (let i = 0; i < ops.fnArray.length; i++) {
    const args = (ops.argsArray[i] ?? []) as never[];
    switch (ops.fnArray[i]) {
      case OPS.save: push(); break;
      case OPS.restore: case OPS.paintFormXObjectEnd: pop(); break;
      case OPS.paintFormXObjectBegin:
        push();
        if (args[0]) s.ctm = multiply(s.ctm, [...(args[0] as Iterable<number>)] as unknown as Matrix);
        break;
      case OPS.transform: s.ctm = multiply(s.ctm, args as unknown as Matrix); break;
      case OPS.beginText: case OPS.setTextMatrix:
        tm = ops.fnArray[i] === OPS.beginText ? IDENTITY : ([...(args[0] as Iterable<number>)] as unknown as Matrix);
        x = y = lineX = lineY = 0;
        break;
      case OPS.setCharSpacing: s.char = args[0]; break;
      case OPS.setWordSpacing: s.word = args[0]; break;
      case OPS.setHScale: s.scale = args[0] / 100; break;
      case OPS.setLeading: s.leading = -args[0]; break;
      case OPS.setTextRise: s.rise = args[0]; break;
      case OPS.setFont: setFont(args as unknown as [string, number]); break;
      case OPS.setGState:
        for (const [key, value] of args[0] as [string, unknown][]) if (key === 'Font') setFont(value as [string, number]);
        break;
      case OPS.moveText: move(args[0], args[1]); break;
      case OPS.setLeadingMoveText:
        s.leading = args[1];
        move(args[0], args[1]);
        break;
      case OPS.nextLine: move(0, s.leading); break;
      case OPS.showText: {
        const m = multiply(s.ctm, tm);
        const size = Math.abs(s.size) * Math.hypot(m[2], m[3]);
        for (const g of args[0] as (RawGlyph | number)[]) {
          if (typeof g === 'number') {
            x -= (g / 1000) * s.size * s.scale;
            continue;
          }
          const width = g.width * s.unit * s.size * s.scale;
          // Text set top to bottom is left out; callers then cover the whole line.
          if (!g.vmetric && !g.isSpace) out.push({ text: g.unicode, from: apply(m, x, y + s.rise), to: apply(m, x + width, y + s.rise), size });
          x += width + (s.char + (g.isSpace ? s.word : 0)) * s.scale;
        }
        break;
      }
    }
  }
  return out;
}
