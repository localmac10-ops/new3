import { useRef, useState } from 'react';
import { CircleCheck, CloudDownload, Copy, Download, ScanText } from 'lucide-react';
import type { OcrLanguage } from '../../types/pdf';
import type { OcrLang } from '../../types/workers';
import type { OcrOutcome } from '../../core/ocrEngine';
import { useDoc, usePages } from '../../store/documentStore';
import { attempt, downloadBlob, ocrCurrent } from '../../store/session';
import { toast, useUi } from '../../store/uiStore';
import { parseRanges } from '../../core/pageOrder';
import { storedLanguages } from '../../core/selfTest';
import { isNative } from '../../core/native';
import { useAsync, useProfile } from '../hooks';
import { Button, Hint, inputClass, Labeled, Segmented, Slider, Toggle } from '../ui';

const MODELS: Record<OcrLanguage, OcrLang[]> = { eng: ['eng'], hin: ['hin'], 'eng+hin': ['hin', 'eng'] };
const LANG_NAME: Record<OcrLang, string> = { eng: 'English', hin: 'Hindi' };

export default function OcrPanel() {
  const { defaultOcrDpi, recommendedBatchSize, maxCanvasPixels } = useProfile();
  const pages = usePages();
  const count = pages.length;
  const name = useDoc((s) => s.name);
  const current = useUi((s) => s.currentPage);
  const [lang, setLang] = useState<OcrLanguage>('eng+hin');
  const [scope, setScope] = useState<'all' | 'current' | 'range'>('all');
  const [range, setRange] = useState('');
  const [dpi, setDpi] = useState<number>(defaultOcrDpi);
  const [skip, setSkip] = useState(true);
  const [out, setOut] = useState<OcrOutcome | null>(null);
  const [runs, setRuns] = useState(0);
  const stored = useAsync(storedLanguages, [runs]);
  const textBox = useRef<HTMLTextAreaElement>(null);
  const native = isNative();

  const run = async () => {
    setOut(null);
    const targets = await attempt(async () => {
      if (scope === 'current') return [Math.min(current, count - 1)];
      if (scope === 'range') return [...new Set(parseRanges(range, count).flat())].sort((a, b) => a - b);
      return pages.map((_, i) => i);
    });
    if (!targets) return;
    const result = await ocrCurrent(targets, { language: lang, dpi, skipTextPages: skip });
    setRuns((n) => n + 1);
    if (!result) return;
    setOut(result);
    if (result.pagesFailed.length) toast(`Page ${result.pagesFailed.join(', ')} could not be read on this device. Try a lower scan sharpness for ${result.pagesFailed.length === 1 ? 'it' : 'them'}.`, 'error');
    if (result.pagesDone === 0) toast('Every page already has selectable text.');
    else toast(`Text layer added to ${result.pagesDone} page${result.pagesDone === 1 ? '' : 's'}.`, 'success');
  };
  return (
    <>
      <Segmented label="Language" value={lang} onChange={setLang} options={[{ value: 'eng+hin', label: 'हिन्दी + English' }, { value: 'hin', label: 'हिन्दी' }, { value: 'eng', label: 'English' }]} />
      {stored && (
        <ul className="space-y-1.5 text-[13px]" aria-label="Language data">
          {MODELS[lang].map((l) => {
            // The Android app carries both models in its package.
            const ready = native || stored.includes(l);
            const Icon = ready ? CircleCheck : CloudDownload;
            return (
              <li key={l} data-stored={ready} className="flex items-center gap-2 text-fog-300">
                <Icon size={15} className={ready ? 'text-ok' : 'text-fog-400'} aria-hidden />
                {LANG_NAME[l]}: {native ? 'included in the app' : ready ? 'stored on this device' : 'downloads once, then works offline'}
              </li>
            );
          })}
        </ul>
      )}
      <Segmented label="Pages" value={scope} onChange={setScope} options={[{ value: 'all', label: 'All pages' }, { value: 'current', label: `Page ${Math.min(current + 1, count)}` }, { value: 'range', label: 'Range' }]} />
      {scope === 'range' && <Labeled label={`Pages to read, out of ${count}`}><input className={inputClass} placeholder="1-3, 5, 8-" value={range} onChange={(e) => setRange(e.target.value)} /></Labeled>}
      <Slider label="Scan sharpness" min={120} max={300} step={10} value={dpi} format={(v) => `${v} DPI`} onChange={setDpi} />
      {(8.27 * dpi) * (11.69 * dpi) > maxCanvasPixels && <Hint>This device caps pages at {(maxCanvasPixels / 1e6).toFixed(1)} megapixels, so A4 pages will be read at a lower DPI.</Hint>}
      <Toggle label="Skip pages with text" hint="Only read pages that are pictures" checked={skip} onChange={setSkip} />
      <Button tone="primary" icon={ScanText} wide onClick={() => void run()}>Recognise text</Button>
      {scope !== 'current' && count > recommendedBatchSize && <Hint>Long document. This device does best with about {recommendedBatchSize} pages at a time. You can cancel at any point.</Hint>}
      {out && out.pagesDone > 0 && (
        <div className="space-y-3 border-t border-line/6 pt-4">
          <p className="text-[13px] text-fog-300">Average confidence {Math.round(out.confidence)}%{out.pagesSkipped > 0 && `, ${out.pagesSkipped} page${out.pagesSkipped === 1 ? '' : 's'} skipped`}</p>
          <textarea ref={textBox} readOnly rows={8} aria-label="Recognised text" className="thin-scroll w-full rounded-lg bg-ink-950 p-3 text-sm leading-relaxed ring-1 ring-inset ring-line/8" value={out.text} />
          <div className="flex gap-2">
            <Button icon={Copy} className="flex-1" onClick={() => void attempt(async () => {
              await copyText(out.text, textBox.current);
              toast('Text copied.', 'success');
            })}>Copy all</Button>
            <Button icon={Download} className="flex-1" onClick={() => void downloadBlob(new Blob([out.text], { type: 'text/plain;charset=utf-8' }), `${name}.txt`)}>{native ? 'Save .txt' : 'Download .txt'}</Button>
          </div>
        </div>
      )}
      <Hint>Runs on this device. Tables, handwriting and very blurry photos may come out wrong, so check names and numbers.</Hint>
    </>
  );
}

/** Some WebViews refuse the clipboard API. Copying the selection of a text field still works there. */
async function copyText(text: string, field: HTMLTextAreaElement | null): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    field?.select();
    if (!field || !document.execCommand('copy')) throw new Error('Copying is blocked here. Select the text and copy it by hand.');
    field.setSelectionRange(0, 0);
  }
}
