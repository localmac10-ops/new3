import { DOCK, toolInfo } from '../../tools';
import { setTool, useUi } from '../../store/uiStore';
import { cx } from '../ui';

/** Six tools within reach of a thumb. Related ones share a slot and appear as tabs in the sheet. */
export function BottomNav() {
  const tool = useUi((s) => s.tool);
  return (
    <nav aria-label="Tools" className="z-40 flex shrink-0 border-t border-line/8 bg-ink-900 px-1 pb-[env(safe-area-inset-bottom)]">
      {DOCK.map(({ label, tools }) => {
        const { icon: Icon } = toolInfo(tools[0]);
        const active = tools.includes(tool);
        return (
          <button key={label} type="button" aria-pressed={active} onClick={() => setTool(active ? 'select' : tools[0])}
            className={cx('relative flex h-[60px] min-w-0 flex-1 flex-col items-center justify-center gap-1 text-[11px] font-semibold transition-colors', active ? 'text-fog-50' : 'text-fog-400')}>
            {active && <span aria-hidden className="absolute top-0 h-[3px] w-8 rounded-b bg-red-line" />}
            <Icon size={21} strokeWidth={1.9} aria-hidden />{label}
          </button>
        );
      })}
    </nav>
  );
}
