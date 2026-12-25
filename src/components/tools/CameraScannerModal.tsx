import { useEffect, useRef, useState } from 'react';
import { Camera, Check, Crop, ImagePlus } from 'lucide-react';
import { closeCamera, detectPage, normalizePhoto, openCamera, renderScan, type PaperSize, type ScanEdit, type ScanPage } from '../../core/cameraScanEngine';
import type { ScanFilter } from '../../types/pdf';
import { cameraAllowed, clearCaptures, isNative } from '../../core/native';
import { FULL_QUAD } from '../../core/docDetect';
import { newId, useDoc } from '../../store/documentStore';
import { attempt, openImagesAsPdf } from '../../store/session';
import { setTool, toast, uiStore } from '../../store/uiStore';
import { runJob } from '../../workers/jobQueue';
import { Button, Hint, Modal, Segmented } from '../ui';
import { ScanCamera } from './ScanCamera';
import { ScanEditor } from './ScanEditor';
import { ScanPageGrid } from './ScanPageGrid';
import { ScanPageView } from './ScanPageView';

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
  /** The page shown large, by id: the page itself is replaced whenever it is edited or filtered. */
  const [viewing, setViewing] = useState<string | null>(null);
  const [editing, setEditing] = useState<ScanPage | null>(null);
  const [leaving, setLeaving] = useState(false);
  const native = useRef<HTMLInputElement>(null);
  const gallery = useRef<HTMLInputElement>(null);
  const all = useRef(pages);
  all.current = pages;
  useEffect(() => () => all.current.forEach((p) => URL.revokeObjectURL(p.url)), []);

  const add = async (original: Blob) => {
    // A sheet of paper found in the photo is cut out and pulled straight. Without one the whole photo is the page.
    const edit: ScanEdit = { filter, turn: 0, quad: (await detectPage(original)) ?? FULL_QUAD };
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
  const remove = (page: ScanPage) => {
    URL.revokeObjectURL(page.url);
    setPages((all) => all.filter((p) => p.id !== page.id));
  };
  const move = (page: ScanPage, by: -1 | 1) => setPages((all) => {
    const from = all.findIndex((p) => p.id === page.id);
    const to = from + by;
    if (from < 0 || to < 0 || to >= all.length) return all;
    const next = [...all];
    [next[from], next[to]] = [next[to], next[from]];
    return next;
  });
  const build = async (mode: 'open' | 'append') => {
    const name = `Scan ${new Date().toLocaleDateString('en-CA')}`;
    if (!(await openImagesAsPdf(pages.map((p) => p.result), paper, name, mode))) return;
    toast('Scan added. Run OCR to make it searchable.', 'success');
    close();
    setTool('select');
  };

  return (
    <>
      {/* The camera takes the whole screen, so nothing is kept behind it to tab into or to decode. */}
      {!stream && <Modal title="Scan to PDF" onClose={() => (pages.length ? setLeaving(true) : close())} footer={pages.length > 0 ? (
        <>
          {hasDoc && <Button className="flex-1" onClick={() => void build('append')}>Add to document</Button>}
          <Button tone="primary" icon={Check} className="flex-1" onClick={() => void build('open')}>{hasDoc ? 'New PDF' : 'Create PDF'}</Button>
        </>
      ) : undefined}>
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
            <ScanPageGrid pages={pages} onOpen={(p) => setViewing(p.id)} onRemove={remove} onMove={move} />
            <Segmented<PaperSize> label="Paper" value={paper} onChange={setPaper} options={[{ value: 'a4', label: 'A4' }, { value: 'letter', label: 'Letter' }, { value: 'fit', label: 'Fit image' }]} />
          </>
        ) : <Hint>Photos are cleaned up and turned into a PDF on this device.</Hint>}
      </Modal>}
      {/* Each layer below lies on top of the ones before it, and Back closes them in that order. */}
      {stream && <ScanCamera stream={stream} pages={pages} onShot={add} onRemove={remove} onClose={() => {
        closeCamera(stream);
        setStream(null);
      }} />}
      {viewing && !stream && (
        <ScanPageView pages={pages} id={viewing} onShow={setViewing} onRemove={remove} onClose={() => setViewing(null)}
          next={{ label: 'Turn and crop', icon: Crop, run: setEditing }} />
      )}
      {editing && <Modal title="Turn and crop" onClose={() => setEditing(null)}><ScanEditor page={editing} onDone={(edit) => void applyEdit(editing, edit)} /></Modal>}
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
    </>
  );
}

async function redo(page: ScanPage, edit: ScanEdit): Promise<ScanPage> {
  const result = await renderScan(page.original, edit);
  return { ...page, edit, result, url: URL.createObjectURL(result) };
}
