import { ScanText } from 'lucide-react';
import { getTextLines } from '../../core/pdfLoader';
import { usePages } from '../../store/documentStore';
import { setTool, useUi } from '../../store/uiStore';
import { useAsync } from '../hooks';
import { Button } from '../ui';

/** Searching and rewriting need text. On a page without any, usually a scan, this leads to OCR. */
export function ScanBanner() {
  const wanted = useUi((s) => s.tool === 'redact' || (s.tool === 'text' && s.textMode === 'edit'));
  const page = usePages()[useUi((s) => s.currentPage)];
  const lines = useAsync(() => (wanted && page ? getTextLines(page) : Promise.reject(new Error('not needed'))), [wanted, page?.sourceDocId, page?.sourcePageIndex]);
  if (!wanted || !lines || lines.length > 0) return null;
  return (
    <div role="status" data-testid="scan-banner" className="flex items-center gap-3 border-b border-line/8 bg-ink-900 py-2 pl-4 pr-3">
      <p className="min-w-0 flex-1 text-[13px] leading-snug text-fog-200">This page has no readable text. If it is a scan, OCR adds it.</p>
      <Button icon={ScanText} className="whitespace-nowrap" onClick={() => setTool('ocr')}>Run OCR</Button>
    </div>
  );
}
