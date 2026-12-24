/** Releases the GPU/CPU backing store right away instead of waiting for garbage collection. */
export function disposeCanvas(canvas: HTMLCanvasElement | OffscreenCanvas | null): void {
  if (!canvas) return;
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  if (ctx) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }
  canvas.width = 1;
  canvas.height = 1;
  canvas.width = 0;
  canvas.height = 0;
}

export interface CancellableTask {
  cancel(): void;
}

export interface PoolEntry {
  canvas: HTMLCanvasElement | null;
  renderTask: CancellableTask | null;
  /** Asked at eviction time: is the page really on screen, not just inside the preload margin? */
  isOnScreen: () => boolean;
  lastVisible: number;
  onEvict: () => void;
}

export function isRenderCancelled(err: unknown): boolean {
  return (err as { name?: string } | null)?.name === 'RenderingCancelledException';
}

/** LRU of live page canvases. Pages on screen are never evicted. */
export class CanvasPool {
  private readonly pool = new Map<string, PoolEntry>();
  private clock = 0;

  constructor(private readonly maxLive: () => number) {}

  get size(): number {
    return this.pool.size;
  }

  get pixels(): number {
    let n = 0;
    for (const e of this.pool.values()) if (e.canvas) n += e.canvas.width * e.canvas.height;
    return n;
  }

  /** Claims a slot for a page and makes room by evicting others. */
  enter(key: string, isOnScreen: () => boolean, onEvict: () => void): PoolEntry {
    const entry = this.pool.get(key) ?? { canvas: null, renderTask: null, isOnScreen, lastVisible: 0, onEvict };
    entry.isOnScreen = isOnScreen;
    entry.lastVisible = ++this.clock;
    entry.onEvict = onEvict;
    this.pool.delete(key);
    this.pool.set(key, entry);
    this.trim(key);
    return entry;
  }

  get(key: string): PoolEntry | undefined {
    return this.pool.get(key);
  }

  /** Page left the observer zone: free it now. */
  leave(key: string): void {
    const entry = this.pool.get(key);
    if (!entry) return;
    this.evict(key, entry);
  }

  /** Swaps in a freshly rendered canvas and frees the one it replaces. */
  commit(key: string, canvas: HTMLCanvasElement): boolean {
    const entry = this.pool.get(key);
    if (!entry) return false;
    const old = entry.canvas;
    entry.canvas = canvas;
    entry.renderTask = null;
    if (old && old !== canvas) {
      old.remove();
      disposeCanvas(old);
    }
    return true;
  }

  trim(protect?: string): void {
    while (this.pool.size > this.maxLive()) {
      let victim: [string, PoolEntry] | null = null;
      for (const pair of this.pool) {
        if (pair[0] === protect || pair[1].isOnScreen()) continue;
        if (!victim || pair[1].lastVisible < victim[1].lastVisible) victim = pair;
      }
      if (!victim) return;
      this.evict(victim[0], victim[1]);
    }
  }

  clear(): void {
    for (const [key, entry] of [...this.pool]) this.evict(key, entry);
  }

  private evict(key: string, entry: PoolEntry): void {
    entry.renderTask?.cancel();
    this.pool.delete(key);
    entry.canvas?.remove();
    disposeCanvas(entry.canvas);
    entry.canvas = null;
    entry.onEvict();
  }
}
