import { useEffect } from 'react';
import { DOCK, toolInfo } from '../../tools';
import { setTool, useUi, type ToolId } from '../../store/uiStore';
import { BottomNav } from './BottomNav';
import { BottomSheet, type Snap } from './BottomSheet';
import { DesktopSidebar } from './DesktopSidebar';
import { ToolRail } from './ToolRail';
import { cx } from '../ui';
import { OrganizeGrid } from '../tools/OrganizeGrid';
import { PdfViewport } from '../viewer/PdfViewport';
import { ToolPanel } from './ToolPanel';
import { useIsDesktop } from '../hooks';

/** Tools used mostly on the page itself start with a low sheet. */
const LOW: ToolId[] = ['annotate', 'text', 'forms'];
const SHEET_PAD: Record<Snap, string> = { peek: '24vh', half: '50vh', full: '50vh' };

export default function Workspace({ onOpen }: { onOpen(): void }) {
  const desktop = useIsDesktop();
  const tool = useUi((s) => s.tool);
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

  const slot = DOCK.find((d) => d.tools.includes(tool));
  const stage = tool === 'organize' ? <OrganizeGrid /> : <PdfViewport />;
  if (desktop) {
    return (
      <main className="flex min-h-0 flex-1">
        <ToolRail onOpen={onOpen} />
        {stage}
        {tool !== 'organize' && <DesktopSidebar />}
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
      {slot && (
        <BottomSheet
          key={slot.label} title={toolInfo(tool).label} initial={snap} aboveNav onClose={() => setTool('view')}
          tabs={slot.tools.length > 1 && (
            <h2 className="-ml-2 flex text-base font-semibold">
              {slot.tools.map((id) => (
                <button key={id} type="button" aria-pressed={id === tool} onClick={() => setTool(id)}
                  className={cx('min-h-11 px-2 transition-colors', id === tool ? 'text-fog-50 underline decoration-red-line decoration-2 underline-offset-8' : 'text-fog-400')}>
                  {toolInfo(id).label}
                </button>
              ))}
            </h2>
          )}
        >
          <ToolPanel tool={tool} />
        </BottomSheet>
      )}
      <BottomNav />
    </main>
  );
}
