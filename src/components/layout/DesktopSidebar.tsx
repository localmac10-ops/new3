import { useEffect, useRef } from 'react';
import { PanelRightClose, PanelRightOpen } from 'lucide-react';
import { useDoc } from '../../store/documentStore';
import { setPrefs, usePrefs } from '../../store/prefsStore';
import { uiStore, useUi } from '../../store/uiStore';
import { cx, IconButton } from '../ui';
import { Thumb } from '../viewer/Thumb';

/** Page thumbnails beside the document, from 1024px up. */
export function DesktopSidebar() {
  const open = usePrefs((s) => s.thumbnails);
  return (
    <aside aria-label="Page thumbnails" className={cx('flex shrink-0 flex-col border-l border-line/6 bg-ink-900 max-lg:hidden', open ? 'w-[148px]' : 'w-[52px]')}>
      <div className="flex h-12 shrink-0 items-center justify-between px-1">
        {open && <h2 className="pl-3 text-[13px] font-semibold text-fog-300">Pages</h2>}
        <IconButton icon={open ? PanelRightClose : PanelRightOpen} label={open ? 'Hide thumbnails' : 'Show thumbnails'} aria-expanded={open} onClick={() => setPrefs({ thumbnails: !open })} />
      </div>
      {open && <Rail />}
    </aside>
  );
}

function Rail() {
  const pages = useDoc((s) => s.content?.pages) ?? [];
  const current = useUi((s) => s.currentPage);
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    list.current?.children[current]?.scrollIntoView({ block: 'nearest' });
  }, [current]);
  return (
    <ol ref={list} className="thin-scroll min-h-0 flex-1 space-y-1 overflow-y-auto px-3 pb-6">
      {pages.map((page, i) => (
        <li key={page.id} className="offscreen-skip">
          <button type="button" aria-label={`Go to page ${i + 1}`} aria-current={i === current ? 'page' : undefined}
            className={cx('w-full rounded-lg p-2 transition-colors', i === current ? 'bg-red-line/14 ring-2 ring-inset ring-red-line' : 'hover:bg-line/5')}
            onClick={() => uiStore.set({ scrollTo: { page: i, at: Date.now() } })}>
            <Thumb page={page} />
            <span className={cx('mt-1.5 block text-xs font-semibold tabular-nums', i === current ? 'text-fog-50' : 'text-fog-400')}>{i + 1}</span>
          </button>
        </li>
      ))}
    </ol>
  );
}
