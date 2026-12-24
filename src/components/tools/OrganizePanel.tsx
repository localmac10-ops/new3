import { useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Copy, FilePlus2, ImageDown, RotateCw, Scissors, Trash2 } from 'lucide-react';
import { requireContent, setPages, useDoc } from '../../store/documentStore';
import { organizeStore, useOrganize } from '../../store/organizeStore';
import { attempt, countMarks, downloadBlob, openFiles, readSource } from '../../store/session';
import { toast } from '../../store/uiStore';
import { runJob } from '../../workers/jobQueue';
import { duplicatePages, nudgePages, rotatePages } from '../../engines/pageOrder';
import type { OutputFile } from '../../engines/organizerEngine';
import type { PageRef } from '../../types/pdf';
import { Button, Hint, inputClass, Labeled, Segmented } from '../ui';

export function OrganizePanel() {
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
  const deliver = (title: string, make: (e: typeof import('../../engines/organizerEngine'), job: Parameters<Parameters<typeof runJob>[1]>[0]) => Promise<OutputFile>) =>
    attempt(() => runJob(title, async (job) => {
      const out = await make(await import('../../engines/organizerEngine'), job);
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

      <div>
        <Button icon={FilePlus2} wide onClick={() => add.current?.click()}>Add PDFs or images</Button>
        <input ref={add} type="file" multiple hidden accept="application/pdf,image/*" aria-label="Files to add" onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = '';
          void openFiles(files, 'append');
        }} />
      </div>

      <section className="space-y-3 border-t border-white/6 pt-4">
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

      <section className="space-y-3 border-t border-white/6 pt-4">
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
