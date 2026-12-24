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

/** Publishes the on-screen keyboard height as --kb, so sheets and dialogs can sit above it. */
export function useKeyboardInset(): void {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () => {
      const hidden = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      // Small differences come from collapsing address bars, not from a keyboard.
      document.documentElement.style.setProperty('--kb', `${hidden > 80 && vv.scale === 1 ? hidden : 0}px`);
      if (hidden > 80) (document.activeElement as HTMLElement | null)?.scrollIntoView?.({ block: 'nearest' });
    };
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    return () => {
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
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
