import { useEffect, useRef } from 'react';
import { ChevronLeft, ChevronRight, Trash2, type LucideIcon } from 'lucide-react';
import type { ScanPage } from '../../core/cameraScanEngine';
import { Button, cx, Modal } from '../ui';

const SIDE = 'group absolute top-1/2 flex size-11 -translate-y-1/2 items-center justify-center transition-opacity disabled:opacity-0';
const DISC = 'flex size-9 items-center justify-center rounded-full bg-black/55 text-white transition-colors group-hover:bg-black/75';

/** One scan shown large. Its neighbours are a swipe, a tap or an arrow key away. */
export function ScanPageView({ pages, id, onShow, onRemove, onClose, next }: {
  pages: ScanPage[];
  id: string;
  onShow(id: string): void;
  onRemove(page: ScanPage): void;
  onClose(): void;
  /** What the user most likely does after looking. */
  next: { label: string; icon: LucideIcon; run(page: ScanPage): void };
}) {
  const area = useRef<HTMLDivElement>(null);
  const earlier = useRef<HTMLButtonElement>(null);
  const later = useRef<HTMLButtonElement>(null);
  const down = useRef<{ x: number; y: number } | null>(null);
  const i = pages.findIndex((p) => p.id === id);
  const page = pages[i];

  const step = (by: -1 | 1) => {
    const to = pages[i + by];
    if (!to) return;
    // The button that was pressed is about to be switched off at the end of the row: focus moves to the other one.
    const [used, other] = by < 0 ? [earlier, later] : [later, earlier];
    if (!pages[i + by * 2] && document.activeElement === used.current) other.current?.focus();
    onShow(to.id);
  };
  const latest = useRef(step);
  latest.current = step;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      // Only while this is the dialog on top.
      if (![...document.querySelectorAll('[role="dialog"]')].at(-1)?.contains(area.current)) return;
      e.preventDefault();
      latest.current(e.key === 'ArrowLeft' ? -1 : 1);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  // The page went away under the dialog, for example through Back in another layer.
  useEffect(() => {
    if (!page) onClose();
  });
  if (!page) return null;

  return (
    <Modal title={`Scan ${i + 1} of ${pages.length}`} onClose={onClose} footer={
      <>
        <Button icon={Trash2} onClick={() => {
          const to = pages[i + 1] ?? pages[i - 1];
          onRemove(page);
          if (to) onShow(to.id);
          else onClose();
        }}>Remove</Button>
        <Button tone="primary" icon={next.icon} className="flex-1" onClick={() => next.run(page)}>{next.label}</Button>
      </>
    }>
      <div
        ref={area} data-testid="scan-view"
        className="no-callout relative flex h-[calc(92dvh-11.5rem-env(safe-area-inset-bottom))] min-h-40 touch-pan-y items-center justify-center rounded-xl bg-ink-950 p-2 ring-1 ring-inset ring-line/6"
        onPointerDown={(e) => {
          down.current = { x: e.clientX, y: e.clientY };
        }}
        onPointerCancel={() => {
          down.current = null;
        }}
        onPointerUp={(e) => {
          const from = down.current;
          down.current = null;
          if (!from) return;
          const [dx, dy] = [e.clientX - from.x, e.clientY - from.y];
          if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 2) step(dx < 0 ? 1 : -1);
        }}
      >
        <img src={page.url} alt={`Scan ${i + 1}`} draggable={false} className="max-h-full max-w-full rounded-sm object-contain shadow-page" />
        {pages.length > 1 && (
          <>
            <button ref={earlier} type="button" aria-label="Previous scan" disabled={i === 0} className={cx(SIDE, 'left-0')} onClick={() => step(-1)}><span className={DISC}><ChevronLeft size={20} aria-hidden /></span></button>
            <button ref={later} type="button" aria-label="Next scan" disabled={i === pages.length - 1} className={cx(SIDE, 'right-0')} onClick={() => step(1)}><span className={DISC}><ChevronRight size={20} aria-hidden /></span></button>
          </>
        )}
      </div>
    </Modal>
  );
}
