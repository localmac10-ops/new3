import { useEffect, useRef, useState } from 'react';
import { Camera, Check, Crop, ImagePlus, Trash2, X } from 'lucide-react';
import { captureFrame, closeCamera, normalizePhoto, openCamera, renderScan, type PaperSize, type ScanEdit, type ScanPage } from '../../core/cameraScanEngine';
import type { ScanFilter } from '../../types/pdf';
import { cameraAllowed, clearCaptures, isNative } from '../../core/native';
import { FULL_CROP } from '../../core/imageOps';
import { newId, useDoc } from '../../store/documentStore';
import { attempt, openImagesAsPdf } from '../../store/session';
import { setTool, toast, uiStore } from '../../store/uiStore';
import { runJob } from '../../workers/jobQueue';
import { Button, cx, Hint, IconButton, Modal, Segmented, useBackToClose } from '../ui';
import { ScanEditor } from './ScanEditor';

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
