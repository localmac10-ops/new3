import { useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Camera, Copy, FilePlus2, ImageDown, RotateCw, Scissors, Trash2 } from 'lucide-react';
import { requireContent, setPages, setStamps, useDoc } from '../../store/documentStore';
import { organizeStore, useOrganize } from '../../store/organizeStore';
import { attempt, countMarks, downloadBlob, openFiles, readSource } from '../../store/session';
import { setTool, toast } from '../../store/uiStore';
import { runJob } from '../../workers/jobQueue';
import { duplicatePages, nudgePages, rotatePages } from '../../core/pageOrder';
import type { OutputFile } from '../../core/organizerEngine';
import { DEFAULT_NUMBERING, DEFAULT_WATERMARK } from '../../core/stampLayout';
import type { NumberPosition, PageRef } from '../../types/pdf';
import { Button, Hint, inputClass, Labeled, Segmented, Slider, Swatches, Toggle } from '../ui';

export function OrganizerPanel() {
  const count = useDoc((s) => s.content?.pages.length ?? 0);
  const name = useDoc((s) => s.name);
  const selected = useOrganize((s) => s.selected);
  const add = useRef<HTMLInputElement>(null);
  const [split, setSplit] = useState<'ranges' | 'every'>('ranges');
  const [ranges, setRanges] = useState('');
  const [every, setEvery] = useState(1);
  const [format, setFormat] = useState<'jpeg' | 'png'>('jpeg');
  const none = selected.size === 0;

  // Applied at once, never after an await: two quick taps must not run in the wrong order.
  const edit = (label: string, fn: (pages: PageRef[]) => PageRef[]) => setPages(label, fn(requireContent().pages));
  const remove = () => {
    if (selected.size >= count) return toast('A document needs at least one page.', 'error');
    edit('Delete pages', (pages) => pages.filter((p) => !selected.has(p.id)));
    organizeStore.set({ selected: new Set() });
  };
  const deliver = (title: string, make: (e: typeof import('../../core/organizerEngine'), job: Parameters<Parameters<typeof runJob>[1]>[0]) => Promise<OutputFile>) =>
    attempt(() => runJob(title, async (job) => {
      const out = await make(await import('../../core/organizerEngine'), job);
      downloadBlob(out.blob, out.name);
      toast(`Saved ${out.name}`, 'success');
    }));

  return (
    <>
      <div>
        <p className="mb-2 text-[13px] text-fog-400" aria-live="polite">{none ? 'Tap pages to select them. Drag the grip to reorder.' : `${selected.size} of ${count} selected`}</p>
        <div className="grid grid-cols-3 gap-2">
          <Button icon={ArrowLeft} disabled={none} onClick={() => edit('Move pages', (p) => nudgePages(p, selected, -1))}>Earlier</Button>
          <Button icon={ArrowRight} disabled={none} onClick={() => edit('Move pages', (p) => nudgePages(p, selected, 1))}>Later</Button>
          <Button icon={RotateCw} disabled={none} onClick={() => edit('Rotate pages', (p) => rotatePages(p, selected, 90))}>Rotate</Button>
          <Button icon={Copy} disabled={none} onClick={() => edit('Duplicate pages', (p) => duplicatePages(p, selected))}>Copy</Button>
          <Button icon={Trash2} disabled={none} onClick={remove}>Delete</Button>
          <Button onClick={() => organizeStore.set({ selected: new Set(none ? requireContent().pages.map((p) => p.id) : []) })}>{none ? 'All' : 'None'}</Button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <Button icon={FilePlus2} onClick={() => add.current?.click()}>Add files</Button>
        <Button icon={Camera} onClick={() => setTool('scan')}>Scan pages</Button>
        <input ref={add} type="file" multiple hidden accept="application/pdf,image/*" aria-label="Files to add" onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = '';
          void openFiles(files, 'append');
        }} />
      </div>

      <section className="space-y-3 border-t border-line/6 pt-4">
        <h3 className="text-sm font-semibold">Split</h3>
        <Segmented label="Split by" value={split} onChange={setSplit} options={[{ value: 'ranges', label: 'Page ranges' }, { value: 'every', label: 'Every N pages' }]} />
        {split === 'ranges'
          ? <Labeled label="Ranges, one file each"><input className={inputClass} placeholder="1-3, 5, 8-" value={ranges} onChange={(e) => setRanges(e.target.value)} /></Labeled>
          : <Labeled label="Pages per file"><input type="number" min={1} className={inputClass} value={every} onChange={(e) => setEvery(Math.max(1, Math.floor(Number(e.target.value) || 1)))} /></Labeled>}
        <Button icon={Scissors} wide onClick={() => void deliver('Splitting', (e, job) => {
          const c = requireContent();
          if (countMarks(c)) throw new Error('Apply or remove the redaction marks first.');
          return e.splitPdf(c, readSource, split === 'ranges' ? e.parseRanges(ranges, count) : e.everyN(count, every), name, job);
        })}>Split and download</Button>
      </section>

      <section className="space-y-3 border-t border-line/6 pt-4">
        <h3 className="text-sm font-semibold">Pages to images</h3>
        <Segmented label="Image format" value={format} onChange={setFormat} options={[{ value: 'jpeg', label: 'JPEG' }, { value: 'png', label: 'PNG' }]} />
        <Button icon={ImageDown} wide onClick={() => void attempt(() => exportImages(format, name, selected))}>
          {none ? 'Export all pages' : `Export ${selected.size} selected`}
        </Button>
        <Hint>Images include every edit on the page.</Hint>
      </section>
    </>
  );
}

async function exportImages(format: 'jpeg' | 'png', name: string, selected: Set<string>): Promise<void> {
  const { exportPageImages } = await import('../../store/session');
  const out = await exportPageImages(format, name, selected);
  if (out) {
    downloadBlob(out.blob, out.name);
    toast(`Saved ${out.name}`, 'success');
  }
}

/* ---------- Stamp ---------- */

const POSITIONS: { value: NumberPosition; label: string }[] = [
  { value: 'tl', label: 'Top left' }, { value: 'tc', label: 'Top centre' }, { value: 'tr', label: 'Top right' },
  { value: 'bl', label: 'Bottom left' }, { value: 'bc', label: 'Bottom centre' }, { value: 'br', label: 'Bottom right' },
];

export function StampPanel() {
  const stamps = useDoc((s) => s.content?.stamps);
  if (!stamps) return null;
  const { watermark: wm, numbering: num } = stamps;
  const setWm = (p: Partial<typeof DEFAULT_WATERMARK>) => wm && setStamps('Watermark', { watermark: { ...wm, ...p } });
  const setNum = (p: Partial<typeof DEFAULT_NUMBERING>) => num && setStamps('Page numbers', { numbering: { ...num, ...p } });
  return (
    <>
      <Toggle label="Watermark" hint="On every page, as crisp vector text" checked={wm !== null}
        onChange={(on) => setStamps('Watermark', { watermark: on ? DEFAULT_WATERMARK : null })} />
      {wm && (
        <div className="space-y-3">
          <Labeled label="Watermark text"><input className={inputClass} value={wm.text} onChange={(e) => setWm({ text: e.target.value })} /></Labeled>
          <Slider label="Size" min={12} max={160} value={wm.size} format={(v) => `${v} pt`} onChange={(size) => setWm({ size })} />
          <Slider label="Opacity" min={0.05} max={0.9} step={0.05} value={wm.opacity} format={(v) => `${Math.round(v * 100)}%`} onChange={(opacity) => setWm({ opacity })} />
          <Slider label="Angle" min={-90} max={90} step={5} value={wm.angle} format={(v) => `${v}°`} onChange={(angle) => setWm({ angle })} />
          <Swatches label="Watermark colour" colors={['#E5283C', '#6B7280', '#1C4ED8']} value={wm.color} onChange={(color) => setWm({ color })} />
          <Toggle label="Repeat across the page" checked={wm.tiled} onChange={(tiled) => setWm({ tiled })} />
        </div>
      )}
      <div className="border-t border-line/6 pt-3">
        <Toggle label="Page numbers" checked={num !== null} onChange={(on) => setStamps('Page numbers', { numbering: on ? DEFAULT_NUMBERING : null })} />
      </div>
      {num && (
        <div className="space-y-3">
          <Labeled label="Format: {n} is the page, {total} the last page">
            <input className={inputClass} value={num.format} onChange={(e) => setNum({ format: e.target.value })} />
          </Labeled>
          <Labeled label="Position">
            <select className={inputClass} value={num.position} onChange={(e) => setNum({ position: e.target.value as NumberPosition })}>
              {POSITIONS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
            </select>
          </Labeled>
          <Slider label="Size" min={6} max={28} value={num.size} format={(v) => `${v} pt`} onChange={(size) => setNum({ size })} />
          <Labeled label="First number">
            <input type="number" min={0} className={inputClass} value={num.start} onChange={(e) => setNum({ start: Math.max(0, Math.floor(Number(e.target.value) || 0)) })} />
          </Labeled>
          <Toggle label="Skip the first page" checked={num.skipFirst} onChange={(skipFirst) => setNum({ skipFirst })} />
        </div>
      )}
    </>
  );
}
