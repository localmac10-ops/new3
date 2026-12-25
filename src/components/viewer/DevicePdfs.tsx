import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { FileText, LoaderCircle, RefreshCw, Search, Smartphone } from 'lucide-react';
import { askFilesAccess, filesAccess, listPdfs, openDevicePdf, type DevicePdf, type DevicePdfList } from '../../core/native';
import { toast } from '../../store/uiStore';
import { jobStore } from '../../workers/jobQueue';
import { Button, cx, formatBytes, IconButton, inputClass } from '../ui';

/** Rows shown before "Show more". Short, so drafts and tools below stay within a swipe. */
const FIRST = 8;
const MORE = 50;
/** From this many files on, a field to narrow the list is worth its place. */
const FILTER_FROM = 9;
const DAY_MS = 86_400_000;
/** The most files the app shell lists. With fewer and still "more", it did not get through every folder. */
const FULL_LIST = 500;

/** The last list outlives a trip into a document and back, so the start screen does not begin empty again. */
let remembered: DevicePdfList | null = null;

type Order = 'newest' | 'name' | 'size';
/** How the subtitle names each order. The app shell hands the list over newest first, so that order is the list as it came. */
const ORDERS: Record<Order, { label: string; says: string }> = {
  newest: { label: 'Newest', says: 'newest first' },
  name: { label: 'Name', says: 'by name' },
  size: { label: 'Size', says: 'largest first' },
};
/** The chosen order outlives a trip into a document and back, like the list. */
let rememberedOrder: Order = 'newest';
const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** The app shell rejects with sentences meant for the user. */
const said = (err: unknown): string => String((err as { message?: unknown } | null)?.message ?? '').trim();
const pathOf = (f: DevicePdf) => `${f.folder}/${f.name}`;

const dateText = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const dayText = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
/** `brief`: without the year for a day of this year. The row is narrow; the full date is what a screen reader hears. */
function when(modified: number, today: number, brief = false): string {
  if (modified >= today && modified < today + DAY_MS) return 'Today';
  if (modified >= today - DAY_MS && modified < today) return 'Yesterday';
  return brief && new Date(modified).getFullYear() === new Date(today).getFullYear() ? dayText.format(modified) : dateText.format(modified);
}

/** The folder the file is in, without the way to it: "WhatsApp Documents", not "WhatsApp/Media/WhatsApp Documents". */
const lastFolder = (folder: string) => folder.split('/').filter(Boolean).pop() ?? 'Phone storage';

/**
 * The end of a name that stays when its middle has to go: "Statement January.pdf" and "Statement February.pdf" stay apart.
 * It is plain ASCII, so the cut never lands inside a letter with its marks, and it starts at a word where there is one:
 * "2026-27.pdf", not "26-27.pdf".
 */
function ending(name: string): string {
  const tail = /[\x20-\x7e]{0,14}$/.exec(name)?.[0] ?? '';
  return /[ _]([^ _]{5,})$/.exec(tail)?.[1] ?? tail.slice(-9);
}

const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter() : null;
/** Whole letters with their marks, where the device can tell. */
const letters = (text: string) => (segmenter ? Array.from(segmenter.segment(text), (s) => s.segment) : Array.from(text));

let pen: CanvasRenderingContext2D | null | undefined;
function widthOf(text: string, font: string): number {
  if (pen === undefined) pen = document.createElement('canvas').getContext('2d');
  if (!pen) return 0;
  pen.font = font;
  return pen.measureText(text).width;
}

/**
 * A name for one line of `room` pixels: whole when it fits, otherwise as much of its beginning as fits, "…" and its ending.
 * Measured, not left to the browser's own ellipsis: that one cuts at a letter and leaves the rest of the room as a gap before the ending.
 */
function fitName(name: string, room: number, font: string): [string, string] {
  if (room <= 0 || widthOf(name, font) <= room) return [name, ''];
  const end = ending(name);
  const start = letters(name.slice(0, name.length - end.length));
  const cut = (count: number) => `${start.slice(0, count).join('').trimEnd()}…`;
  let fits = 0;
  for (let low = 1, high = start.length; low <= high;) {
    const middle = (low + high) >> 1;
    // Two pixels to spare: a drawn line can come out a hair wider than a measured one.
    if (widthOf(cut(middle) + end, font) <= room - 2) {
      fits = middle;
      low = middle + 1;
    } else high = middle - 1;
  }
  return [cut(fits), end];
}

/** `room` changes when the row may have a new width: the name is fitted again. */
function FileName({ name, room }: { name: string; room: number }) {
  const line = useRef<HTMLSpanElement>(null);
  const [[start, end], setParts] = useState<[string, string]>([name, '']);
  useLayoutEffect(() => {
    const el = line.current;
    if (!el) return;
    const style = getComputedStyle(el);
    const next = fitName(name, el.clientWidth, `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`);
    setParts((was) => (was[0] === next[0] && was[1] === next[1] ? was : next));
  }, [name, room]);
  return (
    <span ref={line} className="flex text-sm font-semibold">
      {/* dir="auto": a name in Arabic or Hebrew is cut at its end as well, not at its start. */}
      <span dir="auto" className="overflow-hidden text-ellipsis whitespace-pre">{start}</span>
      {end && <span className="shrink-0 whitespace-pre">{end}</span>}
    </span>
  );
}

/** Settles when the handed-over file has reached the "Opening" job, which covers the screen, or after a while if it never does. */
function reachedJob(): Promise<void> {
  return new Promise((resolve) => {
    let stop = () => {};
    const done = () => {
      stop();
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(done, 10_000);
    stop = jobStore.subscribe(() => jobStore.get().job && done());
    if (jobStore.get().job) done();
  });
}

/** Android app only: the PDFs stored on the phone, to open with a tap. Asks Android for nothing until the user taps the button. */
export function DevicePdfs() {
  const [access, setAccess] = useState<'unknown' | 'no' | 'yes'>(remembered ? 'yes' : 'unknown');
  const [list, setList] = useState<DevicePdfList | null>(remembered);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(FIRST);
  const [order, setOrder] = useState<Order>(rememberedOrder);
  // A turned phone gives every row a new width.
  const [room, setRoom] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = () => setRoom(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const alive = useRef(true);
  const running = useRef<Promise<void> | null>(null);
  const busyOpening = useRef(false);

  /** Looks whether access still stands, then fetches the list. One run at a time; a second caller gets the running one. */
  const refresh = useCallback((byHand = false): Promise<void> => {
    running.current ??= (async () => {
      try {
        let granted: boolean;
        try {
          granted = await filesAccess();
        } catch (err) {
          // An app shell that cannot answer has no list to offer: the start screen stays as it was.
          console.warn(err);
          return;
        }
        if (!granted) {
          remembered = null;
          if (alive.current) {
            setAccess('no');
            setList(null);
            setProblem(null);
          }
          return;
        }
        if (alive.current) {
          setAccess('yes');
          setLoading(true);
        }
        try {
          const next = await listPdfs();
          remembered = next;
          if (alive.current) {
            setList(next);
            setProblem(null);
          }
        } catch (err) {
          console.warn(err);
          const sentence = said(err) || 'The files on this phone could not be read. Try again.';
          // A list that is already on screen stays; only someone who asked for a new one hears that it failed.
          if (remembered) {
            if (byHand) toast(sentence, 'error');
          } else if (alive.current) setProblem(sentence);
        }
      } finally {
        running.current = null;
        if (alive.current) setLoading(false);
      }
    })();
    return running.current;
  }, []);

  // At start, and whenever the app comes back to the front: access may have been taken away in Settings, files may have arrived.
  useEffect(() => {
    alive.current = true;
    void refresh();
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive.current = false;
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refresh]);

  const ask = async () => {
    if (asking) return;
    setAsking(true);
    setRefused(null);
    try {
      const granted = await askFilesAccess();
      if (!alive.current) return;
      if (!granted) return setRefused('Android did not allow it, so there is no list. Nothing else changed, and you can tap the button again any time.');
      // Coming back to the app has usually started a refresh already. It may have asked before the answer was in, so look once more if it found nothing.
      await running.current;
      if (!remembered) await refresh(true);
    } catch (err) {
      console.warn(err);
      if (alive.current) setRefused(said(err) || 'Android did not open its file access screen. Try again.');
    } finally {
      if (alive.current) setAsking(false);
    }
  };

  const open = async (file: DevicePdf) => {
    if (busyOpening.current) return;
    busyOpening.current = true;
    setOpening(pathOf(file));
    try {
      // A list may be on its way: wait for it, so a file that has gone since is not asked for. A file keeps its id from list to list.
      await running.current;
      const path = pathOf(file);
      const now = remembered?.files.find((f) => pathOf(f) === path);
      if (!now) throw new Error(`${file.name} is no longer on this phone.`);
      await openDevicePdf(now.id);
      // The app shell has queued the file. From here it travels like one sent by another app.
      await reachedJob();
    } catch (err) {
      console.warn(err);
      toast(said(err) || `${file.name} could not be opened. Try again.`, 'error');
      // The file may be gone or moved: show what is there now.
      void refresh();
    } finally {
      busyOpening.current = false;
      if (alive.current) setOpening(null);
    }
  };

  const rows = useMemo(() => (list?.files ?? []).map((file) => ({ file, path: pathOf(file), hay: pathOf(file).toLowerCase() })), [list]);
  // A short list has no field to choose an order with, so it stays as it came.
  const sortedBy: Order = rows.length >= FILTER_FROM ? order : 'newest';
  const sorted = useMemo(() => {
    if (sortedBy === 'newest') return rows;
    return [...rows].sort(sortedBy === 'name' ? (a, b) => byName.compare(a.file.name, b.file.name) : (a, b) => b.file.size - a.file.size);
  }, [rows, sortedBy]);
  const needle = query.trim().toLowerCase();
  const matches = useMemo(() => (needle ? sorted.filter((r) => r.hay.includes(needle)) : sorted), [sorted, needle]);

  if (access === 'unknown') return null;

  const frame = 'border-t border-line/8 pt-5';
  const title = <h2 className="text-sm font-semibold">PDFs on this phone</h2>;

  if (access === 'no') {
    return (
      <section aria-label="PDFs on this phone" className={frame}>
        <div className="max-w-xl rounded-2xl bg-ink-900 p-4 ring-1 ring-inset ring-line/8">
          {title}
          <p className="mt-1 text-pretty text-[13px] leading-relaxed text-fog-300">
            To show them, Android only offers access to all files. Redline only reads: it changes no file, and nothing leaves the phone.
          </p>
          {/* The heading above says where they are, so the words on the button stay on one line on a narrow phone. */}
          <Button className="mt-3" wide icon={Smartphone} aria-label="Show the PDFs on this phone" aria-busy={asking} onClick={() => void ask()}>Show the PDFs</Button>
          {refused && <p role="status" className="mt-3 text-[13px] leading-relaxed text-fog-200">{refused}</p>}
        </div>
      </section>
    );
  }

  const total = rows.length;
  // Someone who types is looking for one file: a full page of matches at once.
  const limit = needle ? Math.max(shown, MORE) : shown;
  const visible = matches.slice(0, limit);
  const today = new Date().setHours(0, 0, 0, 0);
  return (
    <section aria-label="PDFs on this phone" className={frame}>
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          {title}
          <p className="mt-0.5 text-[13px] text-fog-400">
            {total > 0 ? `${total} file${total === 1 ? '' : 's'}, ${ORDERS[sortedBy].says}.` : 'Redline only reads them. Nothing leaves this phone.'}
          </p>
        </div>
        <IconButton icon={RefreshCw} label="Refresh the list" disabled={loading} className={cx(loading && list !== null && '[&>svg]:animate-spin')} onClick={() => void refresh(true)} />
      </div>

      {!list && !problem && (
        <p role="status" className="mt-3 flex min-h-14 items-center gap-3 rounded-xl bg-ink-800 px-3.5 text-sm text-fog-300 ring-1 ring-inset ring-line/8">
          <LoaderCircle size={18} className="shrink-0 animate-spin text-red-soft" aria-hidden /> Looking for PDFs on this phone…
        </p>
      )}

      {!list && problem && (
        <div className="mt-3 max-w-xl rounded-xl bg-ink-900 p-4 ring-1 ring-inset ring-line/8">
          <p role="alert" className="text-sm leading-relaxed">{problem}</p>
          <Button className="mt-3" icon={RefreshCw} disabled={loading} onClick={() => void refresh(true)}>Try again</Button>
        </div>
      )}

      {list && total === 0 && <p className="mt-3 rounded-xl bg-ink-800 px-4 py-4 text-sm text-fog-300 ring-1 ring-inset ring-line/8">No PDFs found on this phone.</p>}

      {list && total >= FILTER_FROM && (
        <div className="mt-3 flex max-w-xl gap-2">
          <label className="relative block min-w-0 flex-1">
            <span className="sr-only">Filter the list by name or folder</span>
            <Search size={17} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-fog-400" aria-hidden />
            <input
              type="search" inputMode="search" enterKeyHint="search" autoComplete="off" autoCapitalize="off" spellCheck={false}
              className={cx(inputClass, 'pl-10')} placeholder="Name or folder" value={query}
              onFocus={(e) => {
                // Once the keyboard is up, little of the screen is left: move the list to the top of it, so the matches can be seen while typing.
                const section = e.target.closest('section');
                setTimeout(() => section?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 250);
              }}
              onChange={(e) => {
                setQuery(e.target.value);
                // Each keystroke starts from a short list again, so typing never redraws hundreds of rows.
                setShown(FIRST);
              }}
            />
          </label>
          <select
            aria-label="Sort the list" value={order}
            className="min-h-11 shrink-0 rounded-lg bg-ink-950 pl-3 pr-1 text-sm font-medium text-fog-100 ring-1 ring-inset ring-line/10 focus:outline-none focus:ring-2 focus:ring-red-line"
            onChange={(e) => {
              setOrder((rememberedOrder = e.target.value as Order));
              setShown(FIRST);
            }}
          >
            {(Object.keys(ORDERS) as Order[]).map((o) => <option key={o} value={o}>{ORDERS[o].label}</option>)}
          </select>
        </div>
      )}

      {list && total > 0 && matches.length === 0 && <p role="status" className="mt-3 text-sm text-fog-300">No PDF matches “{query.trim()}”.</p>}

      {visible.length > 0 && (
        <ul className="mt-3 grid grid-cols-1 gap-2 md:grid-cols-2 lg:grid-cols-3">
          {visible.map(({ file, path }) => {
            const busy = opening === path;
            const size = formatBytes(file.size);
            const facts = file.modified > 0 ? [size, when(file.modified, today)] : [size];
            const folder = file.folder || 'Phone storage';
            return (
              <li key={file.id} className="min-w-0">
                <button
                  type="button" aria-label={`Open ${file.name}, ${folder}, ${facts.join(', ')}`} title={path} aria-busy={busy} disabled={opening !== null} onClick={() => void open(file)}
                  className={cx('flex min-h-14 w-full min-w-0 items-center gap-3 rounded-xl bg-ink-800 px-3.5 py-2 text-left ring-1 ring-inset ring-line/8 transition-colors hover:bg-ink-700', opening !== null && !busy && 'opacity-45')}
                >
                  {busy
                    ? <LoaderCircle size={20} strokeWidth={1.9} className="shrink-0 animate-spin text-red-soft" aria-hidden />
                    : <FileText size={20} strokeWidth={1.9} className="shrink-0 text-red-soft" aria-hidden />}
                  <span className="min-w-0 flex-1">
                    <FileName name={file.name} room={room} />
                    <span className="flex text-[13px] text-fog-400">
                      {busy ? 'Opening…' : (
                        <>
                          {/* The folder comes last: it is the one part that can be long, and there its ellipsis leaves no gap in the line. */}
                          <span className="shrink-0 whitespace-pre">{file.modified > 0 ? `${size} · ${when(file.modified, today, true)}` : size} · </span>
                          <span dir="auto" className="truncate">{lastFolder(file.folder)}</span>
                        </>
                      )}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {matches.length > visible.length && (
        <div className="mt-3 flex items-center gap-3">
          <Button onClick={() => setShown(limit + MORE)}>Show more</Button>
          <p className="text-[13px] tabular-nums text-fog-400">{visible.length} of {matches.length}</p>
        </div>
      )}

      {/* The app shell says "more" both when the list is full and when its search stopped before it had seen every folder. */}
      {list?.more && (
        <p className="mt-3 text-[13px] leading-relaxed text-fog-400">
          {total >= FULL_LIST
            ? `Only the newest ${total} PDFs are listed. For an older one, use Open PDF above.`
            : 'This phone has more folders than Redline searches, so a PDF may be missing here. For one that is, use Open PDF above.'}
        </p>
      )}
    </section>
  );
}
