import { useState } from 'react';
import { EyeOff, Search, ShieldCheck, Trash2 } from 'lucide-react';
import { addObjects, removeObjects, requireContent, useDoc } from '../../store/documentStore';
import { attempt, redactDocument } from '../../store/session';
import { toast } from '../../store/uiStore';
import { getGlyphs, getTextLines } from '../../core/pdfLoader';
import { findMatches, literalPattern, makeMark, PATTERNS, type PatternKey } from '../../engines/redactionMarks';
import type { AuditReport } from '../../engines/redactionEngine';
import { runJob } from '../../workers/jobQueue';
import { useProfile } from '../hooks';
import { Button, Hint, inputClass, Slider } from '../ui';

export default function RedactPanel() {
  const objects = useDoc((s) => s.content?.objects);
  const marks = (objects ?? []).filter((o) => o.kind === 'redact');
  const pages = new Set(marks.map((m) => m.pageId)).size;
  const { defaultRedactionDpi } = useProfile();
  const [dpi, setDpi] = useState(defaultRedactionDpi);
  const [query, setQuery] = useState('');
  const [report, setReport] = useState<AuditReport | null>(null);
  const [confirm, setConfirm] = useState(false);

  const markAll = (re: RegExp, what: string) => attempt(() => runJob('Searching', async (job) => {
    const found = (await job.each(requireContent().pages, async (page) => {
      const lines = (await getTextLines(page)).filter((l) => l.text.search(re) >= 0);
      if (!lines.length) return [];
      return findMatches(lines, await getGlyphs(page), re).map((m) => makeMark(page, m.rect, m.text));
    })).flat();
    if (found.length) addObjects(`Mark ${what}`, found);
    toast(found.length ? `Marked ${found.length} match${found.length === 1 ? '' : 'es'}. Check them before applying.` : 'No matches. Scanned pages need OCR first.');
    setReport(null);
  }));

  return (
    <>
      {report && <Report report={report} onMark={(t) => void markAll(literalPattern(t), 'text')} />}
      <Hint>Drag over anything that must disappear, or search for it.</Hint>
      <form className="flex gap-2" onSubmit={(e) => {
        e.preventDefault();
        if (query.trim()) void markAll(literalPattern(query), 'text');
      }}>
        <input aria-label="Text to redact" placeholder="Name, number, phrase" className={inputClass} value={query} onChange={(e) => setQuery(e.target.value)} />
        <Button type="submit" icon={Search}>Mark</Button>
      </form>
      <div className="flex flex-wrap gap-2">
        {(Object.keys(PATTERNS) as PatternKey[]).map((k) => (
          <Button key={k} className="min-h-10 px-3 text-[13px]" onClick={() => void markAll(PATTERNS[k].re, PATTERNS[k].label)}>{PATTERNS[k].label}</Button>
        ))}
      </div>
      {marks.length > 0 && (
        <div className="space-y-4 border-t border-white/6 pt-4">
          <p className="text-sm font-semibold">{marks.length} mark{marks.length === 1 ? '' : 's'} on {pages} page{pages === 1 ? '' : 's'}</p>
          <Slider label="Sharpness of redacted pages" min={100} max={300} step={10} value={dpi} format={(v) => `${v} DPI`} onChange={setDpi} />
          {confirm ? (
            <div className="space-y-3 rounded-xl bg-red-line/10 p-4 ring-1 ring-inset ring-red-line/40">
              <p className="text-sm leading-relaxed">Marked pages become images, and document metadata, attachments and undo history are erased. This cannot be undone. Your original file stays as it is.</p>
              <div className="flex gap-2">
                <Button className="flex-1" onClick={() => setConfirm(false)}>Keep editing</Button>
                <Button tone="primary" className="flex-1" onClick={() => {
                  setConfirm(false);
                  void redactDocument(dpi).then((r) => r && setReport(r));
                }}>Redact now</Button>
              </div>
            </div>
          ) : (
            <div className="flex gap-2">
              <Button icon={Trash2} onClick={() => removeObjects('Clear marks', marks.map((m) => m.id))}>Clear</Button>
              <Button tone="primary" icon={EyeOff} className="flex-1" onClick={() => setConfirm(true)}>Apply redaction</Button>
            </div>
          )}
        </div>
      )}
    </>
  );
}

function Report({ report, onMark }: { report: AuditReport; onMark(term: string): void }) {
  return (
    <div className="rise rounded-xl bg-ok/10 p-4 ring-1 ring-inset ring-ok/35" role="status" data-testid="audit-report">
      <p className="flex items-center gap-2 font-semibold text-ok"><ShieldCheck size={18} aria-hidden /> Audit passed</p>
      <ul className="mt-3 space-y-2">
        {report.checks.map((c) => (
          <li key={c.label} className="text-[13px] leading-snug"><span className="font-medium text-fog-100">{c.label}</span><span className="block text-fog-400">{c.detail}</span></li>
        ))}
      </ul>
      {report.elsewhere.length > 0 && (
        <div className="mt-3 border-t border-white/10 pt-3 text-[13px]">
          <p className="font-medium text-fog-100">The same text is still readable elsewhere</p>
          {report.elsewhere.slice(0, 5).map((e) => (
            <p key={e.term} className="mt-1 flex items-center justify-between gap-2 text-fog-300">
              <span className="min-w-0 truncate">“{e.term}” on page {e.pages.map((p) => p + 1).join(', ')}</span>
              <Button className="min-h-9 px-3 text-[13px]" onClick={() => onMark(e.term)}>Mark it</Button>
            </p>
          ))}
        </div>
      )}
    </div>
  );
}
