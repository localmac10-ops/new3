import { useEffect, useRef, useState } from 'react';
import { Camera, Check, Crop, ImagePlus, RotateCw, Trash2, X } from 'lucide-react';
import { captureFrame, closeCamera, normalizePhoto, openCamera, renderScan, type PaperSize, type ScanEdit, type ScanPage } from '../../core/cameraScanEngine';
import type { ScanFilter } from '../../types/pdf';
import { normalizeRotation } from '../../core/coordinates';
import { cameraAllowed, clearCaptures, isNative } from '../../core/native';
import { dragCorner, FULL_CROP, turnCrop, type CropCorner } from '../../core/imageOps';
import { newId, useDoc } from '../../store/documentStore';
import { attempt, openImagesAsPdf } from '../../store/session';
import { setTool, toast, uiStore } from '../../store/uiStore';
import { runJob } from '../../workers/jobQueue';
import { Button, cx, Hint, IconButton, Modal, Segmented, useBackToClose, useObjectUrl } from '../ui';
import { useAsync } from '../hooks';

const FILTERS: { value: ScanFilter; label: string }[] = [
  { value: 'original', label: 'Original' }, { value: 'magic', label: 'Magic colour' }, { value: 'bw', label: 'B&W' },
];

const close = () => uiStore.set({ modal: null });

export default function CameraScannerModal() {
  const hasDoc = useDoc((s) => s.content !== null);
  const [pages, setPages] = useState<ScanPage[]>([]);
  const [filter, setFilter] = useState<ScanFilter>('magic');
  const [paper, setPaper] = useState<PaperSize>('a4');
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [editing, setEditing] = useState<ScanPage | null>(null);
  const [leaving, setLeaving] = useState(false);
  const native = useRef<HTMLInputElement>(null);
  const gallery = useRef<HTMLInputElement>(null);
  const all = useRef(pages);
  all.current = pages;
  useEffect(() => () => all.current.forEach((p) => URL.revokeObjectURL(p.url)), []);

  const add = async (original: Blob) => {
    const edit = { filter, turn: 0, crop: FULL_CROP } as const;
    const result = await renderScan(original, edit);
    setPages((p) => [...p, { id: newId(), original, edit, result, url: URL.createObjectURL(result) }]);
  };
  const addFiles = (input: HTMLInputElement) => {
    const files = [...(input.files ?? [])];
    input.value = '';
    if (!files.length) return;
    void attempt(() => runJob('Preparing photos', (job) => job.each(files, async (f) => add(await normalizePhoto(f))))).finally(() => {
      // Android app: the camera app wrote its photo into Redline's folder. It is read now, so the copy goes.
      if (isNative()) void clearCaptures().catch((err: unknown) => console.warn(err));
    });
  };
  // Android app: with the camera refused, "Take photo" comes back empty without a word from the system.
  useEffect(() => {
    const input = native.current;
    if (!input || !isNative()) return;
    const explainRefusal = () => {
      void cameraAllowed().then((ok) => ok || toast('Redline may not use the camera. Allow it in Android settings under Apps, Redline, Permissions, or choose images instead.', 'error'), (err: unknown) => console.warn(err));
    };
    input.addEventListener('cancel', explainRefusal);
    return () => input.removeEventListener('cancel', explainRefusal);
  });
  const refilter = (next: ScanFilter) => {
    setFilter(next);
    if (pages.length) {
      void attempt(() => runJob('Applying filter', async (job) => {
        const done = await job.each(pages, async (p) => {
          return redo(p, { ...p.edit, filter: next });
        });
        pages.forEach((p) => URL.revokeObjectURL(p.url));
        setPages(done);
      }));
    }
  };
  const applyEdit = (page: ScanPage, edit: ScanEdit) => attempt(async () => {
    const done = await redo(page, edit);
    URL.revokeObjectURL(page.url);
    setPages((all) => all.map((p) => (p.id === page.id ? done : p)));
    setEditing(null);
  });
  const build = async (mode: 'open' | 'append') => {
    const name = `Scan ${new Date().toLocaleDateString('en-CA')}`;
    if (!(await openImagesAsPdf(pages.map((p) => p.result), paper, name, mode))) return;
    toast('Scan added. Run OCR to make it searchable.', 'success');
    close();
    setTool('select');
  };

  if (editing) return <Modal title="Turn and crop" onClose={() => setEditing(null)}><ScanEditor page={editing} onDone={(edit) => void applyEdit(editing, edit)} /></Modal>;
  return (
    <Modal title="Scan to PDF" onClose={() => (pages.length ? setLeaving(true) : close())}>
      <div className="grid grid-cols-2 gap-2">
        <Button tone="primary" icon={Camera} onClick={() => void openCamera().then(setStream, (e: Error) => {
          toast(e.message, 'error');
        })}>Live camera</Button>
        <Button icon={Camera} onClick={() => native.current?.click()}>Take photo</Button>
        <Button icon={ImagePlus} className="col-span-2" onClick={() => gallery.current?.click()}>Choose images</Button>
      </div>
      <input ref={native} type="file" accept="image/*" capture="environment" hidden aria-label="Take a photo" onChange={(e) => addFiles(e.target)} />
      <input ref={gallery} type="file" accept="image/*" multiple hidden aria-label="Choose images" onChange={(e) => addFiles(e.target)} />
      <Segmented label="Filter" value={filter} onChange={refilter} options={FILTERS} />
      {pages.length > 0 ? (
        <>
          <ul className="grid grid-cols-3 gap-2" data-testid="scan-pages">
            {pages.map((p, i) => (
              <li key={p.id} className="relative">
                <button type="button" aria-label={`Turn or crop scan ${i + 1}`} className="block w-full" onClick={() => setEditing(p)}>
                  <img src={p.url} alt="" className="aspect-[3/4] w-full rounded-lg bg-paper object-contain" />
                  <span aria-hidden className="absolute bottom-1.5 left-1.5 rounded-full bg-black/70 p-1.5 text-white"><Crop size={13} /></span>
                </button>
                <button type="button" aria-label={`Remove scan ${i + 1}`} className="absolute right-0 top-0 p-2" onClick={() => {
                  URL.revokeObjectURL(p.url);
                  setPages(pages.filter((x) => x.id !== p.id));
                }}><span className="block rounded-full bg-black/70 p-1.5 text-white"><Trash2 size={13} aria-hidden /></span></button>
              </li>
            ))}
          </ul>
          <Segmented<PaperSize> label="Paper" value={paper} onChange={setPaper} options={[{ value: 'a4', label: 'A4' }, { value: 'letter', label: 'Letter' }, { value: 'fit', label: 'Fit image' }]} />
          <div className="flex gap-2">
            {hasDoc && <Button className="flex-1" onClick={() => void build('append')}>Add to document</Button>}
            <Button tone="primary" icon={Check} className="flex-1" onClick={() => void build('open')}>{hasDoc ? 'New PDF' : 'Create PDF'}</Button>
          </div>
        </>
      ) : <Hint>Photos are cleaned up and turned into a PDF on this device.</Hint>}
      {stream && <LiveCamera stream={stream} count={pages.length} onShot={add} onClose={() => {
        closeCamera(stream);
        setStream(null);
      }} />}
      {leaving && (
        <Modal title="Discard these scans?" onClose={() => setLeaving(false)} footer={
          <>
            <Button className="flex-1" onClick={() => setLeaving(false)}>Keep scanning</Button>
            <Button tone="primary" className="flex-1" onClick={close}>Discard</Button>
          </>
        }>
          <p className="text-sm leading-relaxed text-fog-300">{pages.length} page{pages.length === 1 ? ' has' : 's have'} not been turned into a PDF yet.</p>
        </Modal>
      )}
    </Modal>
  );
}

function LiveCamera({ stream, count, onShot, onClose }: { stream: MediaStream; count: number; onShot(b: Blob): Promise<void>; onClose(): void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [busy, setBusy] = useState(false);
  useBackToClose(true, onClose);
  useEffect(() => {
    const v = video.current;
    if (v) {
      v.srcObject = stream;
      void v.play().catch(() => undefined);
    }
    return () => closeCamera(stream);
  }, [stream]);
  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black" role="dialog" aria-label="Camera">
      <video ref={video} playsInline muted className="min-h-0 flex-1 object-contain" />
      <div className="flex items-center justify-between px-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-4">
        <span className="w-20 text-sm tabular-nums text-fog-300">{count} page{count === 1 ? '' : 's'}</span>
        <button type="button" aria-label="Capture page" disabled={busy}
          className={cx('size-18 rounded-full border-4 border-white bg-red-line ring-4 ring-black/40 transition-transform active:scale-90', busy && 'opacity-50')}
          onClick={() => {
            if (!video.current) return;
            setBusy(true);
            const shot = captureFrame(video.current);
            void attempt(async () => onShot(await shot)).finally(() => setBusy(false));
          }} />
        <span className="flex w-20 justify-end"><IconButton icon={X} label="Close camera" className="text-white" onClick={onClose} /></span>
      </div>
    </div>
  );
}

async function redo(page: ScanPage, edit: ScanEdit): Promise<ScanPage> {
  const result = await renderScan(page.original, edit);
  return { ...page, edit, result, url: URL.createObjectURL(result) };
}

const CORNERS: { id: CropCorner; label: string; place: string }[] = [
  { id: 'tl', label: 'Top left corner', place: 'left-0 top-0 -translate-x-1/2 -translate-y-1/2 cursor-nwse-resize' },
  { id: 'tr', label: 'Top right corner', place: 'right-0 top-0 translate-x-1/2 -translate-y-1/2 cursor-nesw-resize' },
  { id: 'bl', label: 'Bottom left corner', place: 'bottom-0 left-0 -translate-x-1/2 translate-y-1/2 cursor-nesw-resize' },
  { id: 'br', label: 'Bottom right corner', place: 'bottom-0 right-0 translate-x-1/2 translate-y-1/2 cursor-nwse-resize' },
];
const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-0.02, 0], ArrowRight: [0.02, 0], ArrowUp: [0, -0.02], ArrowDown: [0, 0.02] };

function ScanEditor({ page, onDone }: { page: ScanPage; onDone(edit: ScanEdit): void }) {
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
