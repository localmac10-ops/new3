import { useEffect, useRef, useState } from 'react';
import { Camera, Check, X } from 'lucide-react';
import { captureFrame, findPageLive, type ScanPage } from '../../core/cameraScanEngine';
import type { Quad } from '../../core/docDetect';
import { attempt } from '../../store/session';
import { cx, useBackToClose } from '../ui';
import { ScanPageView } from './ScanPageView';

const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
/** How often the camera picture is searched for a sheet of paper. */
const LOOK_MS = 250;
/** One look without a sheet does not take the outline away: a hand passing over the page would make it blink. */
const MISSES_ALLOWED = 2;

interface Outline { quad: Quad; w: number; h: number }

/**
 * The camera over the whole screen. Every page shot lands in the strip above the shutter, newest in view,
 * so the user sees that it was taken and can look at it or throw it out without leaving the camera.
 */
export function ScanCamera({ stream, pages, onShot, onRemove, onClose }: {
  stream: MediaStream;
  pages: ScanPage[];
  onShot(b: Blob): Promise<void>;
  onRemove(page: ScanPage): void;
  onClose(): void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const flash = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLUListElement>(null);
  const shutter = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [viewing, setViewing] = useState<string | null>(null);
  const [outline, setOutline] = useState<Outline | null>(null);
  const count = pages.length;
  useBackToClose(true, onClose);
  // The sheet the camera sees is outlined, so the user knows what the shot will be cropped to.
  // Paused while a shot is being prepared (the image worker is busy with it) and while a page is looked at.
  const paused = busy || viewing !== null;
  useEffect(() => {
    if (paused) return;
    let live = true;
    let misses = 0;
    let timer = 0;
    const look = async () => {
      const v = video.current;
      if (v && !document.hidden) {
        const quad = await findPageLive(v);
        if (!live) return;
        misses = quad ? 0 : misses + 1;
        if (quad) setOutline({ quad, w: v.videoWidth, h: v.videoHeight });
        else if (misses >= MISSES_ALLOWED) setOutline(null);
      }
      timer = window.setTimeout(() => void look(), LOOK_MS);
    };
    void look();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [paused]);
  useEffect(() => {
    const v = video.current;
    if (v) {
      v.srcObject = stream;
      void v.play().catch(() => undefined);
    }
    // The picture is let go of here; the camera is switched off by whoever opened it. Switched off here, it would be dead after the trial run React's strict mode gives every effect.
    return () => {
      if (v) v.srcObject = null;
    };
  }, [stream]);

  // The camera is its own screen: focus comes in, stays in, and goes back to where it was.
  // It starts on the shutter, so Space or Enter shoots straight away.
  const latestClose = useRef(onClose);
  latestClose.current = onClose;
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    shutter.current?.focus();
    const onEscape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || [...document.querySelectorAll('[role="dialog"]')].at(-1) !== root.current) return;
      e.stopPropagation();
      latestClose.current();
    };
    document.addEventListener('keydown', onEscape);
    return () => {
      document.removeEventListener('keydown', onEscape);
      before?.focus();
    };
  }, []);
  // Back from a page whose thumbnail is gone: focus would be left on nothing.
  useEffect(() => {
    if (viewing === null && !root.current?.contains(document.activeElement)) shutter.current?.focus();
  }, [viewing]);
  const keepFocus = (e: React.KeyboardEvent) => {
    if (e.key !== 'Tab' || !root.current) return;
    const items = [...root.current.querySelectorAll<HTMLElement>('button:not(:disabled)')];
    const [first, last] = [items[0], items[items.length - 1]];
    const at = document.activeElement;
    if (e.shiftKey && (at === first || at === root.current)) {
      e.preventDefault();
      last?.focus();
    } else if (!e.shiftKey && at === last) {
      e.preventDefault();
      first?.focus();
    }
  };

  // The newest page, or the one still being prepared, is always in view.
  useEffect(() => {
    const s = strip.current;
    s?.scrollTo({ left: s.scrollWidth, behavior: calm.matches ? 'auto' : 'smooth' });
  }, [count, busy]);

  const shoot = () => {
    const v = video.current;
    if (!v || busy) return;
    setBusy(true);
    const shot = captureFrame(v);
    if (v.videoWidth && !calm.matches) flash.current?.animate([{ opacity: 0.8 }, { opacity: 0 }], { duration: 240, easing: 'ease-out' });
    void attempt(async () => onShot(await shot)).finally(() => setBusy(false));
  };

  return (
    <>
      <div
        ref={root} role="dialog" aria-modal="true" aria-label="Camera" tabIndex={-1} onKeyDown={keepFocus} inert={viewing !== null}
        className="fixed inset-0 z-50 flex flex-col bg-black pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] pt-[env(safe-area-inset-top)] text-white outline-none [@media(orientation:landscape)_and_(max-height:480px)]:flex-row"
      >
        <div className="relative min-h-0 min-w-0 flex-1">
          <video ref={video} playsInline muted aria-label="Camera picture" className="absolute inset-0 size-full object-contain" />
          {outline && (
            // Same box and same fitting as the video, so the corners land on the picture whatever its shape.
            <svg aria-hidden data-testid="page-outline" viewBox={`0 0 ${outline.w} ${outline.h}`} preserveAspectRatio="xMidYMid meet" className="pointer-events-none absolute inset-0 size-full">
              <polygon
                points={outline.quad.map((p) => `${(p.x * outline.w).toFixed(1)},${(p.y * outline.h).toFixed(1)}`).join(' ')}
                vectorEffect="non-scaling-stroke" strokeWidth={3} strokeLinejoin="round" className="fill-red-line/15 stroke-red-line"
              />
            </svg>
          )}
          {outline && (
            <p className="pointer-events-none absolute inset-x-0 top-3 flex justify-center">
              <span className="rounded-full bg-black/70 px-3 py-1 text-[13px] font-medium text-white">Page found. The shot is cropped to it.</span>
            </p>
          )}
          <div ref={flash} aria-hidden className="pointer-events-none absolute inset-0 bg-white opacity-0" />
        </div>
        <div className="mx-auto flex w-full max-w-2xl shrink-0 flex-col [@media(orientation:landscape)_and_(max-height:480px)]:w-72 [@media(orientation:landscape)_and_(max-height:480px)]:justify-end">
          <ul ref={strip} aria-label="Pages shot" data-testid="camera-strip" className="flex h-[76px] items-center gap-2 overflow-x-auto overflow-y-hidden px-4 [scrollbar-width:none]">
            {pages.map((p, i) => (
              <li key={p.id} className="rise shrink-0">
                <button type="button" aria-label={`View scan ${i + 1}`} className="relative block h-16 w-12 overflow-hidden rounded-md bg-white/10 ring-1 ring-white/35" onClick={() => setViewing(p.id)}>
                  <img src={p.url} alt="" draggable={false} className="size-full object-cover" />
                  <span aria-hidden className="absolute bottom-0.5 left-0.5 min-w-5 rounded bg-black/75 px-1 text-center text-xs font-semibold tabular-nums">{i + 1}</span>
                </button>
              </li>
            ))}
            {busy && <li aria-hidden className="h-16 w-12 shrink-0 animate-pulse rounded-md bg-white/20 ring-1 ring-white/35" />}
            {count === 0 && !busy && (
              <li className="flex flex-1 items-center justify-center gap-2 text-[13px] text-white/75"><Camera size={15} aria-hidden />Pages you shoot appear here</li>
            )}
          </ul>
          <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-2">
            <span aria-live="polite" className="whitespace-nowrap text-sm font-medium tabular-nums text-white/85">{count} page{count === 1 ? '' : 's'}</span>
            <button ref={shutter} type="button" aria-label="Capture page" aria-disabled={busy}
              className={cx('size-[68px] rounded-full border-4 border-white bg-red-line ring-4 ring-white/15 transition-transform active:scale-90', busy && 'opacity-50')}
              onClick={shoot} />
            <span className="flex justify-end">
              <button type="button" onClick={onClose}
                className={cx('inline-flex min-h-11 items-center gap-1.5 rounded-full px-4 text-sm font-semibold transition-colors', count ? 'bg-white text-black hover:bg-white/85' : 'text-white ring-1 ring-inset ring-white/40 hover:bg-white/10')}>
                {count ? <Check size={17} strokeWidth={2.4} aria-hidden /> : <X size={17} aria-hidden />}
                {count ? 'Done' : 'Close'}
              </button>
            </span>
          </div>
        </div>
      </div>
      {viewing && (
        <ScanPageView pages={pages} id={viewing} onShow={setViewing} onRemove={onRemove} onClose={() => setViewing(null)}
          next={{ label: 'Back to camera', icon: Camera, run: () => setViewing(null) }} />
      )}
    </>
  );
}
