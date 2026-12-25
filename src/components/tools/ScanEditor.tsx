import { useRef, useState } from 'react';
import { Check, RotateCw } from 'lucide-react';
import { renderScan, type ScanEdit, type ScanPage } from '../../core/cameraScanEngine';
import { normalizeRotation } from '../../core/coordinates';
import { dragCorner, FULL_CROP, turnCrop, type CropCorner } from '../../core/imageOps';
import { Button, cx, useObjectUrl } from '../ui';
import { useAsync } from '../hooks';

const CORNERS: { id: CropCorner; label: string; place: string }[] = [
  { id: 'tl', label: 'Top left corner', place: 'left-0 top-0 -translate-x-1/2 -translate-y-1/2 cursor-nwse-resize' },
  { id: 'tr', label: 'Top right corner', place: 'right-0 top-0 translate-x-1/2 -translate-y-1/2 cursor-nesw-resize' },
  { id: 'bl', label: 'Bottom left corner', place: 'bottom-0 left-0 -translate-x-1/2 translate-y-1/2 cursor-nesw-resize' },
  { id: 'br', label: 'Bottom right corner', place: 'bottom-0 right-0 translate-x-1/2 translate-y-1/2 cursor-nwse-resize' },
];
const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-0.02, 0], ArrowRight: [0.02, 0], ArrowUp: [0, -0.02], ArrowDown: [0, 0.02] };

export function ScanEditor({ page, onDone }: { page: ScanPage; onDone(edit: ScanEdit): void }) {
  const [{ turn, crop }, setEdit] = useState(page.edit);
  const frame = useRef<HTMLDivElement>(null);
  const upright = useAsync(() => renderScan(page.original, { filter: 'original', turn, crop: FULL_CROP }), [page, turn]);
  const url = useObjectUrl(upright);
  const pull = (corner: CropCorner, x: number, y: number) => setEdit((e) => ({ ...e, crop: dragCorner(e.crop, corner, x, y) }));
  return (
    <>
      <div className="flex h-[46dvh] items-center justify-center px-3 py-4">
        {url && (
          <div ref={frame} className="no-callout relative" data-testid="crop-frame">
            <img src={url} alt="Scan" draggable={false} className="block max-h-[42dvh] max-w-full" />
            <div className="pointer-events-none absolute inset-0 overflow-hidden">
              <div className="absolute shadow-[0_0_0_2000px_rgb(0_0_0/0.55)]" style={{ left: `${crop.x * 100}%`, top: `${crop.y * 100}%`, width: `${crop.w * 100}%`, height: `${crop.h * 100}%` }} />
            </div>
            <div className="pointer-events-none absolute outline-2 outline-red-line" style={{ left: `${crop.x * 100}%`, top: `${crop.y * 100}%`, width: `${crop.w * 100}%`, height: `${crop.h * 100}%` }}>
              {CORNERS.map(({ id, label, place }) => (
                <button key={id} type="button" aria-label={label} className={cx('pointer-events-auto absolute flex size-11 touch-none items-center justify-center', place)}
                  onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
                  onPointerMove={(e) => {
                    if (!e.currentTarget.hasPointerCapture(e.pointerId) || !frame.current) return;
                    const r = frame.current.getBoundingClientRect();
                    pull(id, (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
                  }}
                  onKeyDown={(e) => {
                    const step = ARROWS[e.key];
                    if (!step) return;
                    e.preventDefault();
                    pull(id, crop.x + (id[1] === 'r' ? crop.w : 0) + step[0], crop.y + (id[0] === 'b' ? crop.h : 0) + step[1]);
                  }}>
                  <span className="size-4 rounded-full border-2 border-white bg-red-line shadow" />
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
      <div className="grid grid-cols-3 gap-2">
        <Button icon={RotateCw} onClick={() => setEdit((e) => ({ ...e, turn: normalizeRotation(e.turn + 90), crop: turnCrop(e.crop) }))}>Turn</Button>
        <Button onClick={() => setEdit((e) => ({ ...e, crop: FULL_CROP }))}>Full page</Button>
        <Button tone="primary" icon={Check} onClick={() => onDone({ ...page.edit, turn, crop })}>Done</Button>
      </div>
    </>
  );
}
