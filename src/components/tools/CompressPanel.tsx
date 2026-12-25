import { useState } from 'react';
import { Check, Download, Minimize2 } from 'lucide-react';
import type { CompressionPreset } from '../../types/pdf';
import { PRESETS, SIZE_LIMITS, type CompressionResult } from '../../core/compressionEngine';
import { compressCurrent, downloadBlob, useCompressed as applyCompressed } from '../../store/session';
import { toast, useUi } from '../../store/uiStore';
import { useDoc } from '../../store/documentStore';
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
  const [out, setOut] = useState<{ result: CompressionResult; original: Uint8Array<ArrayBuffer>; for: typeof content } | null>(null);
  const shown = out && out.for === content ? out : null; // edits make an old result stale

  const run = async () => {
    setOut(null);
    const r = await compressCurrent(level, level === 'screen' && gray);
    if (r) setOut({ ...r, for: content });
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
      {shown && <Result {...shown} name={name} page={current} onApplied={() => setOut(null)} />}
    </>
  );
}

function Result({ result: r, original, name, page, onApplied }: {
  result: CompressionResult; original: Uint8Array<ArrayBuffer>; name: string; page: number; onApplied(): void;
}) {
  const saved = 1 - r.after / r.before;
  return (
    <div className="rise space-y-4 border-t border-line/6 pt-4" data-testid="compress-result">
      <div>
        <p className="text-2xl font-semibold tabular-nums tracking-tight">{formatBytes(r.after)}</p>
        <p className="text-[13px] text-fog-400">
          {r.improved
            ? `Was ${formatBytes(r.before)}. ${(saved * 100).toFixed(saved < 0.1 ? 1 : 0)}% smaller, ${r.imagesChanged} of ${r.imagesTotal} images re-encoded.`
            : 'Your file is already as small as this setting can make it, so it was left untouched.'}
        </p>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-ink-700"><div className="h-full rounded-full bg-red-line" style={{ width: `${Math.max(1, (r.after / r.before) * 100)}%` }} /></div>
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
      </div>
      {r.improved && (
        <>
          <CompareLoupe before={original} after={r.bytes} page={page} />
          <div className="flex gap-2">
            <Button className="flex-1" onClick={() => void applyCompressed(r.bytes).then(() => {
              onApplied();
              toast('The smaller version is now open. Undo brings the original back.', 'success');
            })}>Keep editing it</Button>
            <Button tone="primary" icon={Download} className="flex-1" onClick={() => void downloadBlob(new Blob([r.bytes], { type: 'application/pdf' }), `${name}-small.pdf`)}>{isNative() ? 'Save to device' : 'Download'}</Button>
          </div>
        </>
      )}
      <Hint>Size limits differ between sites. Check the exact number your portal asks for.</Hint>
    </div>
  );
}
