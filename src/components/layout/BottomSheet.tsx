import { useEffect, useRef, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { cx, IconButton, useBackToClose } from '../ui';

export type Snap = 'peek' | 'half' | 'full';
const HEIGHT: Record<Snap, number> = { peek: 0.24, half: 0.5, full: 0.9 };
const ORDER: Snap[] = ['peek', 'half', 'full'];

/** Mobile drawer with three heights. Drag the header, tap the handle or press Back. */
export function BottomSheet({ title, tabs, initial = 'half', onClose, children, aboveNav }: {
  title: string; /** Shown in place of the title. */ tabs?: ReactNode; initial?: Snap; onClose(): void; children: ReactNode; aboveNav?: boolean;
}) {
  const [snap, setSnap] = useState<Snap>(initial);
  const [drag, setDrag] = useState<number | null>(null);
  const start = useRef({ y: 0, h: 0, t: 0 });
  useBackToClose(true, onClose);
  useEffect(() => setSnap(initial), [initial]);

  const vh = window.innerHeight;
  const height = drag ?? HEIGHT[snap] * vh;

  const onDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('button')) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    start.current = { y: e.clientY, h: height, t: e.timeStamp };
    setDrag(height);
  };
  const onMove = (e: React.PointerEvent) => {
    if (drag !== null) setDrag(Math.min(vh * 0.92, Math.max(60, start.current.h + start.current.y - e.clientY)));
  };
  const onUp = (e: React.PointerEvent) => {
    if (drag === null) return;
    setDrag(null);
    const moved = start.current.y - e.clientY;
    const speed = moved / Math.max(1, e.timeStamp - start.current.t);
    const i = ORDER.indexOf(snap);
    if (drag < vh * 0.13) return onClose();
    if (Math.abs(speed) > 0.5) return setSnap(ORDER[Math.min(2, Math.max(0, i + Math.sign(speed)))]);
    setSnap(ORDER.reduce((a, b) => (Math.abs(HEIGHT[b] * vh - drag) < Math.abs(HEIGHT[a] * vh - drag) ? b : a)));
  };

  return (
    <section
      aria-label={title}
      data-snap={snap}
      className={cx(
        'fixed inset-x-0 z-30 flex flex-col rounded-t-2xl bg-ink-900 shadow-float ring-1 ring-line/8',
        drag === null && 'transition-[height] duration-300 ease-out-soft',
      )}
      style={{ height, maxHeight: '92dvh', bottom: aboveNav ? 'max(var(--nav-h), var(--kb, 0px))' : 'var(--kb, 0px)' }}
    >
      <div className="no-callout shrink-0 touch-none" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={() => setDrag(null)}>
        <button
          type="button"
          aria-label={snap === 'full' ? 'Make panel smaller' : 'Make panel bigger'}
          className="mx-auto flex h-5 w-24 items-center justify-center"
          onClick={() => setSnap(ORDER[(ORDER.indexOf(snap) + 1) % 3])}
        >
          <span className="h-1 w-10 rounded-full bg-ink-600" />
        </button>
        <div className="flex items-center justify-between pb-1 pl-5 pr-2">
          {tabs || <h2 className="text-base font-semibold">{title}</h2>}
          <IconButton icon={X} label="Close panel" onClick={onClose} />
        </div>
      </div>
      <div className="thin-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-6">{children}</div>
    </section>
  );
}
