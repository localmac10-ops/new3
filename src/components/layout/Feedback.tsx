import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { CircleAlert, CircleCheck, X } from 'lucide-react';
import { cancelJob, jobStore } from '../../workers/jobQueue';
import { useStore } from '../../store/createStore';
import { dismissToast, useUi, type Toast } from '../../store/uiStore';
import { useIsDesktop } from '../hooks';
import { Button, cx, inputClass, Labeled, Modal } from '../ui';
import { DOCK_HEIGHT, useSideways } from './screen';

/** Blocks edits while a job runs. The card waits a moment, so quick jobs do not flash. */
export function JobOverlay() {
  const job = useStore(jobStore, (s) => s.job);
  const asking = useUi((s) => s.password !== null);
  const [late, setLate] = useState(false);
  const busy = job !== null;
  useEffect(() => {
    if (!busy) return setLate(false);
    const t = setTimeout(() => setLate(true), 250);
    return () => clearTimeout(t);
  }, [busy]);
  if (!job || asking) return null;
  return (
    <div className={cx('fixed inset-0 z-[60] flex items-end justify-center p-4 pb-24 md:items-center md:pb-4', late && 'bg-black/50')}>
      {late && (
        <div role="status" data-testid="job" className="rise w-full max-w-sm rounded-2xl bg-ink-850 p-5 shadow-float ring-1 ring-line/10">
          <div className="flex items-baseline justify-between gap-4">
            <p className="font-semibold">{job.title}</p>
            {job.total > 1 && <p className="text-[13px] tabular-nums text-fog-400">{job.done} of {job.total}</p>}
          </div>
          <p className="mt-1 min-h-5 truncate text-[13px] text-fog-400">{job.detail}</p>
          {job.total > 1 ? (
            <div role="progressbar" aria-valuemin={0} aria-valuemax={job.total} aria-valuenow={job.done} aria-label={job.title} className="mt-3 h-1.5 overflow-hidden rounded-full bg-ink-700">
              <div className="h-full rounded-full bg-red-line transition-[width] duration-200" style={{ width: `${(job.done / job.total) * 100}%` }} />
            </div>
          ) : (
            <span aria-hidden className="mt-3 block h-1.5 w-1.5 animate-ping rounded-full bg-red-line" />
          )}
          {job.total > 0 && <Button className="mt-4" wide onClick={cancelJob}>Cancel</Button>}
        </div>
      )}
    </div>
  );
}

/**
 * Notices lie over the page, never over the controls being used:
 * upright phone: under the top bar, or above the dock while the tool sheet reaches up to the top bar.
 * Phone held sideways: over the page, not over the panel beside it. Desktop: at the lower edge.
 */
export function Toasts() {
  const toasts = useUi((s) => s.toasts);
  const sheet = useUi((s) => s.sheet);
  const dialog = useUi((s) => s.modal !== null);
  const desktop = useIsDesktop();
  const sideways = useSideways();
  const low = !desktop && !sideways && !dialog && sheet !== null && sheet.cover > 0 && sheet.room < 150;
  const place: CSSProperties = desktop
    ? { bottom: 24 }
    : low
      ? { bottom: `calc(env(safe-area-inset-bottom) + ${DOCK_HEIGHT + 10}px)` }
      : { top: 'calc(env(safe-area-inset-top) + 64px + var(--find-h, 0px))', ...(sideways && { left: 'calc(env(safe-area-inset-left) + 4rem)', right: `calc(env(safe-area-inset-right) + ${sheet?.beside ?? 0}px)` }) };
  return (
    <div aria-live="polite" data-testid="toasts" className="pointer-events-none fixed inset-x-0 z-[70] flex flex-col items-center gap-2 px-4" style={place}>
      {toasts.map((t) => <Notice key={t.id} toast={t} />)}
    </div>
  );
}

/**
 * One notice. The cross puts it away for every pointer and for keys.
 * An error also goes with a tap or a sideways swipe of a finger. Other notices let the touch through:
 * they come up while work goes on ("Signature saved"), and the next tap is meant for the page under them.
 */
function Notice({ toast: t }: { toast: Toast }) {
  const [dx, setDx] = useState(0);
  const from = useRef<number | null>(null);
  const end = (e: React.PointerEvent) => {
    if (from.current === null) return;
    const moved = e.clientX - from.current;
    from.current = null;
    if (Math.abs(moved) < 8 || Math.abs(moved) > 64) dismissToast(t.id);
    else setDx(0);
  };
  return (
    <div
      role={t.tone === 'error' ? 'alert' : undefined}
      data-testid="toast"
      // A mouse passes through to the page, as before.
      className={cx('rise no-callout flex w-full max-w-md touch-pan-y items-start gap-2.5 rounded-xl bg-ink-800 py-1 pl-4 pr-1 text-sm shadow-float ring-1 ring-line/10', t.tone === 'error' && '[@media(pointer:coarse)]:pointer-events-auto')}
      style={dx ? { transform: `translateX(${dx}px)`, opacity: 1 - Math.min(0.7, Math.abs(dx) / 180) } : undefined}
      onPointerDown={(e) => {
        if (e.pointerType === 'mouse' || (e.target as HTMLElement).closest('button')) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        from.current = e.clientX;
      }}
      onPointerMove={(e) => from.current !== null && setDx(e.clientX - from.current)}
      onPointerUp={end}
      onPointerCancel={() => {
        from.current = null;
        setDx(0);
      }}
    >
      {t.tone === 'error' && <CircleAlert size={18} className="mt-2.5 shrink-0 text-red-soft" aria-hidden />}
      {t.tone === 'success' && <CircleCheck size={18} className="mt-2.5 shrink-0 text-ok" aria-hidden />}
      <p className="min-w-0 flex-1 break-words py-2.5 leading-snug">
        {t.text}
        {t.count > 1 && <span data-testid="toast-count" className="ml-2 inline-block rounded-full bg-ink-600 px-1.5 text-xs font-semibold tabular-nums text-fog-100" aria-label={`${t.count} times`}>×{t.count}</span>}
      </p>
      <button type="button" aria-label="Dismiss" className="pointer-events-auto inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-fog-300 hover:bg-line/6 hover:text-fog-100" onClick={() => dismissToast(t.id)}><X size={17} aria-hidden /></button>
    </div>
  );
}

export function PasswordDialog() {
  const ask = useUi((s) => s.password);
  const [pw, setPw] = useState('');
  useEffect(() => setPw(''), [ask]);
  if (!ask) return null;
  return (
    <Modal title="Password needed" onClose={() => ask.answer(null)}>
      <form className="space-y-4" onSubmit={(e) => {
        e.preventDefault();
        ask.answer(pw);
      }}>
        <p className="text-sm text-fog-300"><b className="break-all text-fog-100">{ask.name}</b> is locked. The password is checked on this device and not kept.</p>
        <Labeled label="Password">
          <input autoFocus type="password" autoComplete="off" className={inputClass} value={pw} onChange={(e) => setPw(e.target.value)} />
        </Labeled>
        {ask.retry && <p role="alert" className="text-[13px] text-red-soft">That password did not work. Try again.</p>}
        <Button type="submit" tone="primary" wide disabled={!pw}>Unlock</Button>
      </form>
    </Modal>
  );
}
