import { concatTransformationMatrix, degrees, popGraphicsState, pushGraphicsState, type PDFPage } from 'pdf-lib';
import type { PageRef, Stamps } from '../types/pdf';
import { displaySize, displayToPdf, multiply, pageRotation } from '../core/coordinates';
import { hexColor } from '../core/pdfExporter';
import { splitRuns, type FontBook } from './fontEngine';
import { numberAnchor, numberLabel, watermarkCentres } from './stampLayout';

const SANS = { font: 'sans', bold: false, italic: false } as const;
const SANS_BOLD = { font: 'sans', bold: true, italic: false } as const;

export async function drawStamps(page: PDFPage, ref: PageRef, stamps: Stamps, index: number, count: number, fonts: FontBook): Promise<void> {
  const { watermark, numbering } = stamps;
  const label = numbering ? numberLabel(numbering, index, count) : null;
  if (!watermark?.text && !label) return;
  const rotation = pageRotation(ref);
  const { w, h } = displaySize(ref.view, rotation);
  // From here on: upright page, origin bottom-left, y up.
  const toPdf = multiply(displayToPdf(ref.view, rotation), [1, 0, 0, -1, 0, h]);
  const runsOf = async (text: string, style: typeof SANS | typeof SANS_BOLD) =>
    Promise.all(splitRuns(text).map(async (r) => ({ text: r.text, font: await fonts.get(r.font, style) })));

  const wmRuns = watermark?.text ? await runsOf(watermark.text, SANS_BOLD) : [];
  const labelRuns = label ? await runsOf(label, SANS) : [];
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...toPdf));
  if (watermark && wmRuns.length) {
    const width = wmRuns.reduce((s, r) => s + r.font.widthOfTextAtSize(r.text, watermark.size), 0);
    const rad = (watermark.angle * Math.PI) / 180;
    const [cos, sin] = [Math.cos(rad), Math.sin(rad)];
    for (const c of watermarkCentres(watermark, w, h)) {
      let along = -width / 2;
      for (const r of wmRuns) {
        const down = watermark.size * 0.35;
        page.drawText(r.text, {
          x: c.x + along * cos + down * sin,
          y: h - c.y + along * sin - down * cos,
          size: watermark.size, font: r.font, rotate: degrees(watermark.angle),
          color: hexColor(watermark.color), opacity: watermark.opacity,
        });
        along += r.font.widthOfTextAtSize(r.text, watermark.size);
      }
    }
  }
  if (numbering && labelRuns.length) {
    const a = numberAnchor(numbering.position, w, h, numbering.size);
    let x = a.x - a.align * labelRuns.reduce((s, r) => s + r.font.widthOfTextAtSize(r.text, numbering.size), 0);
    for (const r of labelRuns) {
      page.drawText(r.text, { x, y: h - a.y, size: numbering.size, font: r.font, color: hexColor(numbering.color) });
      x += r.font.widthOfTextAtSize(r.text, numbering.size);
    }
  }
  page.pushOperators(popGraphicsState());
}
