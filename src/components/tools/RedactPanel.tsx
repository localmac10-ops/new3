import { useState } from 'react';
import { EyeOff, Search, ShieldCheck, Trash2, X } from 'lucide-react';
import type { RedactionAuditResult, RedactionBox } from '../../types/pdf';
import { liveMarks, livePages } from '../../core/docContent';
import { addItems, removeItems, requireContent, updateItems, useDoc } from '../../store/documentStore';
import { attempt, redactDocument } from '../../store/session';
import { toast, uiStore, useUi } from '../../store/uiStore';
import { getGlyphs, getTextLines } from '../../core/pdfLoader';
import { findMatches, literalPattern, makeMark, notYetMarked, PATTERNS, searchSummary, type PatternKey } from '../../core/redactionMarks';
import { runJob } from '../../workers/jobQueue';
import { useProfile } from '../hooks';
import { Button, Hint, IconButton, inputClass, Segmented, Slider } from '../ui';

export default function RedactPanel() {
  const content = useDoc((s) => s.content);
  const fill = useUi((s) => s.redactFill);
  const marks = content ? liveMarks(content) : [];
  const pages = new Set(marks.map((m) => m.pageId)).size;
  const { defaultRedactionDpi } = useProfile();
  const [dpi, setDpi] = useState<number>(defaultRedactionDpi);
  const [query, setQuery] = useState('');
  const [report, setReport] = useState<RedactionAuditResult | null>(null);
  const [confirm, setConfirm] = useState(false);

  const markAll = (re: RegExp, label: string) => attempt(() => runJob('Searching', async (job) => {
    let pagesWithoutText = 0;
    const found = (await job.each(livePages(requireContent()), async (page) => {
      const all = await getTextLines(page);
      if (!all.length) pagesWithoutText++;
      const lines = all.filter((l) => l.text.search(re) >= 0);
      if (!lines.length) return [];
      return findMatches(lines, await getGlyphs(page), re).map((m) => makeMark(page, m.rect, m.text, label, uiStore.get().redactFill));
    })).flat();
    const fresh = notYetMarked(found, liveMarks(requireContent()));
    if (fresh.length) addItems(`Mark ${label.toLowerCase()}`, fresh.map((item) => ({ layer: 'redactions' as const, item })));
    toast(searchSummary(fresh.length, found.length - fresh.length, pagesWithoutText));
    setReport(null);
  }));
  const paint = (redactFill: RedactionBox['fillColor']) => {
    uiStore.set({ redactFill });
    updateItems('Change fill', marks.map((m) => ({ layer: 'redactions', item: { ...m, fillColor: redactFill } })));
  };

  return (
    <>
      {report && <Report report={report} onMark={(t) => void markAll(literalPattern(t), 'Search')} />}
      <Hint>Drag over anything that must disappear, or search for it.</Hint>
      <form className="flex gap-2" onSubmit={(e) => {
        e.preventDefault();
        if (query.trim()) void markAll(literalPattern(query), 'Search');
      }}>
        <input aria-label="Text to redact" placeholder="Name, number, phrase" className={inputClass} value={query} onChange={(e) => setQuery(e.target.value)} />
        <Button type="submit" icon={Search}>Mark</Button>
      </form>
      <div className="flex flex-wrap gap-2">
        {(Object.keys(PATTERNS) as PatternKey[]).map((k) => (
          <Button key={k} className="min-h-10 px-3 text-[13px]" onClick={() => void markAll(PATTERNS[k].re, PATTERNS[k].label)}>{PATTERNS[k].label}</Button>
        ))}
      </div>
      <Segmented label="Cover with" value={fill} onChange={paint} options={[{ value: '#000000', label: 'Cover in black' }, { value: '#FFFFFF', label: 'Cover in white' }]} />
      {marks.length > 0 && (
        <div className="space-y-4 border-t border-line/6 pt-4">
          <p className="text-sm font-semibold">{marks.length} mark{marks.length === 1 ? '' : 's'} on {pages} page{pages === 1 ? '' : 's'}</p>
          <MarkList marks={marks} pageIds={content ? livePages(content).map((p) => p.id) : []} />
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
              <Button icon={Trash2} onClick={() => removeItems('Clear marks', marks.map((m) => m.id))}>Clear</Button>
              <Button tone="primary" icon={EyeOff} className="flex-1" onClick={() => setConfirm(true)}>Apply redaction</Button>
            </div>
          )}
        </div>
      )}
    </>
  );
}

function MarkList({ marks, pageIds }: { marks: RedactionBox[]; pageIds: string[] }) {
  const rows = marks.map((m) => ({ m, page: pageIds.indexOf(m.pageId) })).sort((a, b) => a.page - b.page);
  return (
    <ul aria-label="Marks" className="thin-scroll max-h-52 divide-y divide-line/6 overflow-y-auto rounded-xl bg-ink-950 ring-1 ring-inset ring-line/6">
      {rows.map(({ m, page }) => (
        <li key={m.id} className="flex items-center pl-3">
          <button type="button" className="min-w-0 flex-1 py-2 text-left" onClick={() => uiStore.set({ scrollTo: { page, at: Date.now() }, selectedId: m.id })}>
            <span className="block truncate text-sm">{m.matchedText ?? 'Picture or empty area'}</span>
            <span className="block text-xs text-fog-400">Page {page + 1}, {m.label}</span>
          </button>
          <IconButton icon={X} label={`Remove mark on page ${page + 1}`} onClick={() => removeItems('Remove mark', [m.id])} />
        </li>
      ))}
    </ul>
  );
}

function Report({ report, onMark }: { report: RedactionAuditResult; onMark(term: string): void }) {
  return (
    <div className="rise rounded-xl bg-ok/10 p-4 ring-1 ring-inset ring-ok/35" role="status" data-testid="audit-report">
      <p className="flex items-center gap-2 font-semibold text-ok"><ShieldCheck size={18} aria-hidden /> Verified Audit Shield</p>
      <p className="mt-1 text-[13px] text-fog-300">
        {report.pagesAudited} page{report.pagesAudited === 1 ? '' : 's'} checked at {new Date(report.auditedAt).toLocaleTimeString([], { timeStyle: 'short' })}. Redacted pages are {report.rasterDpiUsed} DPI images.
      </p>
      <ul className="mt-3 space-y-2">
        {report.checks.map((c) => (
          <li key={c.label} className="text-[13px] leading-snug"><span className="font-medium text-fog-100">{c.label}</span><span className="block text-fog-400">{c.detail}</span></li>
        ))}
      </ul>
      {report.elsewhere.length > 0 && (
        <div className="mt-3 border-t border-line/10 pt-3 text-[13px]">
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
