import { useEffect, useState } from 'react';
import { Download, FolderOpen, House, Leaf, Redo2, Search, Settings, Undo2, WifiOff } from 'lucide-react';
import { redo, undo, useDoc, usePages } from '../../store/documentStore';
import { closeFind, findStore, forgetFind, openFind, useFind } from '../../store/findStore';
import { setTool, toast, uiStore, useUi } from '../../store/uiStore';
import { usePwa } from '../../store/pwaStore';
import { useProfile } from '../hooks';
import { Button, cx, IconButton } from '../ui';
import { FindBar } from './FindBar';
import { PageDialog } from './PageDialog';

export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden>
      <path d="M9 4h9.5L25 10.5V26a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z" fill="#CCD5E3" />
      <path d="M18.5 4 25 10.5h-4.5a2 2 0 0 1-2-2z" fill="#8B9AB3" />
      <rect x="3" y="15.5" width="26" height="3" rx=".6" fill="#E5283C" />
    </svg>
  );
}

/** Finding happens on the pages, so the page grid makes way for them. */
function startFind(): void {
  if (uiStore.get().tool === 'pages') setTool('select');
  openFind();
}

const isTyping = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

export function TopBar({ onOpen, onHome }: { onOpen(): void; onHome(): void }) {
  const name = useDoc((s) => s.name);
  const open = useDoc((s) => s.content !== null);
  const canUndo = useDoc((s) => s.undo.length > 0);
  const canRedo = useDoc((s) => s.redo.length > 0);
  const pages = usePages().length;
  const current = useUi((s) => s.currentPage);
  const online = usePwa((s) => s.online);
  const { tier } = useProfile();
  const page = Math.min(current + 1, pages);
  const finding = useFind((s) => s.open);
  const [asking, setAsking] = useState(false);

  // Ctrl+F or Cmd+F finds in the document instead of in the app's buttons. Escape puts the bar away from anywhere but a text field.
  useEffect(() => {
    if (!open) {
      forgetFind();
      return setAsking(false);
    }
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('[role="dialog"]')) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        startFind();
      } else if (e.key === 'Escape' && findStore.get().open && !isTyping(e.target) && !uiStore.get().selectedId && !uiStore.get().pendingSignature) closeFind();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const step = (fn: () => string | null, verb: string) => {
    uiStore.set({ selectedId: null });
    const label = fn();
    if (label) toast(`${verb}: ${label}`);
  };
  return (
    <>
    {/* On a phone every button is a full 44 px wide, so they stand shoulder to shoulder and the name gets what is left. */}
    <header className="z-20 flex h-14 shrink-0 items-center border-b border-line/6 bg-ink-900 pl-1 pr-2 pt-[env(safe-area-inset-top)] box-content md:gap-1 md:pl-5">
      <span className={cx('mr-2', open ? 'max-md:hidden' : 'max-md:ml-3')}><Logo /></span>
      {open && <IconButton icon={House} label="Home" onClick={onHome} />}
      <div className="min-w-0 flex-1">
        {/* A long name takes a second line on a phone before it is cut. */}
        <p data-testid="doc-name" title={open ? name : undefined} className={cx('font-semibold', open ? 'text-[14px] leading-[17px] [overflow-wrap:anywhere] max-md:line-clamp-2 md:truncate md:text-[15px] md:leading-tight' : 'truncate text-[15px] leading-tight')}>{open ? name : 'Redline'}</p>
        {open && (
          <p className="mt-0.5 flex items-center gap-2 text-xs text-fog-400">
            {/* The counter is small. The area around it, up over the name, takes the tap too. */}
            <button type="button" aria-label={`Page ${page} of ${pages}. Go to a page`} title="Go to a page" onClick={() => setAsking(true)}
              className="relative -ml-1 whitespace-nowrap rounded bg-line/6 px-1.5 font-semibold tabular-nums text-fog-200 transition-colors before:absolute before:-inset-x-2 before:-bottom-3 before:-top-8 hover:bg-line/12">
              {page} / {pages}
            </button>
            {tier === 'eco' && <span className="inline-flex items-center gap-1" title="Eco Mode: draws fewer pages at a time, to save memory"><Leaf size={12} aria-hidden /><span className="max-md:sr-only">Eco</span></span>}
            {!online && <span className="inline-flex items-center gap-1 text-ok"><WifiOff size={12} aria-hidden /><span className="max-md:sr-only">Offline</span></span>}
          </p>
        )}
      </div>
      {open && (
        <>
          {/* On a phone they show while there is something to undo or redo, and leave their room to the name otherwise. */}
          <IconButton icon={Undo2} label="Undo" disabled={!canUndo} className={cx(!canUndo && 'max-md:hidden')} onClick={() => step(undo, 'Undid')} />
          <IconButton icon={Redo2} label="Redo" disabled={!canRedo} className={cx(!canRedo && 'max-md:hidden')} onClick={() => step(redo, 'Redid')} />
          <IconButton icon={FolderOpen} label="Open another file" className="max-md:hidden" onClick={onOpen} />
          <IconButton icon={Search} label="Find in document" active={finding} onClick={() => (finding ? closeFind() : startFind())} />
        </>
      )}
      <IconButton icon={Settings} label="Settings" onClick={() => uiStore.set({ modal: 'settings' })} />
      {open && (
        <Button tone="primary" icon={Download} aria-label="Save" className="ml-1 max-md:w-11 max-md:px-0" onClick={() => uiStore.set({ modal: 'export' })}>
          <span className="max-md:hidden">Save</span>
        </Button>
      )}
    </header>
    {open && finding && <FindBar />}
    {open && asking && <PageDialog onClose={() => setAsking(false)} />}
    </>
  );
}
