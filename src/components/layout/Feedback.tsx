import { useEffect, useState } from 'react';
import { CircleAlert, CircleCheck, X } from 'lucide-react';
import { cancelJob, jobStore } from '../../workers/jobQueue';
import { useStore } from '../../store/createStore';
import { dismissToast, useUi } from '../../store/uiStore';
import { Button, cx, inputClass, Labeled, Modal } from '../ui';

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
            <>
              <div role="progressbar" aria-valuemin={0} aria-valuemax={job.total} aria-valuenow={job.done} aria-label={job.title} className="mt-3 h-1.5 overflow-hidden rounded-full bg-ink-700">
                <div className="h-full rounded-full bg-red-line transition-[width] duration-200" style={{ width: `${(job.done / job.total) * 100}%` }} />
              </div>
              <Button className="mt-4" wide onClick={cancelJob}>Cancel</Button>
            </>
          ) : (
            <span aria-hidden className="mt-3 block h-1.5 w-1.5 animate-ping rounded-full bg-red-line" />
          )}
        </div>
      )}
    </div>
  );
}

export function Toasts() {
  const toasts = useUi((s) => s.toasts);
  return (
    <div aria-live="polite" className="pointer-events-none fixed inset-x-0 top-[calc(env(safe-area-inset-top)+64px)] z-[70] flex flex-col items-center gap-2 px-4 md:bottom-6 md:top-auto">
      {toasts.map((t) => (
        <div key={t.id} role={t.tone === 'error' ? 'alert' : undefined} className="rise flex w-full max-w-md items-start gap-2.5 rounded-xl bg-ink-800 py-1 pl-4 pr-1 text-sm shadow-float ring-1 ring-line/10">
          {t.tone === 'error' && <CircleAlert size={18} className="mt-2.5 shrink-0 text-red-soft" aria-hidden />}
          {t.tone === 'success' && <CircleCheck size={18} className="mt-2.5 shrink-0 text-ok" aria-hidden />}
          <p className="min-w-0 flex-1 break-words py-2.5 leading-snug">{t.text}</p>
          <button type="button" aria-label="Dismiss" className="pointer-events-auto shrink-0 p-3 text-fog-400 hover:text-fog-100" onClick={() => dismissToast(t.id)}><X size={16} aria-hidden /></button>
        </div>
      ))}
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
