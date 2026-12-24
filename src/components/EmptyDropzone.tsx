import { useState } from 'react';
import { Camera, FolderOpen, RotateCcw, X } from 'lucide-react';
import { TOOLS } from '../tools';
import { setTool } from '../store/uiStore';
import { installApp, pwaLabel, usePwa } from '../store/pwaStore';
import type { SavedSession } from '../core/storage';
import { Button, cx, IconButton } from './ui';

const HIDE_INSTALL = 'redline_hide_install';

export function EmptyDropzone({ onOpen, onScan, saved, onRestore, onForget }: {
  onOpen(): void; onScan(): void; saved: SavedSession | null; onRestore(): void; onForget(): void;
}) {
  const status = usePwa(pwaLabel);
  const canInstall = usePwa((s) => s.installPrompt !== null);
  const [hidden, setHidden] = useState(() => localStorage.getItem(HIDE_INSTALL) === '1');
  return (
    <main className="desk thin-scroll min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex min-h-full w-full max-w-6xl flex-col justify-center gap-8 px-5 py-8 md:gap-12 md:px-10 md:py-12">
        <div className="grid items-center gap-8 md:grid-cols-[1.15fr_1fr] md:gap-14">
          <div className="order-2 md:order-1">
            <h1 className="max-w-[13ch] text-[2.5rem] font-bold leading-[1.02] tracking-[-0.035em] md:text-[4rem]">
              Every PDF job. Nothing leaves this device.
            </h1>
            <p className="mt-4 max-w-[46ch] text-base leading-relaxed text-fog-300 md:mt-6 md:text-lg">
              Edit, sign, redact, scan and shrink documents right here, with or without a connection. No account, no upload.
            </p>
            <div className="mt-6 flex flex-wrap gap-3 md:mt-8">
              <Button tone="primary" icon={FolderOpen} className="min-h-13 px-6 text-base max-md:flex-1" onClick={onOpen}>Open PDF</Button>
              <Button icon={Camera} className="min-h-13 px-6 text-base max-md:flex-1" onClick={onScan}>Scan</Button>
            </div>
            <p className="mt-4 flex items-center gap-2 text-[13px] text-fog-400" data-testid="pwa-status">
              <span aria-hidden className={cx('size-2 rounded-full', status === 'Offline Ready' || status === 'Offline Mode' ? 'bg-ok' : 'bg-ink-500')} />
              <span>{status}<span className="max-md:hidden">. You can also drop files anywhere on this page.</span></span>
            </p>
            {saved && (
              <section aria-label="Unfinished document" className="rise mt-6 flex items-center gap-2 rounded-xl bg-ink-800 py-2 pl-4 pr-2 ring-1 ring-inset ring-white/8">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold">{saved.name}</p>
                  <p className="text-[13px] text-fog-400">{saved.content.pages.length} pages, last edited {new Date(saved.savedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</p>
                </div>
                <Button icon={RotateCcw} onClick={onRestore}>Resume</Button>
                <IconButton icon={X} label="Delete unfinished document" onClick={onForget} />
              </section>
            )}
            {canInstall && !hidden && (
              <div className="rise mt-4 flex items-center gap-2">
                <Button onClick={() => void installApp()}>Install App</Button>
                <IconButton icon={X} label="Hide install button" onClick={() => {
                  setHidden(true);
                  localStorage.setItem(HIDE_INSTALL, '1');
                }} />
              </div>
            )}
          </div>
          <ProofSheet />
        </div>
        <ul className="grid grid-cols-2 gap-x-6 border-t border-white/8 pt-4 md:grid-cols-5 md:pt-6">
          {TOOLS.filter((t) => t.id !== 'view').map(({ id, label, icon: Icon, blurb }) => (
            <li key={id}>
              <button type="button" className="group flex w-full items-start gap-3 rounded-lg py-3 text-left" onClick={() => {
                setTool(id);
                if (id !== 'scan') onOpen();
              }}>
                <Icon size={18} strokeWidth={1.9} className="mt-0.5 shrink-0 text-red-soft" aria-hidden />
                <span>
                  <span className="block text-sm font-semibold group-hover:text-red-soft">{label}</span>
                  <span className="block text-[13px] leading-snug text-fog-400">{blurb}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </main>
  );
}

/** A marked-up proof: the red pencil this app is named after, at work. */
function ProofSheet() {
  const line = (y: number, w: number, x = 48) => <rect key={`${y}-${x}`} x={x} y={y} width={w} height="7" rx="1.5" fill="#cfcabd" />;
  const pen = { fill: 'none', stroke: '#E5283C', strokeWidth: 3.2, strokeLinecap: 'round', strokeLinejoin: 'round', pathLength: 1, className: 'strike' } as const;
  return (
    <svg viewBox="0 0 400 440" aria-hidden className="order-1 mx-auto h-44 w-auto overflow-visible md:order-2 md:h-auto md:w-full md:max-w-[420px]">
      <g transform="rotate(4 200 220)">
        <rect x="52" y="30" width="320" height="392" rx="3" fill="#b9b4a7" opacity=".28" />
      </g>
      <g transform="rotate(-2.5 200 220)">
        <rect x="24" y="16" width="332" height="404" rx="3" fill="#FBFAF7" />
        <rect x="48" y="48" width="150" height="14" rx="2" fill="#1b2436" />
        <rect x="48" y="70" width="92" height="7" rx="1.5" fill="#a9a498" />
        {[[106, 280], [122, 262], [138, 284], [178, 270], [194, 284], [210, 176], [250, 284], [266, 240]].map(([y, w]) => line(y, w))}
        <rect x="45" y="174" width="180" height="15" rx="2" fill="#FFE066" opacity=".75" />
        {line(178, 270)}
        <rect x="112" y="246" width="104" height="15" fill="#0b0f17" />
        <path d="M44 126c60-5 150 3 272-3" {...pen} style={{ animationDelay: '.25s' }} />
        <path d="M316 123c18-4 26-16 20-22s-15 3-10 14 20 12 28 2" {...pen} style={{ animationDelay: '.75s' }} />
        <path d="M150 206l9 14 9-14" {...pen} style={{ animationDelay: '1.05s' }} />
        <path d="M180 226c4-9 9-9 8 0 5-10 10-9 9 0 7-8 12-9 11 0 8 1 11-6 16-7" {...pen} strokeWidth={2.6} style={{ animationDelay: '1.2s' }} />
        <path d="M206 372h118" stroke="#a9a498" strokeWidth="1.5" />
        <path d="M214 362c14-34 28-46 30-34s-22 38-14 38 18-22 24-22 0 18 8 18 10-16 16-16 2 14 10 14 20-10 34-16" fill="none" stroke="#1E3A8A" strokeWidth="3" strokeLinecap="round" pathLength={1} className="strike" style={{ animationDelay: '1.5s' }} />
        <rect x="206" y="382" width="64" height="6" rx="1.5" fill="#cfcabd" />
      </g>
    </svg>
  );
}
