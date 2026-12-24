import { useEffect, useRef, useState } from 'react';
import { Camera, Check, ImagePlus, Trash2, X } from 'lucide-react';
import { captureFrame, closeCamera, filterScan, normalizePhoto, openCamera, type PaperSize, type ScanPage } from '../../engines/cameraScanEngine';
import { newId, useDoc } from '../../store/documentStore';
import { attempt, openImagesAsPdf } from '../../store/session';
import { setTool, toast } from '../../store/uiStore';
import { runJob } from '../../workers/jobQueue';
import { Button, cx, Hint, IconButton, Segmented } from '../ui';

type Filter = ScanPage['filter'];
const FILTERS: { value: Filter; label: string }[] = [
  { value: 'none', label: 'Photo' }, { value: 'color', label: 'Colour' }, { value: 'gray', label: 'Gray' }, { value: 'bw', label: 'B&W' },
];

export default function ScanPanel() {
  const hasDoc = useDoc((s) => s.content !== null);
  const [pages, setPages] = useState<ScanPage[]>([]);
  const [filter, setFilter] = useState<Filter>('color');
  const [paper, setPaper] = useState<PaperSize>('a4');
  const [stream, setStream] = useState<MediaStream | null>(null);
  const native = useRef<HTMLInputElement>(null);
  const gallery = useRef<HTMLInputElement>(null);
  const all = useRef(pages);
  all.current = pages;
  useEffect(() => () => all.current.forEach((p) => URL.revokeObjectURL(p.url)), []);

  const add = async (original: Blob) => {
    const result = await filterScan(original, filter);
    setPages((p) => [...p, { id: newId(), original, filter, result, url: URL.createObjectURL(result) }]);
  };
  const addFiles = (input: HTMLInputElement) => {
    const files = [...(input.files ?? [])];
    input.value = '';
    if (files.length) void attempt(() => runJob('Preparing photos', (job) => job.each(files, async (f) => add(await normalizePhoto(f)))));
  };
  const refilter = (next: Filter) => {
    setFilter(next);
    if (pages.length) {
      void attempt(() => runJob('Applying filter', async (job) => {
        const done = await job.each(pages, async (p) => {
          const result = await filterScan(p.original, next);
          return { ...p, filter: next, result, url: URL.createObjectURL(result) };
        });
        pages.forEach((p) => URL.revokeObjectURL(p.url));
        setPages(done);
      }));
    }
  };
  const build = async (mode: 'open' | 'append') => {
    const name = `Scan ${new Date().toLocaleDateString('en-CA')}`;
    if (!(await openImagesAsPdf(pages.map((p) => p.result), paper, name, mode))) return;
    toast('Scan added. Run OCR to make it searchable.', 'success');
    setTool('view');
  };

  return (
    <>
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
                <img src={p.url} alt={`Scan ${i + 1}`} className="aspect-[3/4] w-full rounded-lg bg-paper object-contain" />
                <button type="button" aria-label={`Remove scan ${i + 1}`} className="absolute right-0 top-0 p-2" onClick={() => {
                  URL.revokeObjectURL(p.url);
                  setPages(pages.filter((x) => x.id !== p.id));
                }}><span className="block rounded-full bg-ink-950/80 p-1.5 text-white"><Trash2 size={13} aria-hidden /></span></button>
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
    </>
  );
}

function LiveCamera({ stream, count, onShot, onClose }: { stream: MediaStream; count: number; onShot(b: Blob): Promise<void>; onClose(): void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [busy, setBusy] = useState(false);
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
