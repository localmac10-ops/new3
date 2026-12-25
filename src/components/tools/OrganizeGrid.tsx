import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, GripVertical } from 'lucide-react';
import type { PageDescriptor } from '../../types/pdf';
import { reorderPages, usePages } from '../../store/documentStore';
import { markMoved, organizeStore, useOrganize } from '../../store/organizeStore';
import { movePages } from '../../core/pageOrder';
import { Thumb } from '../viewer/Thumb';
import { cx } from '../ui';

/** A finger resting this long on a page picks it up. Shorter is a tap, moving first is a scroll. */
const HOLD_MS = 320;
/** Fastest scroll while a page is held at the edge, in pixels per second. */
const EDGE_SPEED = 720;
const KEYS_HINT = 'organize-keys';

interface Slot {
  /** Index in the current order the pages would be put in front of. */
  to: number;
  /** The line that shows it, in the grid's own coordinates. */
  line: { left: number; top: number; height: number };
}
interface Drag extends Slot {
  /** Every page that moves: the selection if the grabbed page is part of it, else that page alone. */
  ids: Set<string>;
  ghost: { src: string | null; w: number; h: number; label: string };
}
/** The pointer that carries the pages. Not state: it changes many times per frame. */
interface Carry {
  pointerId: number;
  x: number;
  y: number;
  /** From the picture's top left corner to the pointer, kept while it moves. */
  dx: number;
  dy: number;
  /** Picked up by the picture, not by the grip: letting go also ends a press on the picture, which must not select it. */
  byPicture: boolean;
}
type Point = { pointerId: number; clientX: number; clientY: number };

export function OrganizeGrid() {
  const pages = usePages();
  const selected = useOrganize((s) => s.selected);
  const moved = useOrganize((s) => s.moved);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [said, setSaid] = useState('');
  const scroller = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLUListElement>(null);
  const ghost = useRef<HTMLDivElement>(null);
  const carry = useRef<Carry | null>(null);
  const armed = useRef<{ id: string; x: number; y: number; pointerId: number; target: Element; timer?: number } | null>(null);
  const noTapUntil = useRef(0);
  const refocus = useRef<string | null>(null);
  // Listeners that outlive a render read the newest values from here.
  const now = useRef({ pages, selected, drag });
  now.current = { pages, selected, drag };

  // Pages can vanish through undo; forget them.
  useEffect(() => {
    const ids = new Set(pages.map((p) => p.id));
    if ([...selected].some((id) => !ids.has(id))) organizeStore.set({ selected: new Set([...selected].filter((id) => ids.has(id))) });
  }, [pages, selected]);

  const cells = () => [...(grid.current?.querySelectorAll<HTMLLIElement>(':scope > li') ?? [])];
  /** The part of the grid that can be seen. On a phone the tool panel lies over its lower end. */
  const visible = () => {
    const r = (scroller.current as HTMLDivElement).getBoundingClientRect();
    const sheet = document.querySelector('[data-snap]')?.getBoundingClientRect();
    const covered = sheet && sheet.top > r.top && sheet.top < r.bottom && sheet.left < r.right && sheet.right > r.left;
    return { top: r.top, bottom: covered ? sheet.top : r.bottom };
  };
  const columns = () => {
    const list = cells();
    return Math.max(1, list.filter((c) => c.offsetTop === list[0].offsetTop).length);
  };

  /** Where pages dropped at this point would go. A point outside the visible rows counts as its nearest edge. */
  const slotAt = (x: number, y: number): Slot => {
    const list = cells();
    if (!list.length) return { to: 0, line: { left: 0, top: 0, height: 0 } };
    const { top, bottom } = visible();
    const py = Math.min(Math.max(y, top + 1), bottom - 1);
    const rects = list.map((c) => c.getBoundingClientRect());
    let start = 0;
    for (let i = 1; i < rects.length; i++) {
      if (rects[i].top <= rects[start].top + 1) continue;
      // A new row begins here. The gap between two rows is shared half and half.
      if (py < (rects[start].bottom + rects[i].top) / 2) break;
      start = i;
    }
    let end = start;
    while (end < rects.length && rects[end].top <= rects[start].top + 1) end++;
    let before = start;
    while (before < end && x >= rects[before].left + rects[before].width / 2) before++;
    // After the last page of a row the line stays in that row, instead of jumping to the start of the next.
    const after = before === end;
    const cell = list[after ? end - 1 : before];
    const gap = parseFloat(getComputedStyle(grid.current as HTMLUListElement).columnGap) || 0;
    return {
      to: before,
      line: { left: (after ? cell.offsetLeft + cell.offsetWidth + gap / 2 : cell.offsetLeft - gap / 2) - 2, top: cell.offsetTop, height: cell.offsetHeight },
    };
  };

  /** Moves the picture under the pointer and the line to where the pages would land. */
  const follow = () => {
    const c = carry.current;
    if (!c) return;
    if (ghost.current) ghost.current.style.transform = `translate3d(${Math.round(c.x - c.dx)}px, ${Math.round(c.y - c.dy)}px, 0)`;
    const slot = slotAt(c.x, c.y);
    setDrag((d) => (d && (d.to !== slot.to || d.line.left !== slot.line.left || d.line.top !== slot.line.top || d.line.height !== slot.line.height) ? { ...d, ...slot } : d));
  };

  const begin = (id: string, at: Point, target: Element, byPicture: boolean) => {
    const li = grid.current?.querySelector<HTMLLIElement>(`[data-page-id="${id}"]`);
    if (!li || carry.current) return;
    const img = li.querySelector('img');
    const box = (img?.parentElement ?? li).getBoundingClientRect();
    const { pages: list, selected: picked } = now.current;
    const ids = picked.has(id) ? new Set(picked) : new Set([id]);
    carry.current = { pointerId: at.pointerId, x: at.clientX, y: at.clientY, dx: at.clientX - box.left, dy: at.clientY - box.top, byPicture };
    try {
      // Keeps the events coming when a mouse leaves the window.
      target.setPointerCapture(at.pointerId);
    } catch {
      // The pointer is already gone: the next event ends the drag.
    }
    setDrag({
      ids, ...slotAt(at.clientX, at.clientY),
      ghost: { src: img?.currentSrc || null, w: box.width, h: box.height, label: ids.size > 1 ? `${ids.size} pages` : `Page ${list.findIndex((p) => p.id === id) + 1}` },
    });
  };

  const move = (ids: Set<string>, to: number) => {
    const list = now.current.pages;
    const next = movePages(list, ids, Math.min(list.length, Math.max(0, to)));
    if (!next.some((p, i) => p !== list[i])) return false;
    reorderPages('Move pages', next);
    markMoved(ids);
    return true;
  };

  const dragging = drag !== null;
  useLayoutEffect(() => {
    if (!dragging) return;
    follow();
    const mine = (e: PointerEvent) => e.pointerId === carry.current?.pointerId;
    const finish = (drop: boolean) => {
      const d = now.current.drag;
      const c = carry.current;
      // Asked again here: the last movement may not have been drawn yet.
      const to = c ? slotAt(c.x, c.y).to : d?.to;
      carry.current = null;
      // The click that belongs to this release comes right behind it. A later tap is a tap again.
      noTapUntil.current = c?.byPicture ? performance.now() + 120 : 0;
      setDrag(null);
      if (drop && d && to !== undefined) move(d.ids, to);
    };
    const onMove = (e: PointerEvent) => {
      if (!mine(e) || !carry.current) return;
      carry.current.x = e.clientX;
      carry.current.y = e.clientY;
      follow();
    };
    const onUp = (e: PointerEvent) => mine(e) && finish(true);
    const onCancel = (e: PointerEvent) => mine(e) && finish(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && finish(false);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey);
    // Held near the upper or lower end of what can be seen, the grid scrolls: faster the closer to the end.
    let last = performance.now();
    let frame = requestAnimationFrame(function tick(t) {
      const c = carry.current;
      const box = scroller.current;
      if (c && box) {
        const { top, bottom } = visible();
        const edge = Math.min(72, (bottom - top) / 3);
        const pull = Math.max(-1, Math.min(1, c.y < top + edge ? (c.y - top - edge) / edge : c.y > bottom - edge ? (c.y - bottom + edge) / edge : 0));
        const was = box.scrollTop;
        if (pull) box.scrollTop += Math.sign(pull) * Math.max(1, Math.abs(pull) * EDGE_SPEED * Math.min(0.05, (t - last) / 1000));
        if (box.scrollTop !== was) follow();
      }
      last = t;
      frame = requestAnimationFrame(tick);
    });
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey);
      cancelAnimationFrame(frame);
    };
    // Starts and stops with the drag. What it reads is in refs.
  }, [dragging]);

  // A page picked up by holding it was not marked as a drag handle, so the browser would scroll with the finger.
  useEffect(() => {
    const el = grid.current;
    if (!el) return;
    const stop = (e: TouchEvent) => {
      if (carry.current && e.cancelable) e.preventDefault();
    };
    el.addEventListener('touchmove', stop, { passive: false });
    return () => el.removeEventListener('touchmove', stop);
  }, []);

  // Pages that changed place: bring them into view, say so, keep the keyboard where it was.
  useLayoutEffect(() => {
    if (!moved) return;
    const first = pages.findIndex((p) => moved.ids.has(p.id));
    const cell = cells()[first];
    const box = scroller.current;
    if (!cell || !box) return;
    if (refocus.current) cell.querySelector<HTMLElement>('[data-grip]')?.focus({ preventScroll: true });
    refocus.current = null;
    const r = cell.getBoundingClientRect();
    const { top, bottom } = visible();
    const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
    if (r.top < top + 8) box.scrollBy({ top: r.top - top - 12, behavior });
    else if (r.bottom > bottom - 8) box.scrollBy({ top: Math.min(r.bottom - bottom + 12, r.top - top - 12), behavior });
    setSaid(moved.ids.size > 1
      ? `${moved.ids.size} pages moved. They now start at position ${first + 1} of ${pages.length}.`
      : `Page moved to position ${first + 1} of ${pages.length}.`);
    const timer = setTimeout(() => organizeStore.get().moved === moved && organizeStore.set({ moved: null }), 1600);
    return () => clearTimeout(timer);
    // Runs once per move. The page list of that moment is the one to read.
  }, [moved]);

  const toggle = (id: string) => {
    if (carry.current || performance.now() < noTapUntil.current) return; // the end of a drag is not a tap
    const next = new Set(selected);
    if (!next.delete(id)) next.add(id);
    organizeStore.set({ selected: next });
  };
  const disarm = () => {
    clearTimeout(armed.current?.timer);
    armed.current = null;
  };
  const press = (id: string, e: React.PointerEvent) => {
    if (e.button !== 0 || !e.isPrimary || carry.current) return;
    disarm();
    const a = { id, x: e.clientX, y: e.clientY, pointerId: e.pointerId, target: e.currentTarget, timer: undefined as number | undefined };
    armed.current = a;
    if (e.pointerType === 'mouse') return; // a mouse drags at once, see `stray`
    a.timer = window.setTimeout(() => {
      if (armed.current !== a) return;
      armed.current = null;
      navigator.vibrate?.(8);
      begin(id, { pointerId: a.pointerId, clientX: a.x, clientY: a.y }, a.target, true);
    }, HOLD_MS);
  };
  const stray = (e: React.PointerEvent) => {
    const a = armed.current;
    if (!a || a.pointerId !== e.pointerId) return;
    const mouse = e.pointerType === 'mouse';
    if (Math.hypot(e.clientX - a.x, e.clientY - a.y) < (mouse ? 5 : 10)) return;
    disarm(); // a finger that moves before the hold is over wants to scroll
    if (mouse) begin(a.id, e, a.target, true);
  };
  const grab = (id: string, e: React.PointerEvent) => {
    if (e.button !== 0 || !e.isPrimary) return;
    begin(id, e, e.currentTarget, false);
  };
  const keys = (id: string, e: React.KeyboardEvent) => {
    const { pages: list, selected: picked } = now.current;
    const ids = picked.has(id) ? picked : new Set([id]);
    const at = list.flatMap((p, i) => (ids.has(p.id) ? [i] : []));
    const first = at[0];
    const last = at[at.length - 1];
    const to = ({
      ArrowLeft: first - 1, ArrowRight: last + 2, ArrowUp: first - columns(), ArrowDown: last + 1 + columns(), Home: 0, End: list.length,
    } as Record<string, number | undefined>)[e.key];
    if (to === undefined) return;
    e.preventDefault();
    refocus.current = id;
    if (!move(ids, to)) refocus.current = null;
  };
  // One set of handlers for every page, so a page is only drawn again when something about it changed.
  const act = useRef({ toggle, press, stray, disarm, grab, keys });
  act.current = { toggle, press, stray, disarm, grab, keys };

  return (
    <div ref={scroller} className="desk thin-scroll min-h-0 min-w-0 flex-1 overflow-y-auto p-3 md:p-8" data-testid="organize-grid">
      <p id={KEYS_HINT} hidden>Drag to move. With the keyboard, the arrow keys move the page, Home and End take it to the start or the end.</p>
      <p aria-live="polite" className="sr-only">{said}</p>
      <div className="relative">
        <ul ref={grid} className="grid grid-cols-[repeat(auto-fill,minmax(88px,1fr))] gap-2 pb-[calc(var(--sheet-pad,0px)+24px)] md:grid-cols-[repeat(auto-fill,minmax(150px,1fr))] md:gap-5">
          {pages.map((page, i) => (
            <Tile key={page.id} page={page} number={i + 1} selected={selected.has(page.id)} lifted={drag?.ids.has(page.id) ?? false} fresh={moved?.ids.has(page.id) ?? false} act={act} />
          ))}
        </ul>
        {drag && <span aria-hidden data-testid="drop-line" className="pointer-events-none absolute z-10 w-1 rounded-full bg-red-line shadow-[0_0_0_3px_color-mix(in_srgb,var(--color-red-line)_28%,transparent)]" style={drag.line} />}
      </div>
      {drag && createPortal(
        <div ref={ghost} aria-hidden data-testid="drag-ghost" className="pointer-events-none fixed left-0 top-0 z-[70] will-change-transform" style={{ width: drag.ghost.w, height: drag.ghost.h }}>
          <div className="size-full rotate-2 scale-105 overflow-hidden rounded-[3px] bg-paper shadow-float ring-2 ring-red-line">
            {drag.ghost.src ? <img src={drag.ghost.src} alt="" draggable={false} className="size-full" /> : <div className="page-skeleton size-full" />}
          </div>
          <span className="absolute -right-2 -top-2.5 whitespace-nowrap rounded-full bg-red-deep px-2 py-0.5 text-xs font-semibold text-white shadow-float">{drag.ghost.label}</span>
        </div>,
        document.body,
      )}
    </div>
  );
}

type Act = React.RefObject<{
  toggle(id: string): void;
  press(id: string, e: React.PointerEvent): void;
  stray(e: React.PointerEvent): void;
  disarm(): void;
  grab(id: string, e: React.PointerEvent): void;
  keys(id: string, e: React.KeyboardEvent): void;
}>;

const Tile = memo(function Tile({ page, number, selected, lifted, fresh, act }: {
  page: PageDescriptor; number: number; selected: boolean; /** Being dragged right now. */ lifted: boolean; /** Just changed place. */ fresh: boolean; act: Act;
}) {
  const { id } = page;
  return (
    <li data-page-id={id}
      className={cx('relative rounded-xl p-1.5 transition-colors duration-300 md:p-2',
        selected ? 'bg-red-line/15 ring-2 ring-red-line' : fresh ? 'bg-ok/15 ring-2 ring-ok/70' : 'hover:bg-line/4', lifted && 'opacity-35')}>
      {/* The picture inside is replaced while it loads. Presses must land on the button, which stays. */}
      <button type="button" aria-pressed={selected} aria-label={`Select page ${number}`} className="no-callout block w-full rounded-md [&_*]:pointer-events-none"
        onClick={() => act.current.toggle(id)}
        onPointerDown={(e) => act.current.press(id, e)}
        onPointerMove={(e) => act.current.stray(e)}
        onPointerUp={() => act.current.disarm()}
        onPointerCancel={() => act.current.disarm()}
        onContextMenu={(e) => e.preventDefault()}>
        <Thumb page={page} />
      </button>
      <div className="flex h-9 items-center justify-between">
        <span className="pl-1 text-[13px] font-semibold tabular-nums text-fog-300">{number}</span>
        {/* 44 px to hit, in a row that is lower than that. */}
        <button type="button" data-grip aria-label={`Drag page ${number}`} aria-describedby={KEYS_HINT} title="Drag to move. The arrow keys move it too."
          className="no-callout -my-1 -mr-1.5 flex size-11 cursor-grab touch-none items-center justify-center rounded-lg text-fog-300 hover:bg-line/6 hover:text-fog-100 active:cursor-grabbing"
          onPointerDown={(e) => act.current.grab(id, e)}
          onKeyDown={(e) => act.current.keys(id, e)}>
          <GripVertical size={18} className="pointer-events-none" aria-hidden />
        </button>
      </div>
      {selected && <span className="pointer-events-none absolute right-2.5 top-2.5 rounded-full bg-red-line p-1 text-white"><Check size={13} strokeWidth={3} aria-hidden /></span>}
    </li>
  );
});
