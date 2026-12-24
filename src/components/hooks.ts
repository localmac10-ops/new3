import { useEffect, useState, useSyncExternalStore } from 'react';
import { getProfile, subscribeProfile } from '../core/deviceTier';
import type { HardwareProfile } from '../types/pdf';

export function useProfile(): HardwareProfile {
  return useSyncExternalStore(subscribeProfile, getProfile);
}

const wide = window.matchMedia('(min-width: 900px)');
export function useIsDesktop(): boolean {
  return useSyncExternalStore(
    (fn) => {
      wide.addEventListener('change', fn);
      return () => wide.removeEventListener('change', fn);
    },
    () => wide.matches,
  );
}

const TYPING = 'textarea,select,input:not([type=checkbox],[type=radio],[type=range],[type=color],[type=file])';
const touch = window.matchMedia('(pointer: coarse)');

/** Scrolls the field being typed in out from under the keyboard, and on the page also out from under the tool sheet. */
function revealActiveField(): void {
  const el = document.activeElement;
  if (!(el instanceof HTMLElement) || !el.matches(TYPING)) return;
  el.scrollIntoView({ block: 'nearest' });
  const view = el.closest('[data-testid="viewport"]');
  const vv = window.visualViewport;
  if (!view || !vv) return;
  const sheet = document.querySelector('[data-snap]')?.getBoundingClientRect().top ?? Infinity;
  const field = el.getBoundingClientRect();
  const top = Math.max(view.getBoundingClientRect().top, vv.offsetTop) + 12;
  const bottom = Math.min(vv.offsetTop + vv.height, sheet) - 12;
  if (field.top < top) view.scrollBy({ top: field.top - top });
  // A field taller than the free space shows its beginning.
  else if (field.bottom > bottom) view.scrollBy({ top: Math.min(field.bottom - bottom, field.top - top) });
}

/** Publishes the on-screen keyboard height as --kb, so sheets and dialogs can sit above it, and keeps the active field visible. */
export function useKeyboardInset(): void {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () => {
      const hidden = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      // Small differences come from collapsing address bars, not from a keyboard.
      document.documentElement.style.setProperty('--kb', `${hidden > 80 && vv.scale === 1 ? hidden : 0}px`);
    };
    // The keyboard opened or closed. Some browsers shrink the whole page for it, others only the visual viewport.
    const resized = () => {
      update();
      if (vv.scale === 1) revealActiveField();
    };
    // With the keyboard already open, moving to the next field resizes nothing.
    const focused = () => touch.matches && vv.scale === 1 && requestAnimationFrame(revealActiveField);
    vv.addEventListener('resize', resized);
    vv.addEventListener('scroll', update);
    document.addEventListener('focusin', focused);
    return () => {
      vv.removeEventListener('resize', resized);
      vv.removeEventListener('scroll', update);
      document.removeEventListener('focusin', focused);
    };
  }, []);
}

export function useAsync<T>(load: () => Promise<T>, deps: unknown[]): T | null {
  const [value, setValue] = useState<T | null>(null);
  useEffect(() => {
    let live = true;
    load().then((v) => live && setValue(v), () => live && setValue(null));
    return () => {
      live = false;
    };
    // The caller lists what `load` depends on.
  }, deps);
  return value;
}
