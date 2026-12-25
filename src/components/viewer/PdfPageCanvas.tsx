import { memo, useCallback, useEffect, useRef, useState } from 'react';
import type { PageDescriptor } from '../../types/pdf';
import { pageRotation } from '../../core/coordinates';
import { disposeCanvas, isRenderCancelled } from '../../core/canvasPool';
import { getPdfPage, startRender } from '../../core/pdfLoader';
import { isOnScreen, nearPages, pagePool } from './viewport';
import { useProfile } from '../hooks';
import { PageOverlay } from './PageOverlay';
import { FormLayer } from './FormLayer';
import { FindLayer } from './FindLayer';
import { TextLayer } from './TextLayer';
import { useUi } from '../../store/uiStore';
import { Button } from '../ui';

interface Props {
  page: PageDescriptor;
  index: number;
  size: { w: number; h: number };
  /** CSS pixels per point. */
  scale: number;
  observe(el: Element, cb: (near: boolean) => void): () => void;
}

export const PdfPageCanvas = memo(function PdfPageCanvas({ page, index, size, scale, observe }: Props) {
  const frame = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { maxViewportDpr } = useProfile();
  // Text can be selected while reading. With a tool open, presses on the page are the tool's.
  const reading = useUi((s) => s.tool === 'select');
  const rotation = pageRotation(page);
  const w = size.w * scale;
  const h = size.h * scale;

  useEffect(() => (frame.current ? observe(frame.current, setNear) : undefined), [observe]);

  const draw = useCallback(async () => {
    const box = frame.current;
    if (!box) return;
    pagePool.get(page.id)?.renderTask?.cancel();
    const entry = pagePool.enter(page.id, () => isOnScreen(box), () => undefined);
    try {
      setError(null);
      const pdfPage = await getPdfPage(page);
      if (pagePool.get(page.id) !== entry) return; // evicted while loading
      const job = startRender(pdfPage, { scale: scale * maxViewportDpr, rotation, hideForms: true });
      entry.renderTask = job;
      try {
        await job.promise;
      } catch (err) {
        disposeCanvas(job.canvas);
        throw err;
      }
      if (pagePool.get(page.id) !== entry || entry.renderTask !== job) return disposeCanvas(job.canvas);
      job.canvas.className = 'absolute inset-0 size-full';
      job.canvas.setAttribute('aria-hidden', 'true');
      host.current?.append(job.canvas);
      pagePool.commit(page.id, job.canvas);
      box.dataset.rendered = 'true';
      pdfPage.cleanup();
    } catch (err) {
      if (!isRenderCancelled(err)) setError((err as Error).message);
    }
  }, [page, scale, rotation, maxViewportDpr]);

  useEffect(() => {
    if (!near || !frame.current) return;
    void draw();
    nearPages.set(page.id, {
      host: frame.current,
      ensure: () => {
        const e = pagePool.get(page.id);
        if (!e?.canvas && !e?.renderTask) void draw();
      },
    });
    return () => void nearPages.delete(page.id);
  }, [near, draw, page.id]);
  useEffect(() => {
    if (!near) {
      pagePool.leave(page.id);
      delete frame.current?.dataset.rendered;
    }
  }, [near, page.id]);
  useEffect(() => () => pagePool.leave(page.id), [page.id]);

  return (
    <div
      ref={frame}
      data-page-index={index}
      role="group"
      aria-roledescription="page"
      aria-label={`Page ${index + 1}`}
      className="page-skeleton relative isolate shrink-0 rounded-[2px] shadow-page"
      style={{ width: w, height: h, scrollMarginTop: 12 }}
    >
      <div ref={host} className="absolute inset-0 overflow-hidden rounded-[2px]" />
      {near && !error && reading && <TextLayer page={page} index={index} size={size} scale={scale} />}
      {near && !error && <FormLayer page={page} scale={scale} />}
      {near && <PageOverlay page={page} index={index} size={size} scale={scale} />}
      {near && <FindLayer page={page} size={size} scale={scale} />}
      {error && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center text-sm text-ink-800">
          <p>This page could not be drawn. {error}</p>
          <Button onClick={() => void draw()}>Try again</Button>
        </div>
      )}
    </div>
  );
});
