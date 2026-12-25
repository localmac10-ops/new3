export interface GestureHandlers {
  /** A second finger came down. Whatever the first one was drawing or dragging was an accident. */
  onPinchStart(centerX: number, centerY: number): void;
  /** Live preview while fingers move. `scale` is relative to the gesture start, the centre moves with the fingers. */
  onPinch(scale: number, centerX: number, centerY: number): void;
  onPinchEnd(scale: number, centerX: number, centerY: number): void;
  /** Two quick taps in one spot. Return true when it was used, to keep the browser from acting on it. */
  onDoubleTap(x: number, y: number, target: Element): boolean;
}

const TAP_MS = 250;
const TAP_SLOP = 10;
const DOUBLE_MS = 300;
const DOUBLE_SLOP = 30;

/** Two-finger pinch and pan, ctrl+wheel and double tap. One finger scrolls natively, or draws where a tool asks for it. */
export function attachGestures(el: HTMLElement, h: GestureHandlers): () => void {
  let startDist = 0;
  let last = { scale: 1, x: 0, y: 0 };
  let finger: { x: number; y: number; t: number } | null = null;
  let lastTap: { x: number; y: number; t: number } | null = null;

  const measure = (t: TouchList) => {
    const dx = t[0].clientX - t[1].clientX;
    const dy = t[0].clientY - t[1].clientY;
    return {
      dist: Math.hypot(dx, dy),
      x: (t[0].clientX + t[1].clientX) / 2,
      y: (t[0].clientY + t[1].clientY) / 2,
    };
  };
  /** While the first finger is already scrolling, the browser no longer lets go of the gesture and warns about trying. */
  const claim = (e: TouchEvent) => e.cancelable && e.preventDefault();
  const start = (e: TouchEvent) => {
    finger = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY, t: e.timeStamp } : null;
    if (e.touches.length !== 2) return;
    claim(e);
    const m = measure(e.touches);
    startDist = m.dist;
    last = { scale: 1, x: m.x, y: m.y };
    h.onPinchStart(m.x, m.y);
  };
  const move = (e: TouchEvent) => {
    if (e.touches.length !== 2 || startDist === 0) return;
    claim(e);
    const m = measure(e.touches);
    last = { scale: m.dist / startDist, x: m.x, y: m.y };
    h.onPinch(last.scale, last.x, last.y);
  };
  const tapped = (e: TouchEvent) => {
    const from = finger;
    finger = null;
    const p = e.changedTouches[0];
    if (!from || !p || e.timeStamp - from.t > TAP_MS || Math.hypot(p.clientX - from.x, p.clientY - from.y) > TAP_SLOP) return;
    const now = { x: p.clientX, y: p.clientY, t: e.timeStamp };
    const double = lastTap && now.t - lastTap.t < DOUBLE_MS && Math.hypot(now.x - lastTap.x, now.y - lastTap.y) < DOUBLE_SLOP;
    lastTap = double ? null : now;
    if (double && h.onDoubleTap(now.x, now.y, e.target as Element)) e.preventDefault();
  };
  const end = (e: TouchEvent) => {
    if (e.type === 'touchend') tapped(e);
    if (startDist === 0 || e.touches.length >= 2) return;
    startDist = 0;
    h.onPinchEnd(last.scale, last.x, last.y);
  };
  const wheel = (e: WheelEvent) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    h.onPinchStart(e.clientX, e.clientY);
    h.onPinchEnd(Math.exp(-e.deltaY * 0.0025), e.clientX, e.clientY);
  };

  el.addEventListener('touchstart', start, { passive: false });
  el.addEventListener('touchmove', move, { passive: false });
  el.addEventListener('touchend', end);
  el.addEventListener('touchcancel', end);
  el.addEventListener('wheel', wheel, { passive: false });
  return () => {
    el.removeEventListener('touchstart', start);
    el.removeEventListener('touchmove', move);
    el.removeEventListener('touchend', end);
    el.removeEventListener('touchcancel', end);
    el.removeEventListener('wheel', wheel);
  };
}
