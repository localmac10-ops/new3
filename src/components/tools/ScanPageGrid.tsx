import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, LoaderCircle, Trash2 } from 'lucide-react';
import type { ScanPage } from '../../core/cameraScanEngine';
import { cx } from '../ui';

const MOVE = 'flex min-h-11 flex-1 items-center justify-center text-fog-200 -outline-offset-2 transition-colors hover:bg-ink-700 hover:text-fog-100 disabled:pointer-events-none disabled:opacity-30';

/** A shot whose page is still being made. `thumb` is the camera picture as it was shot, small. */
export interface WaitingShot { id: string; thumb: string }

/**
 * The scans in the order they go into the PDF. Arrows under a page move it one place, by finger, mouse or keyboard.
 * Shots still being made into pages come last, as the camera saw them: they can be looked at and moved once they are ready.
 */
export function ScanPageGrid({ pages, waiting = [], onOpen, onRemove, onMove }: {
  pages: ScanPage[];
  waiting?: WaitingShot[];
  onOpen(page: ScanPage): void;
  onRemove(page: ScanPage): void;
  onMove(page: ScanPage, by: -1 | 1): void;
}) {
  const list = useRef<HTMLUListElement>(null);
  const [moved, setMoved] = useState<{ id: string; by: -1 | 1; place: number } | null>(null);
  // A moved page takes its buttons along, and the browser drops focus on the way. It goes back to the same arrow,
  // or to the other one where the page has reached an end of the row.
  useEffect(() => {
    if (!moved) return;
    const cell = list.current?.querySelector(`[data-scan="${moved.id}"]`);
    (cell?.querySelector<HTMLElement>(`[data-move="${moved.by}"]:not(:disabled)`) ?? cell?.querySelector<HTMLElement>('[data-move]:not(:disabled)'))?.focus();
    cell?.scrollIntoView({ block: 'nearest' });
    const t = setTimeout(() => setMoved(null), 1200);
    return () => clearTimeout(t);
  }, [moved]);

  return (
    <div>
      <ul ref={list} className="grid grid-cols-3 gap-x-2 gap-y-3" data-testid="scan-pages">
        {pages.map((p, i) => (
          <li key={p.id} data-scan={p.id} className={cx('overflow-hidden rounded-xl bg-ink-800 outline-2 outline-offset-2 ring-1 ring-inset ring-line/8 transition-[outline-color] duration-300', moved?.id === p.id ? 'outline-red-line' : 'outline-transparent')}>
            {/* Number and bin sit above the picture, not on it: a thumbnail this small has no corner to spare. */}
            <div className="flex items-center justify-between">
              <span aria-hidden className="pl-3 text-sm font-semibold tabular-nums text-fog-100">{i + 1}</span>
              <button type="button" aria-label={`Remove scan ${i + 1}`} className="flex size-11 items-center justify-center text-fog-300 -outline-offset-2 transition-colors hover:text-fog-100" onClick={() => onRemove(p)}><Trash2 size={16} aria-hidden /></button>
            </div>
            <button type="button" aria-label={`View scan ${i + 1}`} className="block w-full -outline-offset-2" onClick={() => onOpen(p)}>
              <img src={p.url} alt="" draggable={false} className="aspect-[3/4] w-full bg-paper object-contain" />
            </button>
            {pages.length > 1 && (
              <div className="flex">
                <button type="button" data-move="-1" aria-label={`Move scan ${i + 1} earlier`} disabled={i === 0} className={MOVE} onClick={() => {
                  onMove(p, -1);
                  setMoved({ id: p.id, by: -1, place: i });
                }}><ArrowLeft size={17} aria-hidden /></button>
                <span aria-hidden className="my-2.5 w-px bg-line/10" />
                <button type="button" data-move="1" aria-label={`Move scan ${i + 1} later`} disabled={i === pages.length - 1} className={MOVE} onClick={() => {
                  onMove(p, 1);
                  setMoved({ id: p.id, by: 1, place: i + 2 });
                }}><ArrowRight size={17} aria-hidden /></button>
              </div>
            )}
          </li>
        ))}
        {waiting.map((shot, i) => (
          <li key={shot.id} data-testid="scan-waiting" className="overflow-hidden rounded-xl bg-ink-800 ring-1 ring-inset ring-line/8">
            <div className="flex min-h-11 items-center"><span aria-hidden className="pl-3 text-sm font-semibold tabular-nums text-fog-100">{pages.length + i + 1}</span></div>
            <div className="relative">
              <img src={shot.thumb} alt="" draggable={false} className="aspect-[3/4] w-full bg-paper object-contain opacity-45" />
              <span className="absolute inset-0 flex items-center justify-center"><LoaderCircle size={22} className="animate-spin text-fog-50" aria-hidden /></span>
            </div>
            <p className="sr-only">Page {pages.length + i + 1} is being prepared.</p>
          </li>
        ))}
      </ul>
      <p className="sr-only" aria-live="polite">{moved ? `Moved to place ${moved.place} of ${pages.length}` : ''}</p>
      <p className="mt-3 text-[13px] leading-relaxed text-fog-400">
        {pages.length > 1 ? 'Tap a page to see it large, turn or crop it. The arrows move it earlier or later in the PDF.' : pages.length ? 'Tap the page to see it large, turn or crop it.' : 'Your page is being prepared.'}
      </p>
    </div>
  );
}
