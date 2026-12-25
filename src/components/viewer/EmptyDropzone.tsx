import { lazy, Suspense, useState } from 'react';
import { Camera, FileStack, FolderOpen, Images, RotateCcw, ShieldCheck, Trash2, X, type LucideIcon } from 'lucide-react';
import { TOOLS } from '../../tools';
import { setTool, toast } from '../../store/uiStore';
import { installApp, pwaLabel, usePwa } from '../../store/pwaStore';
import { livePages } from '../../core/docContent';
import { isNative } from '../../core/native';
import type { SavedSession } from '../../core/storage';
import { Button, cx, IconButton, Modal } from '../ui';

const HIDE_INSTALL = 'redline_hide_install';
/** Only the Android app lists the phone's PDFs. A browser never downloads this part. */
const DevicePdfs = lazy(() => import('./DevicePdfs').then((m) => ({ default: m.DevicePdfs })));

export function EmptyDropzone({ onOpen, drafts, onRestore, onForget }: {
  onOpen(accept?: string): void; drafts: SavedSession[]; onRestore(d: SavedSession): void; onForget(d: SavedSession): void;
}) {
  // The tab went away with unexported edits. Everything else was put aside on purpose.
  const crashed = drafts.find((d) => d.open && d.dirty);
  const recent = drafts.filter((d) => d !== crashed);
  // A draft can hold hours of work and cannot be brought back, so deleting one is asked about first.
  const [doomed, setDoomed] = useState<SavedSession | null>(null);
  return (
    <main className="desk thin-scroll min-h-0 flex-1 overflow-y-auto pb-[env(safe-area-inset-bottom)]">
      {/* On a phone the top is kept short, and starts at the top: the four actions and the start of the PDFs or drafts fit on the first screen. */}
      <div className="mx-auto flex min-h-full w-full max-w-6xl flex-col gap-5 px-5 py-4 md:justify-center md:gap-12 md:px-10 md:py-12">
        <div className="grid items-center gap-5 md:grid-cols-[1.15fr_1fr] md:gap-14">
          <div className="order-2 min-w-0 md:order-1">
            {crashed && <CrashBanner draft={crashed} onRestore={onRestore} onForget={setDoomed} />}
            <h1 className="text-balance text-2xl font-bold leading-[1.12] tracking-[-0.03em] md:max-w-[13ch] md:text-[3.75rem] md:leading-[1.02] md:tracking-[-0.035em]">
              Every PDF job. Nothing leaves this device.
            </h1>
            {/* The Android app and a returning user need the room more than the pitch. */}
            <p className={cx('mt-2 max-w-[46ch] text-sm leading-relaxed text-fog-300 md:mt-4 md:text-lg', (isNative() || drafts.length > 0) && 'max-md:hidden')}>
              Edit, sign, redact, scan and shrink documents right here, with or without a connection.
            </p>
            {/* Hints short enough for one line in a card on a 320 px phone. */}
            <div className="mt-4 grid max-w-xl grid-cols-2 gap-2.5 md:mt-6 md:gap-3">
              <Tile primary icon={FolderOpen} label="Open PDF" hint="View, edit, sign" onClick={() => onOpen('application/pdf')} />
              <Tile icon={Camera} label="Scan" hint="Use the camera" onClick={() => setTool('scan')} />
              <Tile icon={Images} label="Images to PDF" hint="One per page" onClick={() => onOpen('image/jpeg,image/png,image/webp')} />
              <Tile icon={FileStack} label="Merge files" hint="Pick several" onClick={() => onOpen()} />
            </div>
          </div>
          {/* On a phone the drawing makes way for what the user came back for: drafts, and in the Android app the PDFs on the phone. */}
          <ProofSheet hiddenOnPhone={drafts.length > 0 || isNative()} />
        </div>
        {/* Android app: right under the four tiles, where a thumb lands next. A browser has no such list. */}
        {isNative() && <Suspense fallback={null}><DevicePdfs /></Suspense>}
        {recent.length > 0 && <RecentDrafts drafts={recent} onRestore={onRestore} onForget={setDoomed} />}
        <ul className="grid grid-cols-2 gap-x-6 border-t border-line/8 pt-4 md:grid-cols-5 md:pt-6">
          {TOOLS.filter((t) => t.id !== 'select').map(({ id, label, icon: Icon, blurb }) => (
            <li key={id}>
              <button type="button" className="group flex w-full items-start gap-3 rounded-lg py-3 text-left" onClick={() => {
                setTool(id);
                if (id !== 'scan') onOpen();
              }}>
                <Icon size={18} strokeWidth={1.9} className="mt-0.5 shrink-0 text-red-soft" aria-hidden />
                <span>
                  <span className="block text-sm font-semibold group-hover:text-red-soft">{label}</span>
                  <span className="block text-balance text-[13px] leading-snug text-fog-400">{blurb}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
        <PrivacyStrip />
      </div>
      {doomed && (
        <Modal title="Delete this draft?" onClose={() => setDoomed(null)} footer={
          <>
            <Button className="flex-1" onClick={() => setDoomed(null)}>Keep it</Button>
            <Button tone="primary" icon={Trash2} className="flex-1" onClick={() => {
              setDoomed(null);
              onForget(doomed);
              toast(`Deleted the draft ${doomed.name}.`);
            }}>Delete</Button>
          </>
        }>
          <p className="text-sm leading-relaxed text-fog-300">
            <b className="break-words text-fog-100">{doomed.name}</b> ({describe(doomed)}){doomed.dirty && ' has edits that were never saved as a PDF. It'} will
            be removed from this device and cannot be brought back.
          </p>
        </Modal>
      )}
    </main>
  );
}

function Tile({ icon: Icon, label, hint, primary, onClick }: { icon: LucideIcon; label: string; hint: string; primary?: boolean; onClick(): void }) {
  return (
    <button type="button" aria-label={label} onClick={onClick}
      className={cx('flex min-h-[84px] flex-col justify-between gap-2 rounded-2xl p-3 text-left transition-colors md:min-h-[104px] md:p-4',
        primary ? 'bg-red-deep text-white hover:bg-red-line' : 'bg-ink-800 ring-1 ring-inset ring-line/8 hover:bg-ink-700')}>
      <Icon size={22} strokeWidth={1.8} className={primary ? '' : 'text-red-soft'} aria-hidden />
      <span className="min-w-0">
        <span data-tile-line className="block text-[15px] font-semibold leading-snug">{label}</span>
        <span data-tile-line className={cx('block text-[13px] leading-snug', primary ? 'text-white/85' : 'text-fog-400')}>{hint}</span>
      </span>
    </button>
  );
}

const describe = (d: SavedSession) => {
  const n = livePages(d.content).length;
  return `${n} page${n === 1 ? '' : 's'}, ${new Date(d.savedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`;
};

interface DraftActions {
  onRestore(d: SavedSession): void;
  onForget(d: SavedSession): void;
}

function CrashBanner({ draft, onRestore, onForget }: { draft: SavedSession } & DraftActions) {
  return (
    <section aria-label="Unfinished document" className="rise mb-4 flex max-w-xl md:mb-6 items-center gap-2 rounded-2xl bg-red-line/12 py-2.5 pl-4 pr-2 ring-1 ring-inset ring-red-line/45">
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold">{draft.name}</p>
        <p className="text-[13px] leading-snug text-fog-300">Closed with unsaved edits. {describe(draft)}</p>
      </div>
      <Button tone="primary" icon={RotateCcw} className="px-3.5" onClick={() => onRestore(draft)}>Resume</Button>
      <IconButton icon={X} label="Delete unfinished document" onClick={() => onForget(draft)} />
    </section>
  );
}

function RecentDrafts({ drafts, onRestore, onForget }: { drafts: SavedSession[] } & DraftActions) {
  return (
    <section aria-label="Recent drafts" className="border-t border-line/8 pt-5">
      <h2 className="text-sm font-semibold">Recent drafts</h2>
      <p className="mt-0.5 text-[13px] text-fog-400">The last 10 documents stay on this device until you delete them.</p>
      <ul className="mt-3 grid grid-cols-1 gap-2 md:grid-cols-2 lg:grid-cols-3">
        {drafts.map((d) => (
          <li key={d.id} className="flex min-w-0 items-center rounded-xl bg-ink-800 pr-1 ring-1 ring-inset ring-line/8">
            <button type="button" aria-label={`Open draft ${d.name}`} className="min-w-0 flex-1 rounded-xl py-2.5 pl-4 text-left hover:text-red-soft" onClick={() => onRestore(d)}>
              <span className="block truncate text-sm font-semibold">{d.name}</span>
              {/* First in the line: it is the part that must not be cut off on a narrow screen. */}
              <span className="block truncate text-[13px] text-fog-400">{d.dirty && 'Not saved as a PDF · '}{describe(d)}</span>
            </button>
            <IconButton icon={Trash2} label={`Delete draft ${d.name}`} onClick={() => onForget(d)} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function PrivacyStrip() {
  const stored = usePwa(pwaLabel);
  // The Android app has every file in its package: it works the same with and without a connection, so there is one thing to say.
  const status = isNative() ? 'Works offline' : stored;
  const canInstall = usePwa((s) => s.installPrompt !== null);
  const [hidden, setHidden] = useState(() => localStorage.getItem(HIDE_INSTALL) === '1');
  return (
    <footer aria-label="Privacy" className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-2xl bg-ink-900 px-4 py-3.5 text-[13px] text-fog-300 ring-1 ring-inset ring-line/8">
      <p className="flex flex-1 basis-64 items-start gap-2.5"><ShieldCheck size={18} className="shrink-0 text-ok" aria-hidden /> No server, no account, no tracking. {isNative() ? 'This app is blocked' : 'The browser stops this page'} from contacting any other address.</p>
      <p className="flex items-center gap-2" data-testid="pwa-status">
        <span aria-hidden className={cx('size-2 rounded-full', status === 'Offline Ready' || status === 'Offline Mode' || status === 'Works offline' ? 'bg-ok' : 'bg-ink-500')} />
        <span>{status}</span>
      </p>
      {canInstall && !hidden && (
        <div className="flex items-center gap-1">
          <Button onClick={() => void installApp()}>Install App</Button>
          <IconButton icon={X} label="Hide install button" onClick={() => {
            setHidden(true);
            localStorage.setItem(HIDE_INSTALL, '1');
          }} />
        </div>
      )}
    </footer>
  );
}

/** A marked-up proof: the red pencil this app is named after, at work. */
function ProofSheet({ hiddenOnPhone }: { hiddenOnPhone: boolean }) {
  const line = (y: number, w: number, x = 48) => <rect key={`${y}-${x}`} x={x} y={y} width={w} height="7" rx="1.5" fill="#cfcabd" />;
  const pen = { fill: 'none', stroke: '#E5283C', strokeWidth: 3.2, strokeLinecap: 'round', strokeLinejoin: 'round', pathLength: 1, className: 'strike' } as const;
  return (
    <svg viewBox="0 0 400 440" aria-hidden className={cx('order-1 mx-auto h-40 w-auto overflow-visible md:order-2 md:h-auto md:w-full md:max-w-[400px]', hiddenOnPhone && 'max-md:hidden')}>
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
