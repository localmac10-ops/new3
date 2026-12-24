import { Download, FolderOpen, House, Leaf, Redo2, Settings, Undo2, WifiOff } from 'lucide-react';
import { redo, undo, useDoc } from '../../store/documentStore';
import { toast, uiStore, useUi } from '../../store/uiStore';
import { usePwa } from '../../store/pwaStore';
import { useProfile } from '../hooks';
import { Button, cx, IconButton } from '../ui';

export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden>
      <path d="M9 4h9.5L25 10.5V26a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z" fill="#CCD5E3" />
      <path d="M18.5 4 25 10.5h-4.5a2 2 0 0 1-2-2z" fill="#8B9AB3" />
      <rect x="3" y="15.5" width="26" height="3" rx=".6" fill="#E5283C" />
    </svg>
  );
}

export function TopBar({ onOpen, onHome }: { onOpen(): void; onHome(): void }) {
  const name = useDoc((s) => s.name);
  const open = useDoc((s) => s.content !== null);
  const canUndo = useDoc((s) => s.undo.length > 0);
  const canRedo = useDoc((s) => s.redo.length > 0);
  const pages = useDoc((s) => s.content?.pages.length ?? 0);
  const current = useUi((s) => s.currentPage);
  const online = usePwa((s) => s.online);
  const { tier } = useProfile();
  const page = Math.min(current + 1, pages);
  const step = (fn: () => string | null, verb: string) => {
    uiStore.set({ selectedId: null });
    const label = fn();
    if (label) toast(`${verb}: ${label}`);
  };
  return (
    <header className="z-20 flex h-14 shrink-0 items-center gap-1 border-b border-line/6 bg-ink-900 pl-1 pr-2 pt-[env(safe-area-inset-top)] box-content md:pl-5">
      <span className={cx('mr-2', open ? 'max-md:hidden' : 'max-md:ml-3')}><Logo /></span>
      {open && <IconButton icon={House} label="Home" onClick={onHome} />}
      <div className="min-w-0 flex-1">
        <p className="truncate text-[15px] font-semibold leading-tight">{open ? name : 'Redline'}</p>
        {open && (
          <p className="mt-0.5 flex items-center gap-2 text-xs text-fog-400">
            <span className="whitespace-nowrap font-semibold tabular-nums text-fog-200" aria-label={`Page ${page} of ${pages}`}>{page} / {pages}</span>
            {tier === 'eco' && <span className="inline-flex items-center gap-1" title="Eco Mode: fewer live pages, lighter graphics"><Leaf size={12} aria-hidden /><span className="max-md:sr-only">Eco</span></span>}
            {!online && <span className="inline-flex items-center gap-1 text-ok"><WifiOff size={12} aria-hidden /><span className="max-md:sr-only">Offline</span></span>}
          </p>
        )}
      </div>
      {open && (
        <>
          <IconButton icon={Undo2} label="Undo" disabled={!canUndo} onClick={() => step(undo, 'Undid')} />
          <IconButton icon={Redo2} label="Redo" disabled={!canRedo} onClick={() => step(redo, 'Redid')} />
          <IconButton icon={FolderOpen} label="Open another file" className="max-md:hidden" onClick={onOpen} />
        </>
      )}
      <IconButton icon={Settings} label="Settings" onClick={() => uiStore.set({ modal: 'settings' })} />
      {open && (
        <Button tone="primary" icon={Download} aria-label="Save" className="ml-1 max-md:w-11 max-md:px-0" onClick={() => uiStore.set({ modal: 'export' })}>
          <span className="max-md:hidden">Save</span>
        </Button>
      )}
    </header>
  );
}
