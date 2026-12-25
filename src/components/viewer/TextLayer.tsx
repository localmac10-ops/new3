import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { PageDescriptor, Rotation } from '../../types/pdf';
import { contains, mapRect, pageRotation, pdfToDisplay } from '../../core/coordinates';
import { getTextLines } from '../../core/pdfLoader';
import { useDoc } from '../../store/documentStore';
import { useAsync } from '../hooks';
import { CSS_FONT } from './PageOverlay';

interface Props {
  page: PageDescriptor;
  index: number;
  size: { w: number; h: number };
  scale: number;
}

/**
 * The page's text once more, unseen, exactly over the drawn letters, so that the system's own selection works on it:
 * a long press picks a word and brings the handles and Copy, a mouse drags over it. Text that OCR put under a scan is in it as well.
 * One box per line, stretched to the line's drawn length, in the order the page lists them: a copy keeps lines and spaces.
 * Only mounted while reading. Every tool owns the taps and drags on the page it needs.
 */
export const TextLayer = memo(function TextLayer({ page, index, size, scale }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const edits = useDoc((s) => s.content?.textEdits);
  const all = useAsync(() => getTextLines(page), [page.sourceDocId, page.sourcePageIndex]);
  const rotation = pageRotation(page);
  const lines = useMemo(() => {
    // A rewritten line is painted over. What lies under the paint is not there to be copied.
    const covers = (edits ?? []).flatMap((t) => (t.pageId === page.id && t.coverRect ? [t.coverRect] : []));
    const shown = pdfToDisplay(page.view, rotation);
    return (all ?? [])
      .filter((l) => !covers.some((c) => contains(c, { x: l.rect.x + l.rect.width / 2, y: l.rect.y + l.rect.height / 2 })))
      .map((l) => {
        const box = mapRect(shown, l.rect);
        // Which way the line runs on screen, clockwise from left-to-right.
        const turn = ((rotation - l.rot + 360) % 360) as Rotation;
        const [length, thick] = turn % 180 === 0 ? [box.width, box.height] : [box.height, box.width];
        // The corner the unturned box hangs on, so that turning it about that corner lands it on `box`.
        const x = turn === 90 || turn === 180 ? box.x + box.width : box.x;
        const y = turn === 180 || turn === 270 ? box.y + box.height : box.y;
        return { line: l, turn, length, thick, x, y };
      });
  }, [all, edits, page.id, page.view, rotation]);

  // Web fonts arrive late, and a line set in another font has another width.
  const [fonts, setFonts] = useState(0);
  useEffect(() => {
    const again = () => setFonts((n) => n + 1);
    document.fonts.addEventListener('loadingdone', again);
    return () => document.fonts.removeEventListener('loadingdone', again);
  }, []);
  // The device's font is not the PDF's. Each line is stretched or squeezed to the length it has on the page.
  useLayoutEffect(() => {
    for (const el of host.current?.children ?? []) {
      const row = el as HTMLElement;
      const natural = row.offsetWidth;
      if (natural > 0) row.style.setProperty('--fit', String((Number(row.dataset.length) * scale) / natural));
    }
  }, [lines, scale, fonts]);

  if (!lines.length) return null;
  return (
    <div
      ref={host}
      data-testid={`text-${index}`}
      className="absolute inset-0 select-text overflow-hidden text-transparent"
      style={{ '--k': scale, touchAction: 'pan-x pan-y', WebkitTextSizeAdjust: 'none', textSizeAdjust: 'none', forcedColorAdjust: 'none' } as CSSProperties}
    >
      {lines.map(({ line, turn, length, thick, x, y }, i) => (
        <div
          key={i}
          data-length={length}
          className="absolute origin-top-left cursor-text whitespace-pre"
          style={{
            left: `${(x / size.w) * 100}%`,
            top: `${(y / size.h) * 100}%`,
            height: `calc(var(--k) * ${thick}px)`,
            lineHeight: `calc(var(--k) * ${thick}px)`,
            fontSize: `calc(var(--k) * ${line.size}px)`,
            fontFamily: CSS_FONT[line.fontFamily],
            transform: `rotate(${turn}deg) scaleX(var(--fit, 1))`,
          }}
        >
          {/* The line break is for the copy: boxes placed one by one would otherwise run together. */}
          {`${line.text}\n`}
        </div>
      ))}
    </div>
  );
});
