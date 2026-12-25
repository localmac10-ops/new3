import { createStore, useStore } from './createStore';
import { isNative, setBarIcons } from '../core/native';

export type Theme = 'dark' | 'light' | 'system';

/** Choices about the interface, kept between visits. */
export interface Prefs {
  theme: Theme;
  /** Live memory strip under the top bar. */
  hud: boolean;
  /** Page thumbnails beside the document on wide screens. */
  thumbnails: boolean;
}

const KEY = 'redline_prefs';
const DEFAULTS: Prefs = { theme: 'dark', hud: false, thumbnails: true };

function read(): Prefs {
  try {
    return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Prefs>) };
  } catch {
    return DEFAULTS; // storage blocked or damaged
  }
}

const prefsStore = createStore<Prefs>(read());
export const usePrefs = <R,>(select: (s: Prefs) => R): R => useStore(prefsStore, select);

export function setPrefs(patch: Partial<Prefs>): void {
  prefsStore.set(patch);
  try {
    localStorage.setItem(KEY, JSON.stringify(prefsStore.get()));
  } catch {
    // storage blocked: the choice lasts for this session only
  }
}

const BAR = { dark: '#0B0F17', light: '#FFFFFF' };

/** Keeps the theme on <html> and the browser's own bar in step with the choice and the system. */
export function startTheme(): void {
  const system = window.matchMedia('(prefers-color-scheme: light)');
  const apply = () => {
    const { theme } = prefsStore.get();
    const shown = theme === 'system' ? (system.matches ? 'light' : 'dark') : theme;
    document.documentElement.dataset.theme = shown;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', BAR[shown]);
    if (isNative()) setBarIcons(shown === 'light');
  };
  apply();
  prefsStore.subscribe(apply);
  system.addEventListener('change', apply);
}
