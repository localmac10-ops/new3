import { LayoutGrid } from 'lucide-react';
import { toolInfo } from '../tools';
import { setTool, uiStore, useUi, type ToolId } from '../store/uiStore';
import { cx } from './ui';

const PRIMARY: ToolId[] = ['organize', 'text', 'sign', 'redact'];

export function BottomNav() {
  const tool = useUi((s) => s.tool);
  const grid = useUi((s) => s.toolGridOpen);
  const item = (active: boolean) =>
    cx('relative flex h-[60px] flex-1 flex-col items-center justify-center gap-1 text-[11px] font-semibold transition-colors', active ? 'text-white' : 'text-fog-400');
  const bar = <span aria-hidden className="absolute top-0 h-[3px] w-8 rounded-b bg-red-line" />;
  const elsewhere = tool !== 'view' && !PRIMARY.includes(tool);
  const More = elsewhere ? toolInfo(tool).icon : LayoutGrid;
  return (
    <nav aria-label="Tools" className="z-40 flex shrink-0 border-t border-white/8 bg-ink-900 pb-[env(safe-area-inset-bottom)]">
      {PRIMARY.map((id) => {
        const { icon: Icon, label } = toolInfo(id);
        const active = tool === id && !grid;
        return (
          <button key={id} type="button" aria-pressed={active} className={item(active)} onClick={() => setTool(active ? 'view' : id)}>
            {active && bar}
            <Icon size={21} strokeWidth={1.9} aria-hidden />{label}
          </button>
        );
      })}
      <button type="button" aria-expanded={grid} className={item(grid || elsewhere)} onClick={() => uiStore.set({ toolGridOpen: !grid })}>
        {(grid || elsewhere) && bar}
        <More size={21} strokeWidth={1.9} aria-hidden />All tools
      </button>
    </nav>
  );
}
