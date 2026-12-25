import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type ReactNode } from 'react';
import { X, type LucideIcon } from 'lucide-react';
import { backLayers, isNative, onBack } from '../core/native';

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

type Tone = 'primary' | 'secondary' | 'ghost';
const TONES: Record<Tone, string> = {
  primary: 'bg-red-deep text-white hover:bg-red-line active:bg-red-deep',
  secondary: 'bg-ink-800 text-fog-100 ring-1 ring-inset ring-line/8 hover:bg-ink-700',
  ghost: 'text-fog-200 hover:bg-line/6 hover:text-fog-100',
};

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  tone?: Tone;
  icon?: LucideIcon;
  wide?: boolean;
}
export function Button({ tone = 'secondary', icon: Icon, wide, className, children, ...rest }: ButtonProps) {
  return (
    <button
      type="button"
      className={cx(
        'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-4 text-sm font-semibold transition-colors',
        'disabled:pointer-events-none disabled:opacity-40', TONES[tone], wide && 'w-full', className,
      )}
      {...rest}
    >
      {Icon && <Icon size={17} strokeWidth={2} className="shrink-0" aria-hidden />}
      {children}
    </button>
  );
}

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: LucideIcon;
  label: string;
  active?: boolean;
}
export function IconButton({ icon: Icon, label, active, className, ...rest }: IconButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      className={cx(
        'inline-flex size-11 shrink-0 items-center justify-center rounded-lg transition-colors disabled:opacity-30',
        active ? 'bg-red-line/16 text-red-soft' : 'text-fog-300 hover:bg-line/6 hover:text-fog-100', className,
      )}
      {...rest}
    >
      <Icon size={19} strokeWidth={1.9} aria-hidden />
    </button>
  );
}

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
  icon?: LucideIcon;
}
export function Segmented<T extends string>({ value, options, onChange, label }: {
  value: T; options: SegmentOption<NoInfer<T>>[]; onChange: (v: NoInfer<T>) => void; label: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex rounded-xl bg-ink-950 p-1 ring-1 ring-inset ring-line/6">
      {options.map(({ value: v, label: text, icon: Icon }) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={v === value}
          onClick={() => onChange(v)}
          className={cx(
            'flex min-h-11 flex-1 items-center justify-center gap-1 rounded-lg px-1.5 text-[13px] font-semibold transition-colors',
            v === value ? 'bg-raised text-fog-50 shadow-sm' : 'text-fog-400 hover:text-fog-100',
          )}
        >
          {Icon && <Icon size={15} className="shrink-0" aria-hidden />}
          {text}
        </button>
      ))}
    </div>
  );
}

export function Slider({ label, value, min, max, step = 1, format, onChange }: {
  label: string; value: number; min: number; max: number; step?: number; format?(v: number): string; onChange(v: number): void;
}) {
  const id = useId();
  return (
    <div>
      <div className="flex items-baseline justify-between text-[13px]">
        <label htmlFor={id} className="font-medium text-fog-200">{label}</label>
        <span className="tabular-nums text-fog-400">{format ? format(value) : value}</span>
      </div>
      <input id={id} type="range" className="h-9 w-full" style={{ '--filled': `${((value - min) / (max - min)) * 100}%` } as CSSProperties} {...{ min, max, step, value }} onChange={(e) => onChange(Number(e.target.value))} />
    </div>
  );
}

export function Toggle({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange(v: boolean): void }) {
  return (
    <label className="flex min-h-11 items-center justify-between gap-4">
      <span>
        <span className="block text-sm font-medium text-fog-100">{label}</span>
        {hint && <span className="block text-[13px] leading-snug text-fog-400">{hint}</span>}
      </span>
      <input type="checkbox" className="peer sr-only" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span
        aria-hidden
        className="relative h-6 w-10 shrink-0 rounded-full bg-ink-600 transition-colors peer-checked:bg-red-line peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-red-soft after:absolute after:left-0.5 after:top-0.5 after:size-5 after:rounded-full after:bg-white after:transition-transform peer-checked:after:translate-x-4"
      />
    </label>
  );
}

export const inputClass =
  'w-full min-h-11 rounded-lg bg-ink-950 px-3 py-2 text-base text-fog-100 ring-1 ring-inset ring-line/10 placeholder:text-ink-500 focus:outline-none focus:ring-2 focus:ring-red-line md:text-sm';

export function Labeled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[13px] font-medium text-fog-200">{label}</span>
      {children}
    </label>
  );
}

/** A mark that can be seen on this colour. */
const inkOn = (hex: string) => {
  const n = parseInt(hex.replace('#', '').padEnd(6, '0').slice(0, 6), 16);
  return ((n >> 16) & 255) * 0.299 + ((n >> 8) & 255) * 0.587 + (n & 255) * 0.114 > 150 ? '#111827' : '#ffffff';
};
/** Ring and tick together show the choice on every swatch, a black one on the dark panel included. */
const PICKED = 'outline-2 outline-offset-2 outline-fog-50';

export function Swatches({ colors, value, onChange, label }: { colors: string[]; value: string; onChange(c: string): void; label: string }) {
  const is = (c: string) => c.toLowerCase() === value.toLowerCase();
  // A colour that is none of the swatches, such as one sampled from the page, belongs to the picker.
  const custom = !colors.some(is);
  const tick = (on: string) => (
    <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke={inkOn(on)} strokeWidth={3.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
  );
  return (
    <div role="radiogroup" aria-label={label} className="flex items-center gap-1">
      {colors.map((c) => (
        <button
          key={c}
          type="button"
          role="radio"
          aria-checked={is(c)}
          aria-label={`Colour ${c}`}
          onClick={() => onChange(c)}
          className="flex size-11 items-center justify-center rounded-full"
        >
          <span className={cx('flex size-6 items-center justify-center rounded-full ring-1 ring-fog-400/70', is(c) && PICKED)} style={{ background: c }}>
            {is(c) && tick(c)}
          </span>
        </button>
      ))}
      <label className="relative flex size-11 cursor-pointer items-center justify-center" title="Custom colour">
        <span className="sr-only">Custom colour</span>
        <span aria-hidden data-custom={custom || undefined} className={cx('flex size-6 items-center justify-center rounded-full ring-1 ring-fog-400/70', custom && PICKED)}
          style={{ background: 'conic-gradient(#ff5b5b, #ffd84d, #4ddb8b, #4db8ff, #a06bff, #ff5b5b)' }}>
          {custom && <span className="flex size-4 items-center justify-center rounded-full ring-1 ring-white/80" style={{ background: value }} />}
        </span>
        <input type="color" value={value} onChange={(e) => onChange(e.target.value)} className="absolute inset-0 size-full cursor-pointer opacity-0" />
      </label>
    </div>
  );
}

export const Hint = ({ children }: { children: ReactNode }) => <p className="text-[13px] leading-relaxed text-fog-400">{children}</p>;

/**
 * Pressing Back (Android button or gesture) closes the topmost layer instead of leaving the app.
 * One spare history entry exists while anything is open. It is settled after React has finished,
 * so swapping one panel for another does not fight with the asynchronous history.back().
 * The Android app does not use history: a WebView ignores entries added without a touch, so Back could leave the app
 * with a panel open. There the page tells the app shell how many layers are open and gets Back as an event.
 */
const viaAppShell = isNative();
let told = 0;
const layers: { close(): void }[] = [];
let guarded = false;
let ignorePop = false;
let settling = false;
function settle(): void {
  if (settling) return;
  settling = true;
  setTimeout(() => {
    settling = false;
    if (viaAppShell) {
      if (told !== layers.length) backLayers((told = layers.length));
      return;
    }
    if (layers.length > 0 && !guarded) {
      history.pushState({ redlineLayer: true }, '');
      guarded = true;
    } else if (layers.length === 0 && guarded) {
      guarded = false;
      ignorePop = true;
      history.back();
    }
  });
}
if (viaAppShell) {
  onBack(() => {
    layers[layers.length - 1]?.close();
    settle();
  });
}
window.addEventListener('popstate', () => {
  if (viaAppShell) return;
  if (ignorePop) {
    ignorePop = false;
    settle(); // a layer may have opened while going back
    return;
  }
  guarded = false;
  // Closing removes the layer. One that stays open, to ask something first, keeps its place.
  layers[layers.length - 1]?.close();
  settle();
});
export function useBackToClose(open: boolean, close: () => void, below = false): void {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!open) return;
    const layer = { close: () => latest.current() };
    // `below` is for the screen under every sheet and dialog: it closes last, whenever it registered.
    if (below) layers.unshift(layer);
    else layers.push(layer);
    settle();
    return () => {
      const i = layers.indexOf(layer);
      if (i >= 0) layers.splice(i, 1);
      settle();
    };
  }, [open]);
}

export function Modal({ title, onClose, children, footer }: { title: string; onClose(): void; children: ReactNode; footer?: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useBackToClose(true, onClose);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    box.current?.focus();
    return () => before?.focus();
  }, []);
  // On the document, because focus falls back to the page when a focused button gets disabled.
  const latestClose = useRef(onClose);
  latestClose.current = onClose;
  useEffect(() => {
    const onEscape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || [...document.querySelectorAll('[role="dialog"]')].at(-1) !== box.current) return;
      e.stopPropagation();
      latestClose.current();
    };
    document.addEventListener('keydown', onEscape);
    return () => document.removeEventListener('keydown', onEscape);
  }, []);
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'Tab' || !box.current) return;
    const items = [...box.current.querySelectorAll<HTMLElement>('button:not(:disabled),input,textarea,select,a[href]')];
    const [first, last] = [items[0], items[items.length - 1]];
    // The box itself holds focus right after opening. Going back from there must stay inside too.
    if (e.shiftKey && (document.activeElement === first || document.activeElement === box.current)) {
      e.preventDefault();
      last?.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first?.focus();
    }
  };
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/65 md:items-center" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className="rise flex max-h-[92dvh] w-full flex-col rounded-t-2xl bg-ink-900 shadow-float outline-none ring-1 ring-line/8 md:max-w-lg md:rounded-2xl"
        style={{ marginBottom: 'var(--kb, 0px)' }}
      >
        <header className="flex items-center justify-between py-2 pl-5 pr-2">
          <h2 className="text-base font-semibold">{title}</h2>
          <IconButton icon={X} label="Close" onClick={onClose} />
        </header>
        {/* Without a footer the content itself has to stay clear of the system's navigation bar. */}
        <div className={cx('thin-scroll space-y-5 overflow-y-auto px-5', footer ? 'pb-5' : 'pb-[max(1.25rem,env(safe-area-inset-bottom))]')}>{children}</div>
        {footer && <footer className="flex gap-2 border-t border-line/6 p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">{footer}</footer>}
      </div>
    </div>
  );
}

export function formatBytes(n: number): string {
  if (n < 1000) return `${n} B`;
  if (n < 1e6) return `${(n / 1e3).toFixed(n < 1e4 ? 1 : 0)} KB`;
  if (n < 1e9) return `${(n / 1e6).toFixed(n < 1e7 ? 2 : 1)} MB`;
  return `${(n / 1e9).toFixed(1)} GB`;
}

/** Object URL that is revoked when the blob changes or the component goes away. */
export function useObjectUrl(blob: Blob | null): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!blob) return setUrl(null);
    const u = URL.createObjectURL(blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [blob]);
  return url;
}
