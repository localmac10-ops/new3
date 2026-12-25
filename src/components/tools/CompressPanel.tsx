import { useEffect, useRef, useState, type Ref } from 'react';
import { Check, Download, Minimize2, Replace } from 'lucide-react';
import type { CompressionPreset } from '../../types/pdf';
import { PRESETS, SIZE_LIMITS, type CompressionResult } from '../../core/compressionEngine';
import { compressCurrent, downloadBlob, useCompressed as applyCompressed } from '../../store/session';
import { compressStore, freshCopy, useCompress } from '../../store/compressStore';
import { toast, useUi } from '../../store/uiStore';
import { docStore, useDoc } from '../../store/documentStore';
import { isNative } from '../../core/native';
import { useProfile } from '../hooks';
import { CompareLoupe } from './CompareLoupe';
import { Button, cx, formatBytes, Hint, Toggle } from '../ui';

const LEVELS: CompressionPreset[] = ['lossless', 'high', 'ebook', 'screen'];

export default function CompressPanel() {
  const name = useDoc((s) => s.name);
  const content = useDoc((s) => s.content);
  const current = useUi((s) => s.currentPage);
  const { maxCanvasPixels } = useProfile();
  const [level, setLevel] = useState<CompressionPreset>('ebook');
  const [gray, setGray] = useState(false);
  const shown = freshCopy(useCompress((s) => s.copy), content); // edits make an old result stale
  /** Sizes of the copy that replaced the open document, until the document changes again. */
  const [applied, setApplied] = useState<{ before: number; after: number; at: typeof content } | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const [made, setMade] = useState(0);

  // The result appears below the button, usually under the fold of the phone's panel. Bring it up: it is the answer.
  useEffect(() => {
    if (!made) return;
    const el = card.current;
    // Only the panel may scroll. `scrollIntoView` would also push the whole app up when the panel is lower than the result.
    let box = el?.parentElement ?? null;
    while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
    if (!el || !box) return;
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    box.scrollTo({ top: box.scrollTop + el.getBoundingClientRect().top - box.getBoundingClientRect().top - 4, behavior: calm ? 'auto' : 'smooth' });
  }, [made]);

  const run = async () => {
    compressStore.set({ copy: null });
    setApplied(null);
    const r = await compressCurrent(level, level === 'screen' && gray);
    if (!r || !content) return;
    compressStore.set({ copy: { ...r, level, madeFrom: content } });
    setMade((n) => n + 1);
  };
  const apply = async (r: CompressionResult) => {
    await applyCompressed(r.bytes);
    // The copy is dropped by the store once the document has really changed. A failed swap keeps the card.
    if (compressStore.get().copy) return;
    setApplied({ before: r.before, after: r.after, at: docStore.get().content });
    toast('The smaller version is now open. Undo brings the original back.', 'success');
  };
  return (
    <>
      <div role="radiogroup" aria-label="Compression level" className="space-y-2">
        {LEVELS.map((l) => (
          <button key={l} type="button" role="radio" aria-checked={l === level} onClick={() => setLevel(l)}
            className={cx('flex w-full items-center gap-3 rounded-xl p-3 text-left transition-colors', l === level ? 'bg-red-line/12 ring-2 ring-inset ring-red-line' : 'bg-ink-800 ring-1 ring-inset ring-line/6 hover:bg-ink-700')}>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold">{PRESETS[l].label}</span>
              <span className="block text-[13px] text-fog-400">{PRESETS[l].hint}</span>
            </span>
            {l === level && <Check size={18} className="text-red-soft" aria-hidden />}
          </button>
        ))}
      </div>
      {(8.27 * PRESETS[level].dpi) * (11.69 * PRESETS[level].dpi) > maxCanvasPixels && (
        <Hint>This device caps each image at {(maxCanvasPixels / 1e6).toFixed(1)} megapixels, so full-page images come out a little below {PRESETS[level].dpi} DPI.</Hint>
      )}
      {level === 'screen' && <Toggle label="Grayscale images" hint="Photos and scans lose their colour. Text and drawings keep theirs." checked={gray} onChange={setGray} />}
      <Button tone="primary" icon={Minimize2} wide onClick={() => void run()}>Compress</Button>
      {shown && <Result ref={card} result={shown.result} original={shown.original} name={name} page={current} onApply={() => void apply(shown.result)} />}
      {!shown && applied && applied.at === content && (
        <p role="status" data-testid="compress-applied" className="rise flex items-start gap-2 border-t border-line/6 pt-4 text-[13px] leading-relaxed text-fog-300">
          <Check size={16} strokeWidth={2.5} className="mt-0.5 shrink-0 text-ok" aria-hidden />
          <span>The open document is now the smaller version: {formatBytes(applied.after)}, was {formatBytes(applied.before)}. Save writes this one. Undo brings the original back.</span>
        </p>
      )}
    </>
  );
}

function Result({ result: r, original, name, page, onApply, ref }: {
  result: CompressionResult; original: Uint8Array<ArrayBuffer>; name: string; page: number; onApply(): void; ref: Ref<HTMLDivElement>;
}) {
  const saved = 1 - r.after / r.before;
  return (
    <div ref={ref} className="rise scroll-mt-1 space-y-4 border-t border-line/6 pt-4" data-testid="compress-result">
      <div>
        {/* Announced when it appears, and still a heading to jump to. */}
        <div role="status">
          <h3 className={cx('mb-1 flex items-center gap-1.5 text-[13px] font-semibold', r.improved ? 'text-ok' : 'text-fog-300')}>
            {r.improved && <Check size={15} strokeWidth={3} aria-hidden />}
            {r.improved ? 'A smaller copy is ready. Nothing is saved yet.' : 'No smaller copy was made.'}
          </h3>
        </div>
        <p className="text-2xl font-semibold tabular-nums tracking-tight">{formatBytes(r.after)}</p>
        <p className="text-[13px] text-fog-400">
          {r.improved
            ? `Was ${formatBytes(r.before)}. ${(saved * 100).toFixed(saved < 0.1 ? 1 : 0)}% smaller, ${r.imagesChanged} of ${r.imagesTotal} images re-encoded.`
            : 'Your file is already as small as this setting can make it, so it was left untouched.'}
        </p>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-ink-700"><div className="h-full rounded-full bg-red-line" style={{ width: `${Math.max(1, (r.after / r.before) * 100)}%` }} /></div>
      {r.improved && (
        <div className="space-y-2">
          <Button tone="primary" icon={Download} wide onClick={() => void downloadBlob(new Blob([r.bytes], { type: 'application/pdf' }), `${name}-small.pdf`)}>
            {isNative() ? 'Save the smaller copy to this device' : 'Download the smaller copy'}
          </Button>
          <Button icon={Replace} wide onClick={onApply}>Replace the open document with it</Button>
          <Hint>
            The open document is still the {formatBytes(r.before)} one. {isNative() ? 'Saving the copy' : 'Downloading'} leaves it that way.
            Replacing it makes Save and every later edit use the smaller version, and Undo brings the original back.
          </Hint>
        </div>
      )}
      {r.imagesTooLarge > 0 && (
        <Hint>{r.imagesTooLarge === 1 ? 'One image holds' : `${r.imagesTooLarge} images hold`} more pixels than this device can work on, and {r.imagesTooLarge === 1 ? 'was' : 'were'} left as {r.imagesTooLarge === 1 ? 'it is' : 'they are'}.</Hint>
      )}
      <div>
        <p className="mb-2 text-[13px] font-medium text-fog-200">Fits upload limits of</p>
        <ul className="flex flex-wrap gap-1.5">
          {SIZE_LIMITS.map((limit) => {
            const ok = r.after < limit;
            return (
              <li key={limit} className={cx('inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold tabular-nums', ok ? 'bg-ok/15 text-ok' : 'text-ink-500 line-through ring-1 ring-inset ring-line/6')}>
                {ok && <Check size={12} strokeWidth={3} aria-hidden />}{'< '}{limit < 1e6 ? `${limit / 1e3} KB` : `${limit / 1e6} MB`}
                <span className="sr-only">{ok ? 'fits' : 'too big'}</span>
              </li>
            );
          })}
        </ul>
        <Hint>Size limits differ between sites. Check the exact number your portal asks for.</Hint>
      </div>
      {r.improved && <CompareLoupe before={original} after={r.bytes} page={page} />}
    </div>
  );
}
