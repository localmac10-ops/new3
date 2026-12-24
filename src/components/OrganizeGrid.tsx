import { useEffect, useRef, useState } from 'react';
import { Check, GripVertical } from 'lucide-react';
import type { PageRef } from '../types/pdf';
import { displaySize, pageRotation } from '../core/coordinates';
import { renderPageBlob } from '../core/pdfLoader';
import { setPages, useDoc } from '../store/documentStore';
import { organizeStore, useOrganize } from '../store/organizeStore';
import { movePages } from '../engines/pageOrder';
import { useProfile } from './hooks';
import { cx } from './ui';

const cache = new Map<string, string>();
const CACHE_LIMIT = 240;
let lane: Promise<unknown> = Promise.resolve();

/** Thumbnails are small JPEGs, drawn strictly one after another. */
function thumbnail(page: PageRef, width: number, wanted: () => boolean): Promise<string | null> {
  const key = `${page.sourceId}:${page.sourceIndex}:${pageRotation(page)}:${width}`;
  const hit = cache.get(key);
  if (hit) return Promise.resolve(hit);
  const job = lane.then(async () => {
    if (!wanted()) return null;
    const { w } = displaySize(page.view, pageRotation(page));
    const url = URL.createObjectURL(await renderPageBlob(page, width / w, 'image/jpeg', 0.75));
    cache.set(key, url);
    if (cache.size > CACHE_LIMIT) {
      const [oldKey, oldUrl] = cache.entries().next().value as [string, string];
      URL.revokeObjectURL(oldUrl);
      cache.delete(oldKey);
    }
    return url;
  });
  lane = job.catch(() => undefined);
  return job;
}

export function OrganizeGrid() {
  const pages = useDoc((s) => s.content?.pages) ?? [];
  const selected = useOrganize((s) => s.selected);
  const [drag, setDrag] = useState<{ id: string; to: number } | null>(null);
  const grid = useRef<HTMLUListElement>(null);

  // Pages can vanish through undo; forget them.
  useEffect(() => {
    const ids = new Set(pages.map((p) => p.id));
    if ([...selected].some((id) => !ids.has(id))) organizeStore.set({ selected: new Set([...selected].filter((id) => ids.has(id))) });
  }, [pages, selected]);

  const toggle = (id: string) => {
    const next = new Set(selected);
    if (!next.delete(id)) next.add(id);
    organizeStore.set({ selected: next });
  };
  const slotAt = (x: number, y: number) => {
    const cells = [...(grid.current?.children ?? [])];
    for (let i = 0; i < cells.length; i++) {
      const r = cells[i].getBoundingClientRect();
      if (y < r.bottom && x < r.left + r.width / 2) return i;
      if (y < r.top) return i;
    }
    return cells.length;
  };
  const drop = () => {
    if (!drag) return;
    const ids = selected.has(drag.id) ? selected : new Set([drag.id]);
    const next = movePages(pages, ids, drag.to);
    setDrag(null);
    if (next.some((p, i) => p !== pages[i])) setPages('Move pages', next);
  };

  return (
    <div className="desk thin-scroll min-h-0 min-w-0 flex-1 overflow-y-auto p-4 md:p-8" data-testid="organize-grid">
      <ul ref={grid} className="grid grid-cols-[repeat(auto-fill,minmax(104px,1fr))] gap-3 pb-[calc(var(--sheet-pad,0px)+24px)] md:grid-cols-[repeat(auto-fill,minmax(150px,1fr))] md:gap-5">
        {pages.map((page, i) => (
          <li key={page.id} data-page-id={page.id}
            className={cx('relative rounded-xl p-2 transition-colors', selected.has(page.id) ? 'bg-red-line/15 ring-2 ring-red-line' : 'hover:bg-white/4', drag?.id === page.id && 'opacity-40')}>
            {drag && (drag.to === i || (drag.to === pages.length && i === pages.length - 1)) && (
              <span className={cx('absolute inset-y-1 w-1 rounded bg-red-line', drag.to === i ? '-left-2 md:-left-3' : '-right-2 md:-right-3')} />
            )}
            <button type="button" aria-pressed={selected.has(page.id)} aria-label={`Select page ${i + 1}`} className="block w-full" onClick={() => toggle(page.id)}>
              <Thumb page={page} />
            </button>
            <div className="flex items-center justify-between pt-1">
              <span className="pl-1 text-[13px] font-semibold tabular-nums text-fog-300">{i + 1}</span>
              <span
                role="button" aria-label={`Drag page ${i + 1}`} className="no-callout cursor-grab touch-none p-2 text-fog-400"
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  setDrag({ id: page.id, to: i });
                }}
                onPointerMove={(e) => drag && setDrag({ ...drag, to: slotAt(e.clientX, e.clientY) })}
                onPointerUp={drop}
                onPointerCancel={() => setDrag(null)}
              ><GripVertical size={16} aria-hidden /></span>
            </div>
            {selected.has(page.id) && <span className="pointer-events-none absolute right-3 top-3 rounded-full bg-red-line p-1 text-white"><Check size={13} strokeWidth={3} aria-hidden /></span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Thumb({ page }: { page: PageRef }) {
  const { thumbnailWidthPx } = useProfile();
  const box = useRef<HTMLDivElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  const { w, h } = displaySize(page.view, pageRotation(page));
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let near = false;
    let live = true;
    const io = new IntersectionObserver(([e]) => {
      near = e.isIntersecting;
      if (near) void thumbnail(page, thumbnailWidthPx * Math.min(2, window.devicePixelRatio || 1), () => live && near).then((u) => live && u && setUrl(u), () => undefined);
    }, { rootMargin: '150px' });
    io.observe(el);
    return () => {
      live = false;
      io.disconnect();
    };
  }, [page, thumbnailWidthPx]);
  return (
    <div className="flex aspect-[3/4] items-center justify-center">
      <div ref={box} className="page-skeleton overflow-hidden rounded-[2px] shadow-page" style={{ aspectRatio: `${w} / ${h}`, ...(w / h > 0.75 ? { width: '100%' } : { height: '100%' }) }}>
        {url && <img src={url} alt="" draggable={false} className="size-full" />}
      </div>
    </div>
  );
}
