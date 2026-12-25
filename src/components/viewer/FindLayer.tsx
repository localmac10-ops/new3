import { useMemo, useRef } from 'react';
import type { PageDescriptor } from '../../types/pdf';
import { mapRect, pageRotation, pdfToDisplay } from '../../core/coordinates';
import { exactRect, pageGlyphs } from '../../core/findEngine';
import { useFind, type FindHit } from '../../store/findStore';
import { useAsync } from '../hooks';

/**
 * Marks what the find bar found on this page, the hit the reader is at more strongly.
 * It is paint over the page and nothing else: it takes no touch, so every tool works through it, and it is no part of the document.
 */
export function FindLayer({ page, size, scale }: { page: PageDescriptor; size: { w: number; h: number }; scale: number }) {
  const all = useFind((s) => s.hits);
  const current = useFind((s) => s.hits[s.current]);
  // The same list as long as this page's hits are the same, however many arrive for other pages.
  const last = useRef<FindHit[]>([]);
  const hits = useMemo(() => {
    const mine = all.filter((h) => h.pageId === page.id);
    if (mine.length !== last.current.length || mine.some((h, i) => h !== last.current[i])) last.current = mine;
    return last.current;
  }, [all, page.id]);
  const wanted = hits.some((h) => h.line);
  // Until the letters are located, and if they cannot be, the rough place shows.
  const glyphs = useAsync(() => (wanted ? pageGlyphs(page) : Promise.resolve(null)), [wanted, page.sourceDocId, page.sourcePageIndex]);
  const rects = useMemo(() => {
    const shown = pdfToDisplay(page.view, pageRotation(page));
    return hits.map((h) => mapRect(shown, glyphs ? exactRect(h, glyphs) : h.rect));
  }, [hits, glyphs, page]);
  if (!hits.length) return null;
  const at = hits.indexOf(current as FindHit);
  return (
    <>
      <svg aria-hidden data-find-layer viewBox={`0 0 ${size.w} ${size.h}`} className="pointer-events-none absolute inset-0 z-[4] size-full" style={{ mixBlendMode: 'multiply' }}>
        {rects.map((r, i) => (
          <rect key={i} data-find-hit={i === at ? 'current' : 'other'} x={r.x - 0.5} y={r.y} width={r.width + 1} height={r.height} rx={1.5}
            fill={i === at ? '#FF9A1F' : '#FFE14D'} fillOpacity={i === at ? 0.85 : 0.6} />
        ))}
      </svg>
      {/* The frame is drawn plainly: blending would lose it on a dark page. */}
      {at >= 0 && (
        <svg aria-hidden viewBox={`0 0 ${size.w} ${size.h}`} className="pointer-events-none absolute inset-0 z-[4] size-full overflow-visible">
          <rect x={rects[at].x - 1.5} y={rects[at].y - 1} width={rects[at].width + 3} height={rects[at].height + 2} rx={2} fill="none" stroke="#C2410C" strokeWidth={1.6 / scale} />
        </svg>
      )}
    </>
  );
}
