import { useRef, useState } from 'react';
import { Check, Maximize2, RotateCw, ScanLine } from 'lucide-react';
import { detectPage, renderScan, type ScanEdit, type ScanPage } from '../../core/cameraScanEngine';
import { normalizeRotation } from '../../core/coordinates';
import { FULL_QUAD, moveCorner, turnQuad } from '../../core/docDetect';
import { attempt } from '../../store/session';
import { toast } from '../../store/uiStore';
import { Button, useObjectUrl } from '../ui';
import { useAsync } from '../hooks';

/** In the order of a page's corners: clockwise from the top left. */
const CORNERS = ['Top left corner', 'Top right corner', 'Bottom right corner', 'Bottom left corner'];
const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

/** Four corners to drag onto the corners of the page. What lies between them is pulled straight. */
export function ScanEditor({ page, onDone }: { page: ScanPage; onDone(edit: ScanEdit): Promise<unknown> }) {
  const [{ turn, quad }, setEdit] = useState(page.edit);
  const [looking, setLooking] = useState(false);
  /** Straightening takes a moment on a phone. A second tap on Done must not do it all again. */
  const [saving, setSaving] = useState(false);
  const frame = useRef<HTMLDivElement>(null);
  /** Where in the handle the finger landed, so the corner does not jump under it. */
  const grip = useRef({ x: 0, y: 0 });
  const upright = useAsync(() => renderScan(page.original, { filter: 'original', turn, quad: FULL_QUAD }), [page, turn]);
  const url = useObjectUrl(upright);
  const pull = (corner: number, x: number, y: number) => setEdit((e) => ({ ...e, quad: moveCorner(e.quad, corner, x, y) }));
  const findPage = () => {
    setLooking(true);
    void attempt(async () => {
      const found = await detectPage(page.original, turn);
      if (found) setEdit((e) => ({ ...e, quad: found }));
      else toast('No page edge was found in this photo. Drag the corners onto the page instead.');
    }).finally(() => setLooking(false));
  };
  const outline = quad.map((p) => `${p.x} ${p.y}`).join(' L');
  return (
    <>
      <div className="flex h-[46dvh] items-center justify-center px-3 py-4">
        {url && (
          <div ref={frame} className="no-callout relative" data-testid="crop-frame">
            <img src={url} alt="Scan" draggable={false} className="block max-h-[42dvh] max-w-full" />
            <svg viewBox="0 0 1 1" preserveAspectRatio="none" className="pointer-events-none absolute inset-0 size-full" aria-hidden>
              <path d={`M0 0H1V1H0Z M${outline}Z`} fillRule="evenodd" className="fill-black/55" />
              <path d={`M${outline}Z`} fill="none" strokeWidth={2} vectorEffect="non-scaling-stroke" strokeLinejoin="round" className="stroke-red-line" />
            </svg>
            {quad.map((p, i) => (
              <button key={CORNERS[i]} type="button" aria-label={CORNERS[i]}
                className="absolute flex size-11 -translate-x-1/2 -translate-y-1/2 cursor-move touch-none items-center justify-center"
                style={{ left: `${p.x * 100}%`, top: `${p.y * 100}%` }}
                onPointerDown={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  grip.current = { x: e.clientX - (r.left + r.width / 2), y: e.clientY - (r.top + r.height / 2) };
                  e.currentTarget.setPointerCapture(e.pointerId);
                }}
                onPointerMove={(e) => {
                  if (!e.currentTarget.hasPointerCapture(e.pointerId) || !frame.current) return;
                  const r = frame.current.getBoundingClientRect();
                  pull(i, (e.clientX - grip.current.x - r.left) / r.width, (e.clientY - grip.current.y - r.top) / r.height);
                }}
                onKeyDown={(e) => {
                  const step = ARROWS[e.key];
                  if (!step) return;
                  e.preventDefault();
                  const by = e.shiftKey ? 0.05 : 0.01;
                  pull(i, p.x + step[0] * by, p.y + step[1] * by);
                }}>
                <span className="size-4 rounded-full border-2 border-white bg-red-line shadow" />
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Button icon={RotateCw} disabled={looking} onClick={() => setEdit((e) => ({ ...e, turn: normalizeRotation(e.turn + 90), quad: turnQuad(e.quad) }))}>Turn</Button>
        <Button icon={ScanLine} disabled={looking || !url} onClick={findPage}>Auto</Button>
        <Button icon={Maximize2} onClick={() => setEdit((e) => ({ ...e, quad: FULL_QUAD }))}>Full page</Button>
        <Button tone="primary" icon={Check} disabled={saving} onClick={() => {
          setSaving(true);
          void onDone({ ...page.edit, turn, quad }).finally(() => setSaving(false));
        }}>Done</Button>
      </div>
    </>
  );
}
