import type { PdfRect } from '../../types/pdf';
import { CanvasPool } from '../../core/canvasPool';
import { getProfile, subscribeProfile } from '../../core/deviceTier';

/** The one pool of live page canvases. */
export const pagePool = new CanvasPool(() => getProfile().maxLiveCanvases);
subscribeProfile(() => pagePool.trim());

const strokes = new Set<() => void>();
/** Registers a way to drop a half-finished stroke or drag. */
export function onStrokeCancel(cancel: () => void): () => void {
  strokes.add(cancel);
  return () => strokes.delete(cancel);
}
export const cancelStrokes = () => strokes.forEach((cancel) => cancel());

/** Pages near the screen, so a page evicted inside the preload margin is redrawn when scrolled to. */
export const nearPages = new Map<string, { host: HTMLElement; ensure(): void }>();

export function isOnScreen(el: HTMLElement): boolean {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth;
}

/**
 * The page that fills most of what can be seen of the scroller: its box without the `covered` pixels
 * at the lower end, where the phone's tool sheet lies. -1 when nothing can be seen.
 */
export function mostVisiblePage(scroller: HTMLElement, covered = 0): number {
  const box = scroller.getBoundingClientRect();
  const bottom = box.bottom - covered;
  let best = -1;
  let most = 0;
  for (const node of scroller.querySelectorAll<HTMLElement>('[data-page-index]')) {
    const r = node.getBoundingClientRect();
    if (r.top >= bottom) break;
    const seen = Math.min(r.bottom, bottom) - Math.max(r.top, box.top);
    // Of two pages that show equally much, the earlier one counts.
    if (seen > most + 0.5) {
      most = seen;
      best = Number(node.dataset.pageIndex);
    }
  }
  return best;
}

/** Colours under a box of a drawn page. `box` is in display points. */
export function samplePage(pageId: string, box: PdfRect, pageWidth: number): { img: ImageData; box: PdfRect } | null {
  const canvas = pagePool.get(pageId)?.canvas;
  const ctx = canvas?.getContext('2d');
  if (!canvas || !ctx) return null;
  const k = canvas.width / pageWidth;
  const pad = 4;
  const x = Math.max(0, Math.floor(box.x * k) - pad);
  const y = Math.max(0, Math.floor(box.y * k) - pad);
  const w = Math.min(canvas.width - x, Math.ceil(box.width * k) + pad * 2);
  const h = Math.min(canvas.height - y, Math.ceil(box.height * k) + pad * 2);
  if (w <= 0 || h <= 0) return null;
  return { img: ctx.getImageData(x, y, w, h), box: { x: box.x * k - x, y: box.y * k - y, width: box.width * k, height: box.height * k } };
}
