import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { usePages } from '../../store/documentStore';
import { uiStore, useUi } from '../../store/uiStore';
import { displaySize, pageRotation } from '../../core/coordinates';
import { attachGestures } from '../../core/touchGestures';
import { PdfPageCanvas } from './PdfPageCanvas';
import { ScanBanner } from './ScanBanner';
import { cancelStrokes, mostVisiblePage, nearPages, pagePool, isOnScreen } from './viewport';
import { useIsDesktop, useProfile } from '../hooks';
import { IconButton } from '../ui';

const GAP = 16;
export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 5;
const DOUBLE_TAP_ZOOM = 2.5;
const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));

export function PdfViewport() {
  const pages = usePages();
  const zoom = useUi((s) => s.zoom);
  const scrollTo = useUi((s) => s.scrollTo);
  const covered = useUi((s) => s.sheet?.cover ?? 0);
  // With a keyboard open only a strip of the page is left. The buttons would hide the line being edited; pinching still zooms.
  const cramped = useUi((s) => s.sheet !== null && s.sheet.cover > 0 && s.sheet.room < 150);
  const { tier } = useProfile();
  const desktop = useIsDesktop();
  const scroller = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [observer, setObserver] = useState<IntersectionObserver | null>(null);
  const callbacks = useRef(new Map<Element, (near: boolean) => void>());

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  // One observer for all pages. Its margin decides how far ahead pages are drawn.
  useEffect(() => {
    const io = new IntersectionObserver(
      (entries) => entries.forEach((e) => callbacks.current.get(e.target)?.(e.isIntersecting)),
      { root: scroller.current, rootMargin: tier === 'eco' ? '200px 0px' : '600px 0px', threshold: 0.01 },
    );
    setObserver(io);
    return () => io.disconnect();
  }, [tier]);
  useEffect(() => () => pagePool.clear(), []);

  const observe = useCallback((el: Element, cb: (near: boolean) => void) => {
    callbacks.current.set(el, cb);
    observer?.observe(el);
    return () => {
      callbacks.current.delete(el);
      observer?.unobserve(el);
    };
  }, [observer]);

  const sizes = useMemo(() => pages.map((p) => displaySize(p, pageRotation(p))), [pages]);
  const widest = Math.max(1, ...sizes.map((s) => s.w));
  const pad = desktop ? 48 : 12;
  const fit = Math.min(Math.max(80, width - pad * 2) / widest, desktop ? 1.5 : 3);
  const scale = fit * zoom;

  /** Zooms while keeping the point under the fingers (or the view centre) still. After a pinch, that point follows from where it `began`. */
  const zoomAt = useCallback((next: number, cx?: number, cy?: number, began?: { x: number; y: number; left: number; top: number }) => {
    const el = scroller.current;
    if (!el) return;
    const old = uiStore.get().zoom;
    const z = clampZoom(next);
    if (z === old && !began) return;
    const box = el.getBoundingClientRect();
    const x = (cx ?? box.left + box.width / 2) - box.left;
    const y = (cy ?? box.top + box.height / 2) - box.top;
    const k = z / old;
    const from = began ? { left: began.left + began.x - box.left, top: began.top + began.y - box.top } : { left: el.scrollLeft + x, top: el.scrollTop + y };
    const target = { left: from.left * k - x, top: from.top * k - y };
    uiStore.set({ zoom: z });
    requestAnimationFrame(() => el.scrollTo(target));
  }, []);

  useEffect(() => {
    const el = scroller.current;
    const content = inner.current;
    if (!el || !content) return;
    let began = { x: 0, y: 0, left: 0, top: 0 };
    return attachGestures(el, {
      onPinchStart(x, y) {
        cancelStrokes();
        began = { x, y, left: el.scrollLeft, top: el.scrollTop };
        const box = content.getBoundingClientRect();
        content.style.transformOrigin = `${x - box.left}px ${y - box.top}px`;
      },
      onPinch(s, cx, cy) {
        content.style.transform = `scale(${s})`;
        el.scrollTo(began.left + began.x - cx, began.top + began.y - cy);
      },
      onPinchEnd(s, cx, cy) {
        content.style.transform = '';
        zoomAt(uiStore.get().zoom * s, cx, cy, began);
      },
      onDoubleTap(x, y, target) {
        // While a tool is active, taps belong to it. In a form field they place the cursor.
        if (uiStore.get().tool !== 'select' || target.closest('input,select,textarea,button')) return false;
        zoomAt(uiStore.get().zoom > 1.05 ? 1 : DOUBLE_TAP_ZOOM, x, y);
        return true;
      },
    });
  }, [zoomAt]);

  // Track the current page, and redraw visible pages that were evicted inside the margin.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let timer: ReturnType<typeof setTimeout>;
    const onScroll = () => {
      const index = mostVisiblePage(el, uiStore.get().sheet?.cover ?? 0);
      if (index >= 0 && index !== uiStore.get().currentPage) uiStore.set({ currentPage: index });
      clearTimeout(timer);
      timer = setTimeout(() => {
        for (const p of nearPages.values()) if (isOnScreen(p.host)) p.ensure();
      }, 90);
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      clearTimeout(timer);
      el.removeEventListener('scroll', onScroll);
    };
  }, []);
  // The tool sheet rising or sinking, a zoom or a turn of the screen changes what is in view without a scroll.
  useEffect(() => {
    const el = scroller.current;
    if (!el || width === 0) return;
    const frame = requestAnimationFrame(() => {
      const index = mostVisiblePage(el, covered);
      if (index >= 0 && index !== uiStore.get().currentPage) uiStore.set({ currentPage: index });
    });
    return () => cancelAnimationFrame(frame);
  }, [covered, width, scale, pages.length]);

  // A request is carried out once. Left standing, it would pull the view back at the next turn of the screen or the next document.
  useEffect(() => {
    const el = scroller.current;
    if (!scrollTo || width === 0 || !el) return;
    uiStore.set({ scrollTo: null });
    const frame = el.querySelector(`[data-page-index="${scrollTo.page}"]`);
    if (!frame) return;
    if (!scrollTo.spot) {
      // Not returned: newer browsers answer a scroll with a promise, which is no cleanup for an effect.
      frame.scrollIntoView({ block: 'start' });
      return;
    }
    // A spot on the page, such as a search hit: into the middle of what can be seen, unless it is in plain view already.
    const box = el.getBoundingClientRect();
    const page = frame.getBoundingClientRect();
    const k = page.width / (sizes[scrollTo.page]?.w ?? page.width);
    const spot = { left: page.left + scrollTo.spot.x * k, top: page.top + scrollTo.spot.y * k, width: scrollTo.spot.width * k, height: scrollTo.spot.height * k };
    // The tool sheet and an open keyboard lie over the lower end.
    const vv = window.visualViewport;
    const bottom = Math.min(box.bottom - (uiStore.get().sheet?.cover ?? 0), vv ? vv.offsetTop + vv.height : box.bottom);
    const edge = Math.min(48, (bottom - box.top) / 4);
    const down = spot.top < box.top + edge || spot.top + spot.height > bottom - edge ? spot.top + spot.height / 2 - (box.top + bottom) / 2 : 0;
    const across = spot.left < box.left + 8 || spot.left + spot.width > box.right - 8 ? spot.left + spot.width / 2 - (box.left + box.right) / 2 : 0;
    if (down || across) el.scrollBy(across, down);
  }, [scrollTo, width, sizes]);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <ScanBanner />
      <div className="relative min-h-0 flex-1">
        <div
          ref={scroller}
          data-testid="viewport"
          tabIndex={0}
          aria-label="Document pages"
          className="desk thin-scroll absolute inset-0 overflow-auto overscroll-contain outline-none"
          // Text selected on the pages goes to the clipboard as composed characters, which is what other apps expect of Hindi and of accents.
          onCopy={(e) => {
            const picked = (e.target as Element).closest?.('input,textarea,select') ? '' : window.getSelection()?.toString() ?? '';
            if (!picked) return;
            e.clipboardData.setData('text/plain', picked.normalize('NFC').replace(/\n+$/, ''));
            e.preventDefault();
          }}
        >
          <div
            ref={inner}
            className="mx-auto flex w-max min-w-full flex-col items-center"
            style={{ gap: GAP, padding: `${desktop ? 28 : 12}px ${pad}px calc(var(--sheet-pad, 0px) + var(--kb, 0px) + 96px)` }}
          >
            {width > 0 && pages?.map((page, i) => (
              <PdfPageCanvas key={page.id} page={page} index={i} size={sizes[i]} scale={scale} observe={observe} />
            ))}
          </div>
        </div>
        <div role="group" aria-label="Zoom" hidden={cramped} className="floating absolute bottom-[calc(var(--sheet-pad,0px)+14px)] right-3 z-10 flex items-center rounded-xl shadow-float ring-1 ring-line/8 md:right-4">
          <IconButton icon={Minus} label="Zoom out" onClick={() => zoomAt(zoom / 1.25)} />
          <button type="button" className="h-11 w-14 rounded-lg text-center text-[13px] font-semibold tabular-nums text-fog-200 transition-colors hover:bg-line/6" title="Fit width" onClick={() => zoomAt(1)}>
            {Math.round(zoom * 100)}%
          </button>
          <IconButton icon={Plus} label="Zoom in" onClick={() => zoomAt(zoom * 1.25)} />
        </div>
      </div>
    </div>
  );
}
