export interface PinchHandlers {
  /** Live preview while fingers move. `scale` is relative to the gesture start. */
  onPinch(scale: number, centerX: number, centerY: number): void;
  onPinchEnd(scale: number, centerX: number, centerY: number): void;
}

/** Two-finger pinch and ctrl+wheel zoom. One-finger scrolling stays native. */
export function attachPinch(el: HTMLElement, h: PinchHandlers): () => void {
  let startDist = 0;
  let last = { scale: 1, x: 0, y: 0 };

  const measure = (t: TouchList) => {
    const dx = t[0].clientX - t[1].clientX;
    const dy = t[0].clientY - t[1].clientY;
    return {
      dist: Math.hypot(dx, dy),
      x: (t[0].clientX + t[1].clientX) / 2,
      y: (t[0].clientY + t[1].clientY) / 2,
    };
  };
  const start = (e: TouchEvent) => {
    if (e.touches.length !== 2) return;
    e.preventDefault();
    const m = measure(e.touches);
    startDist = m.dist;
    last = { scale: 1, x: m.x, y: m.y };
  };
  const move = (e: TouchEvent) => {
    if (e.touches.length !== 2 || startDist === 0) return;
    e.preventDefault();
    const m = measure(e.touches);
    last = { scale: m.dist / startDist, x: m.x, y: m.y };
    h.onPinch(last.scale, last.x, last.y);
  };
  const end = (e: TouchEvent) => {
    if (startDist === 0 || e.touches.length >= 2) return;
    startDist = 0;
    h.onPinchEnd(last.scale, last.x, last.y);
  };
  const wheel = (e: WheelEvent) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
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
