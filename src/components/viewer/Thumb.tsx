import { useEffect, useRef, useState } from 'react';
import { ImageOff } from 'lucide-react';
import type { PageDescriptor } from '../../types/pdf';
import { displaySize, pageRotation } from '../../core/coordinates';
import { renderPageBlob } from '../../core/pdfLoader';
import { useProfile } from '../hooks';

const cache = new Map<string, string>();
const CACHE_LIMIT = 240;
let lane: Promise<unknown> = Promise.resolve();

/** Thumbnails are small JPEGs, drawn strictly one after another. */
function thumbnail(page: PageDescriptor, width: number, wanted: () => boolean): Promise<string | null> {
  const key = `${page.sourceDocId}:${page.sourcePageIndex}:${pageRotation(page)}:${width}`;
  const hit = cache.get(key);
  if (hit) {
    // Used again: last in line to be dropped.
    cache.delete(key);
    cache.set(key, hit);
    return Promise.resolve(hit);
  }
  const job = lane.then(async () => {
    if (!wanted()) return null;
    const { w } = displaySize(page, pageRotation(page));
    const url = URL.createObjectURL(await renderPageBlob(page, width / w, 'image/jpeg', 0.75));
    cache.set(key, url);
    if (cache.size > CACHE_LIMIT) {
      const [oldKey, oldUrl] = cache.entries().next().value as [string, string];
      URL.revokeObjectURL(oldUrl);
      cache.delete(oldKey);
    }
    return url;
  });
  lane = job.catch(() => undefined);
  return job;
}

/** Page picture that exists only while it is near the screen. */
export function Thumb({ page }: { page: PageDescriptor }) {
  const { thumbnailWidthPx } = useProfile();
  const box = useRef<HTMLDivElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const { w, h } = displaySize(page, pageRotation(page));
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let near = false;
    let live = true;
    const io = new IntersectionObserver(([e]) => {
      near = e.isIntersecting;
      if (!near) return setUrl(null);
      void thumbnail(page, thumbnailWidthPx * Math.min(2, window.devicePixelRatio || 1), () => live && near).then((u) => live && near && u && setUrl(u), () => live && setFailed(true));
    }, { rootMargin: '150px' });
    io.observe(el);
    return () => {
      live = false;
      io.disconnect();
    };
  }, [page, thumbnailWidthPx]);
  return (
    <div className="flex aspect-[3/4] items-center justify-center">
      <div ref={box} className={`${failed ? 'flex items-center justify-center bg-paper text-ink-500' : 'page-skeleton'} overflow-hidden rounded-[2px] shadow-page`} style={{ aspectRatio: `${w} / ${h}`, ...(w / h > 0.75 ? { width: '100%' } : { height: '100%' }) }}>
        {url ? <img src={url} alt="" draggable={false} className="size-full" /> : failed && <ImageOff size={18} aria-label="This page could not be drawn" />}
      </div>
    </div>
  );
}
