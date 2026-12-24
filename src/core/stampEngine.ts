import { concatTransformationMatrix, degrees, popGraphicsState, pushGraphicsState, type PDFPage } from 'pdf-lib';
import type { PageDescriptor, StampConfig } from '../types/pdf';
import { displaySize, displayToPdf, multiply, pageRotation } from './coordinates';
import { hexColor } from './pdfExporter';
import { splitRuns, type FontBook } from './fontEngine';
import { numberAnchor, numberLabel, watermarkCentres } from './stampLayout';

const SANS = { fontFamily: 'Helvetica', bold: false, italic: false } as const;
const SANS_BOLD = { fontFamily: 'Helvetica', bold: true, italic: false } as const;

export async function drawStamps(page: PDFPage, ref: PageDescriptor, s: StampConfig, index: number, count: number, fonts: FontBook): Promise<void> {
  const label = numberLabel(s, index, count);
  if (!s.watermarkText && !label) return;
  const rotation = pageRotation(ref);
  const { w, h } = displaySize(ref, rotation);
  // From here on: upright page, origin bottom-left, y up.
  const toPdf = multiply(displayToPdf(ref.view, rotation), [1, 0, 0, -1, 0, h]);
  const runsOf = async (text: string, style: typeof SANS | typeof SANS_BOLD) =>
    Promise.all(splitRuns(text).map(async (r) => ({ text: r.text, font: await fonts.get(r.font, style) })));

  const wmRuns = s.watermarkText ? await runsOf(s.watermarkText, SANS_BOLD) : [];
  const labelRuns = label ? await runsOf(label, SANS) : [];
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...toPdf));
  if (wmRuns.length) {
    const width = wmRuns.reduce((sum, r) => sum + r.font.widthOfTextAtSize(r.text, s.watermarkSizePt), 0);
    const rad = (s.watermarkAngleDeg * Math.PI) / 180;
    const [cos, sin] = [Math.cos(rad), Math.sin(rad)];
    for (const c of watermarkCentres(s, w, h)) {
      let along = -width / 2;
      for (const r of wmRuns) {
        const down = s.watermarkSizePt * 0.35;
        page.drawText(r.text, {
          x: c.x + along * cos + down * sin,
          y: h - c.y + along * sin - down * cos,
          size: s.watermarkSizePt, font: r.font, rotate: degrees(s.watermarkAngleDeg),
          color: hexColor(s.watermarkColorHex), opacity: s.watermarkOpacity,
        });
        along += r.font.widthOfTextAtSize(r.text, s.watermarkSizePt);
      }
    }
  }
  if (labelRuns.length) {
    const a = numberAnchor(s.pageNumberPosition ?? 'none', w, h, s.pageNumberSizePt);
    let x = a.x - a.align * labelRuns.reduce((sum, r) => sum + r.font.widthOfTextAtSize(r.text, s.pageNumberSizePt), 0);
    for (const r of labelRuns) {
      page.drawText(r.text, { x, y: h - a.y, size: s.pageNumberSizePt, font: r.font, color: hexColor(s.pageNumberColorHex) });
      x += r.font.widthOfTextAtSize(r.text, s.pageNumberSizePt);
    }
  }
  page.pushOperators(popGraphicsState());
}
