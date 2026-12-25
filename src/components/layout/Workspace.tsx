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
import { DOCK_HEIGHT, useSideways } from './screen';

/** Tools used mostly on the page itself start with a low sheet. */
const LOW: ToolId[] = ['annotate', 'text', 'form'];
const SHEET_PAD: Record<Snap, string> = { peek: '24vh', half: '50vh', full: '50vh' };

/** Scrolls the object being edited into the part of the page area that the sheet leaves free. */
function revealSelected(id: string): void {
  const el = document.querySelector(`[data-object-id="${id}"]`);
  const view = document.querySelector('[data-testid="viewport"]');
  if (!el || !view) return;
  const box = el.getBoundingClientRect();
  const top = view.getBoundingClientRect().top + 12;
  // A panel beside the page covers nothing of it.
  const bottom = (document.querySelector('[data-snap]')?.getBoundingClientRect().top ?? view.getBoundingClientRect().bottom) - 48;
  if (box.top < top) view.scrollBy({ top: box.top - top, behavior: 'smooth' });
  // An object taller than the free space shows its beginning.
  else if (box.bottom > bottom) view.scrollBy({ top: Math.min(box.bottom - bottom, box.top - top), behavior: 'smooth' });
}

export default function Workspace({ onOpen }: { onOpen(): void }) {
  const desktop = useIsDesktop();
  const side = useSideways();
  const tool = useUi((s) => s.tool);
  const selected = useUi((s) => s.selectedId);
  const snap: Snap = LOW.includes(tool) && !selected ? 'peek' : 'half';

  // Keep the edited object in view when the sheet rises over the lower half of the screen,
  // and when the keyboard takes room away. Both move the sheet, which takes a moment to arrive.
  useEffect(() => {
    if (desktop || !selected) return;
    let timer: ReturnType<typeof setTimeout>;
    const soon = () => {
      clearTimeout(timer);
      timer = setTimeout(() => revealSelected(selected), 340);
    };
    soon();
    window.addEventListener('resize', soon);
    window.visualViewport?.addEventListener('resize', soon);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('resize', soon);
      window.visualViewport?.removeEventListener('resize', soon);
    };
  }, [desktop, selected]);

  const slot = DOCK.find((d) => d.tools.includes(tool));
  const stage = tool === 'pages' ? <OrganizeGrid /> : <PdfViewport />;
  if (desktop) {
    return (
      <main className="flex min-h-0 flex-1">
        <ToolRail onOpen={onOpen} />
        {stage}
        {tool !== 'pages' && <DesktopSidebar />}
      </main>
    );
  }
  const style = {
    // What lies between the page area and the lower edge of the screen: the dock, unless it stands at the side.
    '--nav-h': side ? '0px' : `calc(${DOCK_HEIGHT}px + env(safe-area-inset-bottom))`,
    '--sheet-pad': tool === 'select' || side ? '0px' : SHEET_PAD[snap],
  } as React.CSSProperties;
  // Upright: page, a sheet over its lower part, the dock below. Sideways: the dock as a rail, the page, the panel beside it.
  // The same elements in both, so turning the phone keeps what was typed and where the panel was scrolled to.
  return (
    <main className={cx('flex min-h-0 flex-1', side ? 'flex-row' : 'flex-col')} style={style}>
      <div data-testid="stage" className={cx('relative flex min-h-0 min-w-0 flex-1', side ? 'flex-row' : 'flex-col')}>
        {stage}
        {slot && (
          <BottomSheet
            key={slot.label} title={toolInfo(tool).label} initial={snap} side={side} onClose={() => setTool('select')}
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
      </div>
      <BottomNav side={side} />
    </main>
  );
}
