import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { uiStore } from '../../store/uiStore';
import { cx, IconButton, useBackToClose } from '../ui';

export type Snap = 'peek' | 'half' | 'full';
/** Share of the screen for the two lower heights. `full` takes the whole page area, up to the top bar. */
const HEIGHT = { peek: 0.24, half: 0.5 };
const ORDER: Snap[] = ['peek', 'half', 'full'];
/** With less page area than this, or with a keyboard open, a strip of the page stays in view at every height. */
const ROOMY = 420;
const PAGE_STRIP = 120;
const TYPING = 'textarea,input:not([type=checkbox],[type=radio],[type=range],[type=color],[type=file],[type=button])';
const touch = window.matchMedia('(pointer: coarse)');

interface Room {
  /** Height of the page area the sheet lives in: from under the top bar to the dock. */
  stage: number;
  /** Width of the page area. Only read to notice a change of it. */
  across: number;
  screen: number;
  /** How far a keyboard that lies over the page (instead of shrinking it) reaches into the page area. */
  lift: number;
  typing: boolean;
}

/**
 * The phone's tool panel. It belongs to the page area, so it can never reach over the top bar.
 * Upright: a drawer with three heights. Drag the header, tap the handle or press Back.
 * `side`: the phone is held sideways, and the panel stands beside the page at full height.
 */
export function BottomSheet({ title, tabs, initial = 'half', onClose, children, side = false }: {
  title: string; /** Shown in place of the title. */ tabs?: ReactNode; initial?: Snap; onClose(): void; children: ReactNode; side?: boolean;
}) {
  const [snap, setSnap] = useState<Snap>(initial);
  const [drag, setDrag] = useState<number | null>(null);
  const [room, setRoom] = useState<Room | null>(null);
  // The first height is set without the slide, which is for changes of height.
  const [sliding, setSliding] = useState(false);
  const el = useRef<HTMLElement>(null);
  const start = useRef({ y: 0, h: 0, t: 0 });
  useBackToClose(true, onClose);
  useEffect(() => setSnap(initial), [initial]);

  useLayoutEffect(() => {
    const stage = el.current?.parentElement;
    if (!stage) return;
    const measure = () => {
      const kb = parseFloat(document.documentElement.style.getPropertyValue('--kb')) || 0;
      const next: Room = {
        stage: stage.clientHeight,
        across: stage.clientWidth,
        screen: window.innerHeight,
        lift: Math.max(0, Math.round(kb - (window.innerHeight - stage.getBoundingClientRect().bottom))),
        typing: touch.matches && Boolean(document.activeElement?.matches(TYPING)),
      };
      setRoom((r) => (r && r.stage === next.stage && r.across === next.across && r.screen === next.screen && r.lift === next.lift && r.typing === next.typing ? r : next));
    };
    const ro = new ResizeObserver(measure);
    ro.observe(stage);
    measure();
    // Focus moves before the keyboard does, and a keyboard over the page resizes nothing but the visual viewport.
    const later = () => requestAnimationFrame(measure);
    document.addEventListener('focusin', later);
    document.addEventListener('focusout', later);
    window.visualViewport?.addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      document.removeEventListener('focusin', later);
      document.removeEventListener('focusout', later);
      window.visualViewport?.removeEventListener('resize', measure);
    };
  }, []);

  const measured = room !== null;
  useEffect(() => {
    // Reading the height settles it in the browser, so that switching the slide on does not replay the way up from nothing.
    if (measured) void el.current?.offsetHeight;
    setSliding(measured);
  }, [measured]);

  const free = room ? Math.max(0, room.stage - room.lift) : 0;
  const tight = room !== null && (free < ROOMY || room.lift > 0 || room.typing);
  // While typing, the line being edited has to stay in view above the sheet.
  const most = tight ? Math.max(free - PAGE_STRIP, free * 0.55) : free;
  const rest = (s: Snap) => Math.round(Math.min(s === 'full' ? most : HEIGHT[s] * (room?.screen ?? 0), most));
  const height = drag ?? rest(snap);
  const settled = rest(snap);
  const lift = room?.lift ?? 0;

  // The page viewer and the notices keep clear of the sheet.
  useEffect(() => {
    if (!room) return;
    uiStore.set({ sheet: side ? { cover: 0, room: room.stage, beside: el.current?.offsetWidth ?? 0 } : { cover: settled + lift, room: Math.max(0, free - settled), beside: 0 } });
  }, [side, room, settled, lift, free]);
  useEffect(() => () => uiStore.set({ sheet: null }), []);

  const onDown = (e: React.PointerEvent) => {
    if (side || (e.target as HTMLElement).closest('button')) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    start.current = { y: e.clientY, h: height, t: e.timeStamp };
    setDrag(height);
  };
  const onMove = (e: React.PointerEvent) => {
    if (drag !== null) setDrag(Math.min(most, Math.max(60, start.current.h + start.current.y - e.clientY)));
  };
  const onUp = (e: React.PointerEvent) => {
    if (drag === null) return;
    setDrag(null);
    const moved = start.current.y - e.clientY;
    const speed = moved / Math.max(1, e.timeStamp - start.current.t);
    const i = ORDER.indexOf(snap);
    if (drag < (room?.screen ?? 0) * 0.13) return onClose();
    if (Math.abs(speed) > 0.5) return setSnap(ORDER[Math.min(2, Math.max(0, i + Math.sign(speed)))]);
    setSnap(ORDER.reduce((a, b) => (Math.abs(rest(b) - drag) < Math.abs(rest(a) - drag) ? b : a)));
  };

  return (
    <section
      ref={el}
      aria-label={title}
      data-sheet={side ? 'side' : 'bottom'}
      // Only the drawer has a height that others must keep clear of.
      data-snap={side ? undefined : snap}
      className={cx(
        'z-30 flex flex-col bg-ink-900',
        side
          ? 'relative w-[clamp(296px,44%,360px)] shrink-0 border-l border-line/8'
          : 'absolute inset-x-0 max-h-full rounded-t-2xl shadow-float ring-1 ring-line/8',
        !side && sliding && drag === null && 'transition-[height] duration-300 ease-out-soft',
      )}
      // The lift over a keyboard is left to CSS: it has to be in place the moment --kb changes, before the active field is scrolled into view.
      style={side ? undefined : { height, bottom: 'max(0px, calc(var(--kb, 0px) - var(--nav-h, 0px)))' }}
    >
      <div className={cx('no-callout shrink-0', !side && 'touch-none')} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={() => setDrag(null)}>
        {!side && (
          <button
            type="button"
            aria-label={snap === 'full' ? 'Make panel smaller' : 'Make panel bigger'}
            className="mx-auto flex h-5 w-24 items-center justify-center"
            onClick={() => setSnap(ORDER[(ORDER.indexOf(snap) + 1) % 3])}
          >
            <span className="h-1 w-10 rounded-full bg-ink-600" />
          </button>
        )}
        <div className={cx('flex items-center justify-between pr-2', side ? 'pl-4 pt-1' : 'pb-1 pl-5')}>
          {tabs || <h2 className="text-base font-semibold">{title}</h2>}
          <IconButton icon={X} label="Close panel" onClick={onClose} />
        </div>
      </div>
      <div className={cx('thin-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain', side ? 'px-4 pb-[max(1rem,env(safe-area-inset-bottom))]' : 'px-5 pb-6')}>{children}</div>
    </section>
  );
}
