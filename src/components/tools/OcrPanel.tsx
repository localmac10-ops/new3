import { useState } from 'react';
import { Copy, Download, ScanText } from 'lucide-react';
import type { OcrLang } from '../../types/workers';
import type { OcrOutcome } from '../../engines/ocrEngine';
import { requireContent, useDoc } from '../../store/documentStore';
import { attempt, downloadBlob, ocrCurrent } from '../../store/session';
import { toast, useUi } from '../../store/uiStore';
import { useProfile } from '../hooks';
import { Button, Hint, Segmented, Slider, Toggle } from '../ui';

type LangChoice = 'eng' | 'hin' | 'both';
const LANGS: Record<LangChoice, OcrLang[]> = { eng: ['eng'], hin: ['hin'], both: ['hin', 'eng'] };

export default function OcrPanel() {
  const { defaultOcrDpi, recommendedBatchSize, maxCanvasPixels } = useProfile();
  const count = useDoc((s) => s.content?.pages.length ?? 0);
  const name = useDoc((s) => s.name);
  const current = useUi((s) => s.currentPage);
  const [lang, setLang] = useState<LangChoice>('both');
  const [scope, setScope] = useState<'all' | 'current'>('all');
  const [dpi, setDpi] = useState(defaultOcrDpi);
  const [skip, setSkip] = useState(true);
  const [out, setOut] = useState<OcrOutcome | null>(null);

  const run = async () => {
    setOut(null);
    const targets = scope === 'current' ? [Math.min(current, count - 1)] : requireContent().pages.map((_, i) => i);
    const result = await ocrCurrent(targets, { langs: LANGS[lang], dpi, skipTextPages: skip });
    if (!result) return;
    setOut(result);
    if (result.pagesDone === 0) toast('Every page already has selectable text.');
    else toast(`Text layer added to ${result.pagesDone} page${result.pagesDone === 1 ? '' : 's'}.`, 'success');
  };
  return (
    <>
      <Segmented label="Language" value={lang} onChange={setLang} options={[{ value: 'both', label: 'हिन्दी + English' }, { value: 'hin', label: 'हिन्दी' }, { value: 'eng', label: 'English' }]} />
      <Segmented label="Pages" value={scope} onChange={setScope} options={[{ value: 'all', label: 'Whole document' }, { value: 'current', label: `Page ${Math.min(current + 1, count)}` }]} />
      <Slider label="Scan sharpness" min={120} max={300} step={10} value={dpi} format={(v) => `${v} DPI`} onChange={setDpi} />
      {(8.27 * dpi) * (11.69 * dpi) > maxCanvasPixels && <Hint>This device caps pages at {(maxCanvasPixels / 1e6).toFixed(1)} megapixels, so A4 pages will be read at a lower DPI.</Hint>}
      <Toggle label="Skip pages with text" hint="Only read pages that are pictures" checked={skip} onChange={setSkip} />
      <Button tone="primary" icon={ScanText} wide onClick={() => void run()}>Recognise text</Button>
      {scope === 'all' && count > recommendedBatchSize && <Hint>Long document. This device does best with about {recommendedBatchSize} pages at a time. You can cancel at any point.</Hint>}
      {out && out.pagesDone > 0 && (
        <div className="space-y-3 border-t border-white/6 pt-4">
          <p className="text-[13px] text-fog-300">Average confidence {Math.round(out.confidence)}%{out.pagesSkipped > 0 && `, ${out.pagesSkipped} page${out.pagesSkipped === 1 ? '' : 's'} skipped`}</p>
          <textarea readOnly rows={8} aria-label="Recognised text" className="thin-scroll w-full rounded-lg bg-ink-950 p-3 text-sm leading-relaxed ring-1 ring-inset ring-white/8" value={out.text} />
          <div className="flex gap-2">
            <Button icon={Copy} className="flex-1" onClick={() => void attempt(async () => {
              await navigator.clipboard.writeText(out.text);
              toast('Text copied.', 'success');
            })}>Copy</Button>
            <Button icon={Download} className="flex-1" onClick={() => downloadBlob(new Blob([out.text], { type: 'text/plain;charset=utf-8' }), `${name}.txt`)}>Save .txt</Button>
          </div>
        </div>
      )}
      <Hint>Runs on this device. Tables, handwriting and very blurry photos may come out wrong, so check names and numbers.</Hint>
    </>
  );
}
