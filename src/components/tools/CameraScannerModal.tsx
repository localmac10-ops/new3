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
  /** The pages as they are this instant, ahead of the next draw. Every change goes through `change`. */
  const all = useRef<ScanPage[]>([]);
  const change = (next: (list: ScanPage[]) => ScanPage[]) => {
    all.current = next(all.current);
    setPages(all.current);
  };
  /** Settles once every photo taken so far has become a page. Photos are prepared one after the other, so pages keep the order they were shot in. */
  const prepared = useRef<Promise<unknown>>(Promise.resolve());
  const coming = useRef(0);
  /** The camera that is switched on. It is switched off here, whichever way the user leaves. */
  const camera = useRef<MediaStream | null>(null);
  const gone = useRef(false);
  const building = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      closeCamera(camera.current);
      all.current.forEach((p) => URL.revokeObjectURL(p.url));
    };
  }, []);
  const showCamera = (next: MediaStream | null) => {
    if (camera.current !== next) closeCamera(camera.current);
    // The dialog was closed while the camera was still starting, for example while the system asked for permission.
    camera.current = gone.current ? null : next;
    if (gone.current) closeCamera(next);
    else setStream(next);
    // The system can take the camera away, for example while another app is in front. "ended" is not sent for a
    // camera switched off here. Without this the last picture would stay on screen, looking alive.
    next?.getVideoTracks()[0]?.addEventListener('ended', () => {
      if (camera.current !== next) return;
      showCamera(null);
      toast('The camera stopped. The pages you shot are kept. Open the camera again to go on.');
    }, { once: true });
  };

  const add = (original: Blob) => {
    coming.current++;
    const page = prepared.current.then(async () => {
      // A sheet of paper found in the photo is cut out and pulled straight. Without one the whole photo is the page.
      const edit: ScanEdit = { filter, turn: 0, quad: (await detectPage(original)) ?? FULL_QUAD };
      const result = await renderScan(original, edit);
      // The dialog was closed meanwhile: nobody is left to give the picture back.
      if (!gone.current) change((list) => [...list, { id: newId(), original, edit, result, url: URL.createObjectURL(result) }]);
    }).finally(() => {
      coming.current--;
    });
    prepared.current = page.catch(() => undefined);
    return page;
  };
  /** Puts redone pages in the place of the ones they were made from. Whatever is no longer shown is given back: a page's old picture, or the new one of a page removed meanwhile. */
  const swap = (made: ScanPage[]) => change((list) => {
    const next = list.map((old) => made.find((p) => p.id === old.id) ?? old);
    for (const p of [...list, ...made]) if (!next.includes(p)) URL.revokeObjectURL(p.url);
    return next;
  });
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
    const before = filter;
    setFilter(next);
    if (!all.current.length && !coming.current) return;
    void attempt(() => runJob('Applying filter', async (job) => {
      const made: ScanPage[] = [];
      try {
        // A page shot a moment ago is filtered with the rest.
        await prepared.current;
        await job.each(all.current, async (p) => made.push(await redo(p, { ...p.edit, filter: next })));
      } catch (err) {
        // Stopped half way: the pages stay as they were, and so does the choice.
        made.forEach((p) => URL.revokeObjectURL(p.url));
        setFilter(before);
        throw err;
      }
      swap(made);
    }));
  };
  const applyEdit = (page: ScanPage, edit: ScanEdit) => attempt(async () => {
    swap([await redo(page, edit)]);
    setEditing(null);
  });
  const remove = (page: ScanPage) => change((list) => {
    list.forEach((p) => p.id === page.id && URL.revokeObjectURL(p.url));
    return list.filter((p) => p.id !== page.id);
  });
  const move = (page: ScanPage, by: -1 | 1) => change((list) => {
    const from = list.findIndex((p) => p.id === page.id);
    const to = from + by;
    if (from < 0 || to < 0 || to >= list.length) return list;
    const next = [...list];
    [next[from], next[to]] = [next[to], next[from]];
    return next;
  });
  const build = async (mode: 'open' | 'append') => {
    if (building.current) return;
    building.current = true;
    try {
      // A page shot a moment ago may still be on its way: the PDF waits for it.
      await prepared.current;
      if (gone.current) return;
      const name = `Scan ${new Date().toLocaleDateString('en-CA')}`;
      if (!(await openImagesAsPdf(all.current.map((p) => p.result), paper, name, mode))) return;
      toast('Scan added. Run OCR to make it searchable.', 'success');
      close();
      setTool('select');
    } finally {
      building.current = false;
    }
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
          <Button tone="primary" icon={Camera} onClick={() => void openCamera().then(showCamera, (e: Error) => {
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
      {stream && <ScanCamera stream={stream} pages={pages} onShot={add} onRemove={remove} onClose={() => showCamera(null)} />}
      {viewing && !stream && (
        <ScanPageView pages={pages} id={viewing} onShow={setViewing} onRemove={remove} onClose={() => setViewing(null)}
          next={{ label: 'Turn and crop', icon: Crop, run: setEditing }} />
      )}
      {editing && <Modal title="Turn and crop" onClose={() => setEditing(null)}><ScanEditor page={editing} onDone={(edit) => applyEdit(editing, edit)} /></Modal>}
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
