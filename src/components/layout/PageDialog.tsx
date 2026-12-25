import { useEffect, useId, useRef, useState } from 'react';
import { Copy } from 'lucide-react';
import { copyText } from '../../core/clipboard';
import { docStore, usePages } from '../../store/documentStore';
import { setTool, toast, uiStore, useUi } from '../../store/uiStore';
import { Button, Hint, inputClass, Labeled, Modal } from '../ui';

/** Opened from the page counter: jump to a page by its number, or take the text of the page in view along. */
export function PageDialog({ onClose }: { onClose(): void }) {
  const pages = usePages();
  const count = pages.length;
  const current = Math.min(useUi((s) => s.currentPage), count - 1);
  const [value, setValue] = useState('');
  const [wrong, setWrong] = useState(false);
  const [noText, setNoText] = useState(false);
  const [busy, setBusy] = useState(false);
  const form = useId();
  const field = useRef<HTMLInputElement>(null);
  // After the dialog has taken the focus for itself.
  useEffect(() => field.current?.focus(), []);

  const byTouch = window.matchMedia('(pointer: coarse)').matches;
  const range = count === 1 ? 'This document has one page.' : `This document has pages 1 to ${count}.`;
  const go = () => {
    const n = /^\d+$/.test(value.trim()) ? Number(value) : 0;
    if (n < 1 || n > count) return setWrong(true);
    // The page grid has no place to scroll to.
    if (uiStore.get().tool === 'pages') setTool('select');
    uiStore.set({ scrollTo: { page: n - 1, at: Date.now() } });
    onClose();
  };
  const copy = async () => {
    const content = docStore.get().content;
    const page = pages[current];
    if (!content || !page || busy) return;
    setBusy(true);
    try {
      const { pageTextToCopy } = await import('../../core/findEngine');
      const text = await pageTextToCopy(page, content).catch((err: unknown) => {
        console.warn(err);
        throw new Error(`The text of page ${current + 1} could not be read.`);
      });
      if (!text) return setNoText(true);
      await copyText(text);
      toast(`Copied the text of page ${current + 1}.`, 'success');
      onClose();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Go to page" onClose={onClose}>
      <form id={form} className="space-y-2" onSubmit={(e) => {
        e.preventDefault();
        go();
      }}>
        <Labeled label="Page number">
          <span className="flex gap-2">
            <input
              ref={field} type="text" inputMode="numeric" pattern="[0-9]*" enterKeyHint="go" autoComplete="off" className={inputClass}
              placeholder={String(current + 1)} aria-invalid={wrong} aria-describedby={`${form}-range`} value={value}
              onChange={(e) => {
                setValue(e.target.value);
                setWrong(false);
              }}
            />
            <Button type="submit" tone="primary" className="shrink-0 px-6">Go</Button>
          </span>
        </Labeled>
        <p id={`${form}-range`} role={wrong ? 'alert' : undefined} className={wrong ? 'text-[13px] leading-relaxed text-red-soft' : 'text-[13px] leading-relaxed text-fog-400'}>
          {wrong && count > 1 ? `Type a number from 1 to ${count}.` : range} You are on page {current + 1}.
        </p>
      </form>
      <div className="space-y-2 border-t border-line/6 pt-4">
        <Button icon={Copy} wide disabled={busy} onClick={() => void copy()}>{"Copy this page's text"}</Button>
        {noText
          ? <p role="status" data-testid="no-page-text" className="text-[13px] leading-relaxed text-fog-200">Page {current + 1} has no text that can be read. If it is a scan, OCR can add the text.</p>
          : <Hint>Takes all text of page {current + 1}, to paste somewhere else. To copy only a part, {byTouch ? 'press and hold a word on the page.' : 'drag over it on the page and copy it there.'}</Hint>}
      </div>
    </Modal>
  );
}
