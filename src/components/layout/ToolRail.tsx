import { TOOLS, toolInfo } from '../../tools';
import { setTool, useUi } from '../../store/uiStore';
import { DocumentActions } from '../DocumentActions';
import { ToolPanel } from './ToolPanel';
import { cx } from '../ui';

export function ToolRail({ onOpen }: { onOpen(): void }) {
  const tool = useUi((s) => s.tool);
  return (
    <aside className="flex shrink-0">
      <nav aria-label="Tools" className="thin-scroll flex w-[84px] flex-col gap-0.5 overflow-y-auto border-r border-line/6 bg-ink-900 p-2">
        {TOOLS.map(({ id, label, icon: Icon }) => (
          <button
            key={id} type="button" aria-pressed={tool === id} onClick={() => setTool(id)}
            className={cx('relative flex min-h-[58px] flex-col items-center justify-center gap-1 rounded-lg text-[11.5px] font-medium transition-colors',
              tool === id ? 'bg-raised text-fog-50' : 'text-fog-400 hover:bg-line/5 hover:text-fog-100')}
          >
            {tool === id && <span aria-hidden className="absolute -left-2 h-8 w-[3px] rounded-r bg-red-line" />}
            <Icon size={20} strokeWidth={1.9} aria-hidden />{label}
          </button>
        ))}
      </nav>
      <section aria-label={toolInfo(tool).label} className="flex w-[336px] flex-col border-r border-line/6 bg-ink-850">
        <header className="px-5 pb-3 pt-5">
          <h2 className="text-lg font-semibold tracking-tight">{toolInfo(tool).label}</h2>
          <p className="text-[13px] text-fog-400">{toolInfo(tool).blurb}</p>
        </header>
        <div key={tool} className="thin-scroll min-h-0 flex-1 overflow-y-auto px-5 pb-8">
          <ToolPanel tool={tool} />
          {tool === 'select' && <div className="mt-5"><DocumentActions onOpen={onOpen} /></div>}
        </div>
      </section>
    </aside>
  );
}
