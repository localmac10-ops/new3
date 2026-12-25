import { useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Camera, Copy, FilePlus2, ImageDown, RotateCw, Scissors, Trash2 } from 'lucide-react';
import { commit, reorderPages, requireContent, setStamps, useDoc, usePages } from '../../store/documentStore';
import { markMoved, organizeStore, useOrganize } from '../../store/organizeStore';
import { attempt, countMarks, downloadBlob, openFiles, readSource } from '../../store/session';
import { setTool, toast } from '../../store/uiStore';
import { runJob } from '../../workers/jobQueue';
import { livePages } from '../../core/docContent';
import { deleteDeltas, duplicateDeltas, nudgePages, rotateDeltas } from '../../core/pageOrder';
import { isNative } from '../../core/native';
import type { OutputFile } from '../../core/organizerEngine';
import { hasNumbers } from '../../core/stampLayout';
import type { NumberPosition, StampConfig } from '../../types/pdf';
import { Button, Hint, inputClass, Labeled, Segmented, Slider, Swatches, Toggle } from '../ui';

export function OrganizerPanel() {
  const pages = usePages();
  const count = pages.length;
  const name = useDoc((s) => s.name);
  const selected = useOrganize((s) => s.selected);
  const add = useRef<HTMLInputElement>(null);
  const [split, setSplit] = useState<'ranges' | 'every'>('ranges');
  const [ranges, setRanges] = useState('');
  const [every, setEvery] = useState(1);
  const [format, setFormat] = useState<'jpeg' | 'png'>('jpeg');
  const none = selected.size === 0;

  // Applied at once, never after an await: two quick taps must not run in the wrong order.
  const nudge = (dir: -1 | 1) => {
    reorderPages('Move pages', nudgePages(livePages(requireContent()), selected, dir));
    markMoved(selected); // the grid scrolls to them: they may have left the part the panel leaves free
  };
  const canMove = (dir: -1 | 1) => !none && nudgePages(pages, selected, dir).some((p, i) => p !== pages[i]);
  const remove = () => {
    if (selected.size >= count) return toast('A document needs at least one page.', 'error');
    commit('Delete pages', deleteDeltas(selected));
    organizeStore.set({ selected: new Set() });
  };
  // The file is handed over after the job, so the Android save picker never sits under a progress card.
  const deliver = (title: string, make: (e: typeof import('../../core/organizerEngine'), job: Parameters<Parameters<typeof runJob>[1]>[0]) => Promise<OutputFile>) =>
    attempt(async () => {
      const out = await runJob(title, async (job) => make(await import('../../core/organizerEngine'), job));
      await downloadBlob(out.blob, out.name, true);
    });

  return (
    <>
      <div>
        <div className="mb-2 flex min-h-11 items-center justify-between gap-2">
          <p className="text-[13px] leading-snug text-fog-400" aria-live="polite">
            {none ? 'Tap pages to select them. Drag a grip, or hold a page, to move it.' : `${selected.size} of ${count} selected`}
          </p>
          <Button tone="ghost" className="-mr-2 shrink-0 whitespace-nowrap px-3" onClick={() => organizeStore.set({ selected: new Set(none ? pages.map((p) => p.id) : []) })}>
            {none ? 'Select all' : 'Select none'}
          </Button>
        </div>
        {/* Moving comes first: it is all that shows when the phone's panel is at its lowest. */}
        <div className="grid grid-cols-2 gap-2">
          <Button icon={ArrowLeft} className="px-2" disabled={!canMove(-1)} onClick={() => nudge(-1)}>Move earlier</Button>
          <Button icon={ArrowRight} className="px-2" disabled={!canMove(1)} onClick={() => nudge(1)}>Move later</Button>
        </div>
        <div className="mt-2 grid grid-cols-3 gap-2">
          <Button icon={RotateCw} className="px-2" disabled={none} onClick={() => commit('Rotate pages', rotateDeltas(selected, 90))}>Rotate</Button>
          <Button icon={Copy} className="px-2" disabled={none} onClick={() => commit('Duplicate pages', duplicateDeltas(requireContent().pages, selected))}>Copy</Button>
          <Button icon={Trash2} className="px-2" disabled={none} onClick={remove}>Delete</Button>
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
        })}>{isNative() ? 'Split and save' : 'Split and download'}</Button>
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
  if (out) await downloadBlob(out.blob, out.name, true);
}

/* ---------- Stamp ---------- */

const POSITIONS: { value: NumberPosition; label: string }[] = [
  { value: 'none', label: 'Off' }, { value: 'bottom-center', label: 'Bottom centre' }, { value: 'bottom-right', label: 'Bottom right' }, { value: 'top-right', label: 'Top right' },
];
const FORMATS: { value: StampConfig['pageNumberFormat']; label: string }[] = [
  { value: '{n}', label: '1' }, { value: '{n} / {total}', label: '1 / 9' }, { value: 'Page {n} of {total}', label: 'Page 1 of 9' },
];

export function StampPanel() {
  const s = useDoc((d) => d.content?.stamps);
  if (!s) return null;
  const mark = (p: Partial<StampConfig>) => setStamps('Watermark', p);
  const number = (p: Partial<StampConfig>) => setStamps('Page numbers', p);
  return (
    <>
      <Toggle label="Watermark" hint="On every page, as crisp vector text" checked={s.watermarkText !== undefined}
        onChange={(on) => mark({ watermarkText: on ? 'CONFIDENTIAL' : undefined })} />
      {s.watermarkText !== undefined && (
        <div className="space-y-3">
          <Labeled label="Watermark text"><input className={inputClass} value={s.watermarkText} onChange={(e) => mark({ watermarkText: e.target.value })} /></Labeled>
          <Slider label="Size" min={12} max={160} value={s.watermarkSizePt} format={(v) => `${v} pt`} onChange={(watermarkSizePt) => mark({ watermarkSizePt })} />
          <Slider label="Opacity" min={0.05} max={0.9} step={0.05} value={s.watermarkOpacity} format={(v) => `${Math.round(v * 100)}%`} onChange={(watermarkOpacity) => mark({ watermarkOpacity })} />
          <Slider label="Angle" min={-90} max={90} step={5} value={s.watermarkAngleDeg} format={(v) => `${v}°`} onChange={(watermarkAngleDeg) => mark({ watermarkAngleDeg })} />
          <Swatches label="Watermark colour" colors={['#E5283C', '#6B7280', '#1C4ED8']} value={s.watermarkColorHex} onChange={(watermarkColorHex) => mark({ watermarkColorHex })} />
          <Toggle label="Repeat across the page" checked={s.watermarkTiled} onChange={(watermarkTiled) => mark({ watermarkTiled })} />
        </div>
      )}
      <div className="border-t border-line/6 pt-4">
        <Labeled label="Page numbers">
          <select className={inputClass} value={s.pageNumberPosition ?? 'none'} onChange={(e) => number({ pageNumberPosition: e.target.value as NumberPosition })}>
            {POSITIONS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
          </select>
        </Labeled>
      </div>
      {hasNumbers(s) && (
        <div className="space-y-3">
          <Segmented label="Number format" value={s.pageNumberFormat} onChange={(pageNumberFormat) => number({ pageNumberFormat })} options={FORMATS} />
          <Slider label="Size" min={6} max={28} value={s.pageNumberSizePt} format={(v) => `${v} pt`} onChange={(pageNumberSizePt) => number({ pageNumberSizePt })} />
          <Labeled label="First number">
            <input type="number" min={0} className={inputClass} value={s.pageNumberStart} onChange={(e) => number({ pageNumberStart: Math.max(0, Math.floor(Number(e.target.value) || 0)) })} />
          </Labeled>
          <Toggle label="Skip the first page" checked={s.pageNumberSkipFirst} onChange={(pageNumberSkipFirst) => number({ pageNumberSkipFirst })} />
        </div>
      )}
    </>
  );
}
