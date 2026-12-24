import { useEffect } from 'react';
import { TOOLS, toolInfo } from '../tools';
import { setTool, uiStore, useUi, type ToolId } from '../store/uiStore';
import { BottomNav } from './BottomNav';
import { BottomSheet, type Snap } from './BottomSheet';
import { DesktopSidebar } from './DesktopSidebar';
import { DocumentActions } from './DocumentActions';
import { OrganizeGrid } from './OrganizeGrid';
import { PdfViewport } from './PdfViewport';
import { ToolPanel } from './ToolPanel';
import { useIsDesktop } from './hooks';

/** Tools used mostly on the page itself start with a low sheet. */
const LOW: ToolId[] = ['annotate', 'text', 'forms'];
const SHEET_PAD: Record<Snap, string> = { peek: '24vh', half: '50vh', full: '50vh' };

export default function Workspace({ onOpen }: { onOpen(): void }) {
  const desktop = useIsDesktop();
  const tool = useUi((s) => s.tool);
  const grid = useUi((s) => s.toolGridOpen);
  const selected = useUi((s) => s.selectedId);
  const snap: Snap = LOW.includes(tool) && !selected ? 'peek' : 'half';

  // Keep the edited object in view when the sheet rises over the lower half of the screen.
  useEffect(() => {
    if (desktop || !selected) return;
    const t = setTimeout(() => {
      const el = document.querySelector(`[data-object-id="${selected}"]`);
      const view = document.querySelector('[data-testid="viewport"]');
      const sheet = document.querySelector('[data-snap]');
      if (!el || !view || !sheet) return;
      const over = el.getBoundingClientRect().bottom + 48 - sheet.getBoundingClientRect().top;
      if (over > 0) view.scrollBy({ top: over, behavior: 'smooth' });
    }, 340);
    return () => clearTimeout(t);
  }, [desktop, selected]);

  const stage = tool === 'organize' ? <OrganizeGrid /> : <PdfViewport />;
  if (desktop) {
    return (
      <main className="flex min-h-0 flex-1">
        <DesktopSidebar onOpen={onOpen} />
        {stage}
      </main>
    );
  }
  const style = {
    '--nav-h': 'calc(61px + env(safe-area-inset-bottom))',
    '--sheet-pad': tool === 'view' ? '0px' : SHEET_PAD[snap],
  } as React.CSSProperties;
  return (
    <main className="flex min-h-0 flex-1 flex-col" style={style}>
      {stage}
      {tool !== 'view' && !grid && (
        <BottomSheet key={tool} title={toolInfo(tool).label} initial={snap} aboveNav onClose={() => setTool('view')}>
          <ToolPanel tool={tool} />
        </BottomSheet>
      )}
      {grid && (
        <BottomSheet title="All tools" initial="half" aboveNav onClose={() => uiStore.set({ toolGridOpen: false })}>
          <div className="grid grid-cols-3 gap-2 pb-4 pt-1">
            {TOOLS.filter((t) => t.id !== 'view').map(({ id, label, icon: Icon }) => (
              <button key={id} type="button" onClick={() => setTool(id)}
                className="flex min-h-20 flex-col items-center justify-center gap-2 rounded-xl bg-ink-800 text-[13px] font-semibold ring-1 ring-inset ring-white/6 active:bg-ink-700">
                <Icon size={22} strokeWidth={1.8} className="text-red-soft" aria-hidden />{label}
              </button>
            ))}
          </div>
          <DocumentActions onOpen={onOpen} />
        </BottomSheet>
      )}
      <BottomNav />
    </main>
  );
}
