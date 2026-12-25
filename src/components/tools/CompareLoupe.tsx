import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { ChevronsLeftRight } from 'lucide-react';
import { canvasToBlob, closePdfjs, openWithPdfjs, renderPage } from '../../core/pdfLoader';
import { disposeCanvas } from '../../core/canvasPool';
import { Hint, Segmented, useObjectUrl } from '../ui';

async function snapshot(bytes: Uint8Array, page: number): Promise<{ blob: Blob; ratio: number }> {
  const doc = await openWithPdfjs(bytes.slice());
  try {
    const p = await doc.getPage(Math.min(page + 1, doc.numPages));
    const { canvas } = await renderPage(p, { scale: 2, rotation: p.rotate, maxPixels: 3_500_000 });
    const ratio = canvas.width / canvas.height;
    try {
      return { blob: await canvasToBlob(canvas, 'image/png'), ratio };
    } finally {
      disposeCanvas(canvas);
    }
  } finally {
    await closePdfjs(doc);
  }
}

/** Real renders of both files. Dragging the line splits them, dragging the picture moves it. */
export function CompareLoupe({ before, after, page }: { before: Uint8Array; after: Uint8Array; page: number }) {
  const [shots, setShots] = useState<{ a: Blob; b: Blob; ratio: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const [split, setSplit] = useState(50);
  const [zoom, setZoom] = useState<'1' | '2' | '4'>('2');
  const [focus, setFocus] = useState({ x: 50, y: 20 });
  const pan = useRef<{ x: number; y: number; fx: number; fy: number } | null>(null);
  const a = useObjectUrl(shots?.a ?? null);
  const b = useObjectUrl(shots?.b ?? null);

  useEffect(() => {
    let live = true;
    setShots(null);
    (async () => {
      const first = await snapshot(before, page); // one after the other: half the peak memory
      const second = await snapshot(after, page);
      if (live) setShots({ a: first.blob, b: second.blob, ratio: first.ratio });
    })().catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [before, after, page]);

  if (failed) return <Hint>The comparison could not be drawn on this device.</Hint>;
  const layer = (url: string | null) => url && (
    <img src={url} alt="" draggable={false} className="absolute inset-0 size-full object-cover object-top"
      style={{ transform: `scale(${zoom})`, transformOrigin: `${focus.x}% ${focus.y}%` }} />
  );
  return (
    <div className="space-y-3">
      <div
        data-testid="loupe"
        className="no-callout relative aspect-[4/3] w-full cursor-grab touch-none overflow-hidden rounded-xl bg-paper"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          pan.current = { x: e.clientX, y: e.clientY, fx: focus.x, fy: focus.y };
        }}
        onPointerMove={(e) => {
          if (!pan.current) return;
          const r = e.currentTarget.getBoundingClientRect();
          const k = 100 / Math.max(1, Number(zoom) - 0.5);
          const lim = (v: number) => Math.min(100, Math.max(0, v));
          setFocus({ x: lim(pan.current.fx - ((e.clientX - pan.current.x) / r.width) * k), y: lim(pan.current.fy - ((e.clientY - pan.current.y) / r.height) * k) });
        }}
        onPointerUp={() => (pan.current = null)}
      >
        {!shots && <span className="absolute inset-0 flex items-center justify-center text-sm text-ink-500">Drawing both versions</span>}
        <div className="absolute inset-0">{layer(a)}</div>
        <div className="absolute inset-0" style={{ clipPath: `inset(0 0 0 ${split}%)` }}>{layer(b)}</div>
        {shots && (
          <>
            <span className="absolute left-2 top-2 rounded bg-ink-950/80 px-1.5 py-0.5 text-xs font-semibold">Before</span>
            <span className="absolute right-2 top-2 rounded bg-ink-950/80 px-1.5 py-0.5 text-xs font-semibold">After</span>
            <span
              data-testid="loupe-split"
              className="absolute inset-y-0 flex w-11 -translate-x-1/2 cursor-ew-resize touch-none items-center justify-center"
              style={{ left: `${split}%` }}
              onPointerDown={(e) => {
                e.stopPropagation();
                e.currentTarget.setPointerCapture(e.pointerId);
              }}
              onPointerMove={(e) => {
                if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
                e.stopPropagation();
                const r = (e.currentTarget.parentElement as HTMLElement).getBoundingClientRect();
                setSplit(Math.round(Math.min(100, Math.max(0, ((e.clientX - r.left) / r.width) * 100))));
              }}
            >
              <span className="absolute inset-y-0 w-0.5 bg-red-line" />
              <span className="relative flex size-8 items-center justify-center rounded-full bg-red-deep text-white shadow-float"><ChevronsLeftRight size={16} aria-hidden /></span>
            </span>
          </>
        )}
      </div>
      <input type="range" aria-label="Before and after split" min={0} max={100} value={split} onChange={(e) => setSplit(Number(e.target.value))} className="h-9 w-full" style={{ '--filled': `${split}%` } as CSSProperties} />
      <Segmented label="Magnification" value={zoom} onChange={setZoom} options={[{ value: '1', label: '1×' }, { value: '2', label: '2×' }, { value: '4', label: '4×' }]} />
    </div>
  );
}
