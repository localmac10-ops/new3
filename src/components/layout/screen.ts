import { useSyncExternalStore } from 'react';

/**
 * A phone held sideways: too low for a sheet that rises from below, wide enough for a panel beside the page.
 * Wider screens get the desktop layout. A phone held upright never gets this wide, also not while its keyboard is open.
 */
const sideways = window.matchMedia('(min-width: 560px) and (max-width: 899.98px) and (max-height: 480px)');

export function useSideways(): boolean {
  return useSyncExternalStore(
    (fn) => {
      sideways.addEventListener('change', fn);
      return () => sideways.removeEventListener('change', fn);
    },
    () => sideways.matches,
  );
}

/** Height of the tool dock under the page on a phone held upright, without the system's own bar. */
export const DOCK_HEIGHT = 61;
