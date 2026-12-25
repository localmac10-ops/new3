import { useEffect, useRef, useState } from 'react';
import { Camera, Check, Flashlight, FlashlightOff, LoaderCircle, X } from 'lucide-react';
import { autoShot, HOLD_MS, type AutoStep } from '../../core/autoShot';
import { autoShotWanted, findPageLive, grabShot, hasTorch, rememberAutoShot, setTorch, type ScanPage, type Shot } from '../../core/cameraScanEngine';
import type { Quad } from '../../core/docDetect';
import { attempt } from '../../store/session';
import { toast } from '../../store/uiStore';
import { cx, useBackToClose } from '../ui';
import type { WaitingShot } from './ScanPageGrid';
import { ScanPageView } from './ScanPageView';

const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
/** How often the camera picture is searched for a sheet of paper. */
const LOOK_MS = 250;
/** One look without a sheet does not take the outline away: a hand passing over the page would make it blink. */
const MISSES_ALLOWED = 2;
/** An outline that took longer than this to arrive may no longer be where the sheet is. It cannot set off a shot. */
const FRESH_MS = 400;
/** Two presses this close together are one shot: nobody means to take the same picture twice in that time. */
const SHOT_GAP_MS = 400;
const SEARCHING: AutoStep = { state: 'search' };
const BADGE = 'absolute bottom-0.5 left-0.5 min-w-5 rounded bg-black/75 px-1 text-center text-xs font-semibold tabular-nums';

interface Outline { quad: Quad; w: number; h: number }

/**
 * The camera over the whole screen. Every page shot lands in the strip above the shutter at once, newest in view,
 * so the user sees that it was taken and can look at it or throw it out without leaving the camera.
 * A shot appears as the camera saw it and is replaced by the finished page a moment later.
 */
export function ScanCamera({ stream, pages, waiting, onShot, onRemove, onClose }: {
  stream: MediaStream;
  pages: ScanPage[];
  /** Shots whose page is still being made. */
  waiting: WaitingShot[];
  onShot(shot: Shot): Promise<void>;
  onRemove(page: ScanPage): void;
  onClose(): void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const flash = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLUListElement>(null);
  const shutter = useRef<HTMLButtonElement>(null);
  const ring = useRef<SVGCircleElement>(null);
  /** Right after a shot the shutter rests for a moment. */
  const [resting, setResting] = useState(false);
  const [viewing, setViewing] = useState<string | null>(null);
  const [outline, setOutline] = useState<Outline | null>(null);
  const [auto, setAuto] = useState(autoShotWanted);
  /** Where the automatic shot stands, as of the last look. */
  const [step, setStep] = useState(SEARCHING);
  const [canLight, setCanLight] = useState(() => hasTorch(stream));
  const [light, setLight] = useState(false);
  const count = pages.length + waiting.length;
  useBackToClose(true, onClose);

  const watch = useRef(autoShot());
  /** When the last shot was taken. A look that began before it shows the picture as it was, and is not for the automatic shot. */
  const shotAt = useRef(0);
  // What the looks, which run on their own clock, need to know as of now.
  const now = useRef({ auto, outline, shoot: () => {} });
  const show = (next: AutoStep) => setStep((old) => (old.state === next.state && (old.state !== 'holding' || next.state !== 'holding' || old.since === next.since) ? old : next));
  // The sheet the camera sees is outlined, so the user knows what the shot will be cropped to. With "Auto" on,
  // a sheet that holds still is shot. Nothing is looked for while a page is viewed large.
  const paused = viewing !== null;
  useEffect(() => {
    if (paused) return;
    const steady = watch.current;
    let live = true;
    let misses = 0;
    let timer = 0;
    const look = async () => {
      const v = video.current;
      let wait = LOOK_MS;
      if (v && !document.hidden) {
        const asked = performance.now();
        const quad = await findPageLive(v);
        if (!live) return;
        // Undefined: the look before this one is still on its way. That says nothing about the picture.
        if (quad !== undefined) {
          const at = performance.now();
          misses = quad ? 0 : misses + 1;
          // A sheet that lies still is found in the same place: nothing is drawn again for it.
          if (quad) setOutline((old) => (old && old.w === v.videoWidth && old.h === v.videoHeight && old.quad.every((p, i) => p.x === quad[i].x && p.y === quad[i].y) ? old : { quad, w: v.videoWidth, h: v.videoHeight }));
          else if (misses >= MISSES_ALLOWED) setOutline(null);
          if (asked >= shotAt.current) {
            // The sheet is followed with "Auto" off too, so a page shot by hand is known as shot when it goes on.
            const next = steady.see(quad, v.videoWidth, v.videoHeight, at, at - asked < FRESH_MS);
            if (now.current.auto) {
              if (next.state === 'shoot') now.current.shoot();
              else show(next);
              // The look that ends the wait comes when the wait is over, not a beat later.
              if (next.state === 'holding') wait = Math.max(30, Math.min(LOOK_MS, next.since + HOLD_MS - at));
            }
          }
        }
      }
      timer = window.setTimeout(() => void look(), wait);
    };
    void look();
    return () => {
      live = false;
      clearTimeout(timer);
      steady.pause();
      setStep(SEARCHING);
    };
  }, [paused]);
  // The ring around the shutter fills while the page holds still, and is gone the moment it moves.
  const holding = auto && step.state === 'holding' ? step.since : null;
  useEffect(() => {
    if (holding === null || calm.matches) return;
    const filling = ring.current?.animate([{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], { duration: HOLD_MS, fill: 'both' });
    return () => filling?.cancel();
  }, [holding]);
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
  }, [count]);

  const rest = useRef(0);
  useEffect(() => () => clearTimeout(rest.current), []);
  const shoot = () => {
    const v = video.current;
    if (!v || resting) return;
    void attempt(async () => {
      // The picture is taken here and now and shows in the strip at once. Making the page of it goes on behind.
      const shot = grabShot(v);
      setResting(true);
      rest.current = window.setTimeout(() => setResting(false), SHOT_GAP_MS);
      if (!calm.matches) flash.current?.animate([{ opacity: 0.8 }, { opacity: 0 }], { duration: 240, easing: 'ease-out' });
      // The sheet in view is taken, by hand or not: it is not shot a second time while it lies there.
      shotAt.current = performance.now();
      watch.current.took();
      if (auto && outline) show({ state: 'shot' });
      await onShot(shot);
    });
  };
  now.current = { auto, outline, shoot };

  const flipAuto = () => {
    rememberAutoShot(!auto);
    setAuto(!auto);
    // A sheet that lay still while the switch was off is not shot the instant it goes on: the wait starts now.
    watch.current.pause();
    setStep(SEARCHING);
  };
  const flipLight = () => {
    const on = !light;
    setTorch(stream, on).then(() => setLight(on), (err: unknown) => {
      console.warn(err);
      toast(on ? 'The torch could not be switched on. Find more light for the page instead.' : 'The torch could not be switched off. Close the camera to put it out.', 'error');
    });
  };
  const words = !auto ? (outline ? 'Page found. The shot is cropped to it.' : '')
    : step.state === 'holding' ? 'Hold still…'
      : step.state === 'shot' ? 'Page shot. Now the next page.'
        : outline ? 'Page found. Hold the phone still.' : 'Show the whole page to the camera.';

  return (
    <>
      <div
        ref={root} role="dialog" aria-modal="true" aria-label="Camera" tabIndex={-1} onKeyDown={keepFocus} inert={viewing !== null}
        className="fixed inset-0 z-50 flex flex-col bg-black pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] pt-[env(safe-area-inset-top)] text-white outline-none [@media(orientation:landscape)_and_(max-height:480px)]:flex-row"
      >
        <div className="relative min-h-0 min-w-0 flex-1">
          {/* Some phones only say that the camera has a light once the picture runs. */}
          <video ref={video} playsInline muted aria-label="Camera picture" className="absolute inset-0 size-full object-contain" onPlaying={() => setCanLight(hasTorch(stream))} />
          {outline && (
            // Same box and same fitting as the video, so the corners land on the picture whatever its shape.
            <svg aria-hidden data-testid="page-outline" viewBox={`0 0 ${outline.w} ${outline.h}`} preserveAspectRatio="xMidYMid meet" className="pointer-events-none absolute inset-0 size-full">
              <polygon
                points={outline.quad.map((p) => `${(p.x * outline.w).toFixed(1)},${(p.y * outline.h).toFixed(1)}`).join(' ')}
                vectorEffect="non-scaling-stroke" strokeWidth={3} strokeLinejoin="round" className="fill-red-line/15 stroke-red-line"
              />
            </svg>
          )}
          <div ref={flash} aria-hidden data-testid="camera-flash" className="pointer-events-none absolute inset-0 bg-white opacity-0" />
          <div className="absolute inset-x-3 top-3 flex items-start justify-between gap-3">
            <button type="button" role="switch" aria-checked={auto} aria-label="Auto shot" onClick={flipAuto}
              className="inline-flex min-h-11 items-center gap-2 rounded-full bg-black/65 px-4 text-sm font-semibold text-white ring-1 ring-inset ring-white/35 transition-colors hover:bg-black/80">
              <span aria-hidden className={cx('size-2.5 rounded-full transition-colors', auto ? 'bg-ok' : 'bg-white/35')} />
              {auto ? 'Auto on' : 'Auto off'}
            </button>
            {canLight && (
              <button type="button" aria-pressed={light} aria-label="Torch" onClick={flipLight}
                className={cx('flex size-11 items-center justify-center rounded-full ring-1 ring-inset transition-colors', light ? 'bg-white text-black ring-white' : 'bg-black/65 text-white ring-white/35 hover:bg-black/80')}>
                {light ? <Flashlight size={19} aria-hidden /> : <FlashlightOff size={19} aria-hidden />}
              </button>
            )}
          </div>
        </div>
        <div className="mx-auto flex w-full max-w-2xl shrink-0 flex-col [@media(orientation:landscape)_and_(max-height:480px)]:w-72 [@media(orientation:landscape)_and_(max-height:480px)]:justify-end">
          {/* What the camera is doing, in words. The line keeps its height when it has nothing to say. */}
          <p aria-live="polite" data-testid="camera-words" className="flex min-h-8 items-center justify-center px-4 text-center text-[13px] font-medium text-white/90">{words}</p>
          <ul ref={strip} aria-label="Pages shot" data-testid="camera-strip" className="flex h-[76px] items-center gap-2 overflow-x-auto overflow-y-hidden px-4 [scrollbar-width:none]">
            {pages.map((p, i) => (
              <li key={p.id} className="shrink-0">
                <button type="button" aria-label={`View scan ${i + 1}`} className="relative block h-16 w-12 overflow-hidden rounded-md bg-white/10 ring-1 ring-white/35" onClick={() => setViewing(p.id)}>
                  <img src={p.url} alt="" draggable={false} className="size-full object-cover" />
                  <span aria-hidden className={BADGE}>{i + 1}</span>
                </button>
              </li>
            ))}
            {/* A shot shows the moment it is taken. It cannot be opened until its page is made. */}
            {waiting.map((shot, i) => (
              <li key={shot.id} data-testid="camera-waiting" className="rise relative h-16 w-12 shrink-0 overflow-hidden rounded-md bg-white/10 ring-1 ring-white/35">
                <img src={shot.thumb} alt="" draggable={false} className="size-full object-cover opacity-60" />
                <span className="absolute inset-0 flex items-center justify-center"><LoaderCircle size={18} className="animate-spin" aria-hidden /></span>
                <span aria-hidden className={BADGE}>{pages.length + i + 1}</span>
                <span className="sr-only">Page {pages.length + i + 1} is being prepared.</span>
              </li>
            ))}
            {count === 0 && (
              <li className="flex flex-1 items-center justify-center gap-2 text-[13px] text-white/75"><Camera size={15} aria-hidden />Pages you shoot appear here</li>
            )}
          </ul>
          <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-2">
            <span aria-live="polite" className="whitespace-nowrap text-sm font-medium tabular-nums text-white/85">{count} page{count === 1 ? '' : 's'}</span>
            <span className="relative flex">
              <button ref={shutter} type="button" aria-label="Capture page" aria-disabled={resting}
                className={cx('size-[68px] rounded-full border-4 border-white bg-red-line ring-4 ring-white/15 transition-transform active:scale-90', resting && 'opacity-50')}
                onClick={shoot} />
              {/* Fills while the page holds still. Full: the camera shoots. */}
              {holding !== null && (
                <svg aria-hidden data-testid="auto-ring" viewBox="0 0 84 84" className="pointer-events-none absolute -inset-2 size-[84px] -rotate-90">
                  <circle ref={ring} cx="42" cy="42" r="39.5" fill="none" strokeWidth="5" strokeLinecap="round" pathLength={1} strokeDasharray="1" className="stroke-ok" />
                </svg>
              )}
            </span>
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
