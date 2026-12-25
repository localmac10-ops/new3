import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { useDoc, usePages } from '../../store/documentStore';
import { closeFind, findStore, useFind } from '../../store/findStore';
import { setTool, toast, useUi } from '../../store/uiStore';
import { cx, IconButton, inputClass, useBackToClose } from '../ui';

/** The search itself reads pages with pdf.js, which is on the device by the time a document is open. */
const engine = () => import('../../core/findEngine');
const failed = (err: unknown) => {
  console.error(err);
  toast('The search could not run. Close the find bar and open it again.', 'error');
};

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many.replace('#', String(n)));

/**
 * Find in the document. Sits under the top bar, where neither the tool sheet nor the keyboard reaches.
 * It only looks: nothing it does is saved, undone or exported.
 */
export function FindBar() {
  const query = useFind((s) => s.query);
  const count = useFind((s) => s.hits.length);
  const current = useFind((s) => s.current);
  const searching = useFind((s) => s.searching);
  const answers = useFind((s) => s.answers);
  const done = useFind((s) => s.pagesDone);
  const total = useFind((s) => s.pagesTotal);
  const withoutText = useFind((s) => s.pagesWithoutText);
  const unread = useFind((s) => s.pagesFailed);
  const focus = useFind((s) => s.focus);
  const pages = usePages();
  const edits = useDoc((s) => s.content?.textEdits);
  const bar = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useBackToClose(true, closeFind);

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, [focus]);

  // Typing searches after a short rest and goes to the first hit. A change to the pages or their text searches again at once and stays put.
  const searched = useRef<string | null>(null);
  const waiting = useRef<{ timer: ReturnType<typeof setTimeout>; run(): void } | null>(null);
  useEffect(() => {
    const typed = searched.current !== query;
    const first = searched.current === null;
    searched.current = query;
    const run = () => {
      waiting.current = null;
      void engine().then((e) => e.runFind(query, typed)).catch(failed);
    };
    waiting.current = { timer: setTimeout(run, typed && !first ? 180 : 0), run };
    return () => {
      if (waiting.current) clearTimeout(waiting.current.timer);
      waiting.current = null;
    };
  }, [query, pages, edits]);
  useEffect(() => () => void engine().then((e) => e.stopFind()).catch(() => undefined), []);

  // A tool sheet that rises over the hit the reader is at would hide it. The view follows, as it does for a hit off screen.
  const covered = useUi((s) => s.sheet?.cover ?? 0);
  useEffect(() => {
    const { hits, current: at } = findStore.get();
    if (covered > 0 && hits[at]) void engine().then((e) => e.showHit(hits[at])).catch(failed);
  }, [covered]);

  // Notices keep clear of the bar.
  useEffect(() => {
    const el = bar.current;
    if (!el) return;
    const root = document.documentElement.style;
    const ro = new ResizeObserver(() => root.setProperty('--find-h', `${el.offsetHeight}px`));
    ro.observe(el);
    return () => {
      ro.disconnect();
      root.removeProperty('--find-h');
    };
  }, []);

  // A long document takes a moment. The page count shows only then, so it does not flash by on a short one.
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!searching) return setSlow(false);
    const t = setTimeout(() => setSlow(true), 400);
    return () => clearTimeout(t);
  }, [searching]);

  const step = (by: 1 | -1) => {
    // Enter right after the last letter: search now instead of stepping through the hits of the word before.
    if (waiting.current) {
      clearTimeout(waiting.current.timer);
      return waiting.current.run();
    }
    void engine().then((e) => e.stepFind(by)).catch(failed);
  };

  const asked = query.trim() !== '';
  // The count on show is not final yet: letters were typed since, or pages are still being read.
  const pending = asked && (searching || answers !== query);
  const tally = !asked ? '' : count ? (current >= 0 ? `${current + 1} of ${count}` : `${count} found`) : pending ? 'Searching' : 'No matches';
  const note = !asked ? null
    : searching ? (slow ? `Searched ${done} of ${total} pages so far.` : null)
    : withoutText === total && total > 0 ? plural(total, 'This page has no text that can be read. Run OCR to search it.', 'This document has no text that can be read. Run OCR to search it.')
    : withoutText ? plural(withoutText, '1 page has no text that can be read. Run OCR to search it.', '# pages have no text that can be read. Run OCR to search them.')
    : null;
  const offerOcr = !searching && asked && withoutText > 0;

  return (
    <div ref={bar} role="search" aria-label="Find in document" className="z-20 shrink-0 border-b border-line/6 bg-ink-900 px-2 py-1.5 md:px-5">
      <div className="flex items-center md:ml-auto md:max-w-xl md:gap-1">
        <div className="relative mr-1 min-w-0 flex-1">
          <input
            ref={input}
            type="text"
            inputMode="search"
            enterKeyHint="search"
            autoCapitalize="none"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
            aria-label="Find in document"
            placeholder="Find in document"
            className={cx(inputClass, 'pr-[5.75rem]')}
            value={query}
            onChange={(e) => findStore.set({ query: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                step(e.shiftKey ? -1 : 1);
              } else if (e.key === 'Escape') {
                e.stopPropagation();
                closeFind();
              }
            }}
          />
          <span data-testid="find-count" aria-live="polite" aria-busy={pending} className={cx('pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 whitespace-nowrap text-[13px] tabular-nums text-fog-400 transition-opacity', pending && count > 0 && 'opacity-60')}>{tally}</span>
        </div>
        <IconButton icon={ChevronUp} label="Previous match" disabled={!count} onClick={() => step(-1)} />
        <IconButton icon={ChevronDown} label="Next match" disabled={!count} onClick={() => step(1)} />
        <IconButton icon={X} label="Close find" onClick={closeFind} />
      </div>
      {(note || unread > 0) && (
        <div data-testid="find-note" role="status" className="flex items-center gap-2 pl-1 text-[13px] leading-snug text-fog-300 md:ml-auto md:max-w-xl">
          <p className="min-w-0 flex-1 py-1.5">
            {note}
            {unread > 0 && !searching && ` ${plural(unread, '1 page could not be read.', '# pages could not be read.')}`}
          </p>
          {offerOcr && <button type="button" className="min-h-11 shrink-0 rounded-lg px-3 font-semibold text-red-soft hover:bg-line/6" onClick={() => setTool('ocr')}>Open OCR</button>}
        </div>
      )}
    </div>
  );
}
