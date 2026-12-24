import { createStore } from '../store/createStore';

export interface JobState {
  title: string;
  /** Finished steps. */
  done: number;
  total: number;
  detail: string;
}

export const jobStore = createStore<{ job: JobState | null }>({ job: null });

let tail: Promise<unknown> = Promise.resolve();
let controller: AbortController | null = null;

export const yieldToUi = () => new Promise<void>((r) => setTimeout(r, 16));
/** A worker died, almost always for lack of memory. Doing the same step again with fewer pixels may work. */
export class WorkerCrashed extends Error {}
export const isAbort = (e: unknown) => (e as { name?: string } | null)?.name === 'AbortError';

export function cancelJob(): void {
  controller?.abort(new DOMException('Cancelled', 'AbortError'));
}

export interface JobContext {
  signal: AbortSignal;
  detail(text: string): void;
  /** Runs `step` for each item, strictly one at a time, letting the UI breathe in between. */
  each<T, R>(items: T[], step: (item: T, index: number) => Promise<R>): Promise<R[]>;
}

/** Runs one heavy job at a time. Later calls wait their turn. */
export function runJob<R>(title: string, work: (ctx: JobContext) => Promise<R>): Promise<R> {
  const run = async () => {
    const own = new AbortController();
    controller = own;
    jobStore.set({ job: { title, done: 0, total: 0, detail: '' } });
    const patch = (p: Partial<JobState>) => {
      const job = jobStore.get().job;
      if (job) jobStore.set({ job: { ...job, ...p } });
    };
    try {
      await yieldToUi();
      return await work({
        signal: own.signal,
        detail: (detail) => patch({ detail }),
        async each(items, step) {
          const out = [];
          patch({ done: 0, total: items.length });
          for (let i = 0; i < items.length; i++) {
            own.signal.throwIfAborted();
            out.push(await step(items[i], i));
            patch({ done: i + 1 });
            await yieldToUi();
          }
          own.signal.throwIfAborted();
          return out;
        },
      });
    } finally {
      controller = null;
      jobStore.set({ job: null });
    }
  };
  const result = tail.then(run, run);
  tail = result.catch(() => undefined);
  return result;
}
