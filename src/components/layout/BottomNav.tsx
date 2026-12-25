import { DOCK, toolInfo } from '../../tools';
import { setTool, useUi } from '../../store/uiStore';
import { cx } from '../ui';

/**
 * Six tools within reach of a thumb. Related ones share a slot and appear as tabs in the sheet.
 * `side`: the phone is held sideways, where height is scarce, so the dock stands as a rail at the left edge.
 */
export function BottomNav({ side = false }: { side?: boolean }) {
  const tool = useUi((s) => s.tool);
  return (
    <nav aria-label="Tools" className={cx('z-40 flex shrink-0 bg-ink-900',
      side ? 'order-first w-16 flex-col border-r border-line/8 pb-[env(safe-area-inset-bottom)]' : 'border-t border-line/8 px-1 pb-[env(safe-area-inset-bottom)]')}>
      {DOCK.map(({ label, tools }) => {
        const { icon: Icon } = toolInfo(tools[0]);
        const active = tools.includes(tool);
        return (
          <button key={label} type="button" aria-pressed={active} onClick={() => setTool(active ? 'select' : tools[0])}
            className={cx('relative flex min-w-0 flex-1 flex-col items-center justify-center text-[11px] font-semibold transition-colors',
              side ? 'min-h-0 gap-0.5' : 'h-[60px] gap-1', active ? 'text-fog-50' : 'text-fog-400')}>
            {active && <span aria-hidden className={cx('absolute bg-red-line', side ? 'left-0 h-8 w-[3px] rounded-r' : 'top-0 h-[3px] w-8 rounded-b')} />}
            <Icon size={side ? 19 : 21} strokeWidth={1.9} aria-hidden />{label}
          </button>
        );
      })}
    </nav>
  );
}
