import { createStore, useStore } from './createStore';
import { isNative } from '../core/native';

interface InstallPrompt extends Event {
  prompt(): Promise<void>;
}

interface PwaState {
  online: boolean;
  /** 'ready' once the whole app shell is cached. The Android app is ready from the start: every file is in its package. */
  shell: 'unsupported' | 'syncing' | 'ready';
  installPrompt: InstallPrompt | null;
}

export const pwaStore = createStore<PwaState>({
  online: navigator.onLine,
  shell: isNative() ? 'ready' : 'serviceWorker' in navigator ? 'syncing' : 'unsupported',
  installPrompt: null,
});
export const usePwa = <R,>(select: (s: PwaState) => R): R => useStore(pwaStore, select);

export const isStandalone = () =>
  window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;

export function pwaLabel(s: PwaState): string {
  if (!s.online) return 'Offline Mode';
  return s.shell === 'ready' ? 'Offline Ready' : s.shell === 'syncing' ? 'Syncing' : 'Online only';
}

/** Asks the service worker to store the newest release, then reports whether a whole release is on the device. */
async function warm(reg: ServiceWorkerRegistration): Promise<void> {
  const stored = await new Promise<boolean>((resolve) => {
    const ch = new MessageChannel();
    // Offline, or after an update that was cut short, the release stored before still starts: that counts as ready.
    ch.port1.onmessage = (e) => resolve(Boolean(e.data?.stored ?? e.data?.ok));
    if (reg.active) reg.active.postMessage('warm-shell', [ch.port2]);
    else resolve(false);
  });
  if (stored) pwaStore.set({ shell: 'ready' });
}

export async function installApp(): Promise<void> {
  const p = pwaStore.get().installPrompt;
  if (!p) return;
  pwaStore.set({ installPrompt: null });
  await p.prompt();
}

export function startPwa(): void {
  // The Android app carries every file in its package: nothing to install, no service worker.
  const native = isNative();
  if (!native) {
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      pwaStore.set({ installPrompt: e as InstallPrompt });
    });
    window.addEventListener('appinstalled', () => pwaStore.set({ installPrompt: null }));
  }
  window.addEventListener('offline', () => pwaStore.set({ online: false }));
  if (native || !('serviceWorker' in navigator)) {
    window.addEventListener('online', () => pwaStore.set({ online: true }));
    return;
  }
  const sync = () => navigator.serviceWorker.ready.then(warm);
  window.addEventListener('online', () => {
    pwaStore.set({ online: true });
    if (pwaStore.get().shell !== 'ready') void sync();
  });
  if (import.meta.env.PROD) {
    navigator.serviceWorker.register('/sw.js').then(sync, () => pwaStore.set({ shell: 'unsupported' }));
  } else pwaStore.set({ shell: 'unsupported' });
}
