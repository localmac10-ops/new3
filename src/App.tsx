import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { docStore, redo, removeItems, undo, useDoc } from './store/documentStore';
import { toast, uiStore, useUi } from './store/uiStore';
import { listDrafts, takeSharedFiles, type SavedSession } from './core/storage';
import { usePrefs } from './store/prefsStore';
import { TopBar } from './components/layout/TopBar';
import { EmptyDropzone } from './components/viewer/EmptyDropzone';
import { JobOverlay, PasswordDialog, Toasts } from './components/layout/Feedback';
import { useKeyboardInset } from './components/hooks';
import { Button, Modal, useBackToClose } from './components/ui';
import { isNative, onIncoming, takeIncoming } from './core/native';
import { jobStore, whenIdle } from './workers/jobQueue';

const Workspace = lazy(() => import('./components/layout/Workspace'));
const MemoryHud = lazy(() => import('./components/layout/MemoryHud'));
const SettingsModal = lazy(() => import('./components/settings/SettingsModal'));
const ExportModal = lazy(() => import('./components/settings/ExportModal'));
const CameraScannerModal = lazy(() => import('./components/tools/CameraScannerModal'));

/** pdf.js and friends load with the first document, not with the start screen. */
async function withSession(run: (s: typeof import('./store/session')) => Promise<unknown>): Promise<void> {
  try {
    await run(await import('./store/session'));
  } catch (err) {
    console.error(err);
    // The Android app has every part in its package, so a connection would not help.
    toast(isNative() ? 'This part of Redline could not be loaded. Close the app and open it again.' : 'This part of Redline is not on the device yet. Connect once and try again.', 'error');
  }
}
const open = (files: File[], mode: 'open' | 'append') => withSession((s) => s.openFiles(files, mode));

const ACCEPT = 'application/pdf,image/jpeg,image/png,image/webp';

interface LaunchQueue {
  setConsumer(fn: (p: { files?: FileSystemFileHandle[] }) => void): void;
}

const isTyping = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

export function App() {
  const hasDoc = useDoc((s) => s.content !== null);
  const modal = useUi((s) => s.modal);
  const hud = usePrefs((p) => p.hud);
  const picker = useRef<HTMLInputElement>(null);
  const [waiting, setWaiting] = useState<File[] | null>(null);
  const [drafts, setDrafts] = useState<SavedSession[]>([]);
  const [dragging, setDragging] = useState(false);
  useKeyboardInset();

  /** With a document already open, ask what the new files are for. Settles once files that opened right away are open. */
  const receive = useCallback(async (files: File[]): Promise<void> => {
    if (files.length === 0) return;
    // Files that arrive while the question is still up join it instead of replacing the first ones.
    if (docStore.get().content) setWaiting((before) => [...(before ?? []), ...files]);
    else await open(files, 'open');
  }, []);
  const pick = useCallback((accept = ACCEPT) => {
    if (!picker.current) return;
    picker.current.accept = accept;
    picker.current.click();
  }, []);
  const pickAny = useCallback(() => pick(), [pick]);

  // Start-up: recovery offer, files shared from other apps, files opened from the system.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const from = new URLSearchParams(location.search).get('from');
    if (from) history.replaceState(null, '', '/');
    if (from === 'share-error') toast('The shared file could not be stored. Free up space and share it again.', 'error');
    if (from === 'share-target') {
      takeSharedFiles().then(
        (files) => (files.length ? receive(files) : toast('The shared item had no PDF or image.', 'error')),
        () => toast('The shared file could not be read.', 'error'),
      );
    }
    const queue = (window as { launchQueue?: LaunchQueue }).launchQueue;
    queue?.setConsumer((p) => {
      if (p.files?.length) void Promise.all(p.files.map((f) => f.getFile())).then(receive, () => toast('That file could not be opened.', 'error'));
    });
  }, [receive]);

  // Android app: files other apps hand over ("Open with", "Share"), at start and whenever the app shell announces more.
  // One batch at a time, and only after running jobs have ended, so the choice between opening and asking is made on settled ground.
  useEffect(() => {
    if (!isNative()) return;
    let queue: Promise<void> = Promise.resolve();
    const pull = () => {
      queue = queue.then(async () => {
        const { files, unreadable } = await takeIncoming();
        if (unreadable.length) toast(`${unreadable.join(', ')} could not be read. Send ${unreadable.length === 1 ? 'it' : 'them'} to Redline again.`, 'error');
        await whenIdle();
        await receive(files);
      }).catch((err: unknown) => {
        console.warn(err);
        toast('The file sent to Redline could not be read. Send it again.', 'error');
      });
    };
    pull();
    return onIncoming(pull);
  }, [receive]);

  // Android app: Back leaves the document for the start screen, after every sheet and dialog has closed. The next Back leaves the app.
  useBackToClose(isNative() && hasDoc, () => {
    // Not in the middle of a job: its result belongs to the document it started with.
    if (!jobStore.get().job) void withSession((s) => s.goHome());
  }, true);

  // Settings can delete drafts, so look again whenever a dialog closes.
  useEffect(() => {
    if (hasDoc) setDrafts([]);
    else if (modal === null) void listDrafts().then((d) => docStore.get().content || setDrafts(d));
  }, [hasDoc, modal]);

  // Autosave lives in the document bundle, so it starts with the first document.
  useEffect(() => {
    if (!hasDoc) return;
    let stop: (() => void) | undefined;
    let gone = false;
    void withSession(async (s) => {
      if (!gone) stop = s.startAutosave();
    });
    return () => {
      gone = true;
      stop?.();
    };
  }, [hasDoc]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target) || uiStore.get().modal) return;
      const key = e.key.toLowerCase();
      if (e.ctrlKey || e.metaKey) {
        if (key === 'o') pick();
        else if (!docStore.get().content) return;
        else if (key === 'z' || key === 'y') {
          uiStore.set({ selectedId: null });
          if (key === 'y' || e.shiftKey) redo();
          else undo();
        } else if (key === 's') uiStore.set({ modal: 'export' });
        else return;
        e.preventDefault();
        return;
      }
      const { selectedId } = uiStore.get();
      if (key === 'escape') uiStore.set({ selectedId: null, pendingSignature: null });
      if ((key === 'delete' || key === 'backspace') && selectedId) {
        uiStore.set({ selectedId: null });
        removeItems('Delete', [selectedId]);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pick]);

  const decide = (mode: 'open' | 'append') => {
    const files = waiting;
    setWaiting(null);
    if (files) void open(files, mode);
  };

  return (
    <div
      className="flex h-full flex-col"
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => e.currentTarget.contains(e.relatedTarget as Node | null) || setDragging(false)}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setDragging(false);
        void receive([...e.dataTransfer.files]);
      }}
    >
      <TopBar onOpen={pickAny} onHome={() => void withSession((s) => s.goHome())} />
      {hud && <Suspense fallback={null}><MemoryHud /></Suspense>}
      {hasDoc ? (
        <Suspense fallback={<div className="desk flex-1" />}><Workspace onOpen={pickAny} /></Suspense>
      ) : (
        <EmptyDropzone
          onOpen={pick} drafts={drafts}
          onRestore={(d) => void withSession((s) => s.restoreSession(d))}
          onForget={(d) => {
            setDrafts(drafts.filter((x) => x.id !== d.id));
            void withSession((s) => s.forgetDraft(d.id));
          }}
        />
      )}
      <input
        ref={picker} type="file" hidden multiple accept={ACCEPT} aria-label="Open files" data-testid="file-input"
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = '';
          void receive(files);
        }}
      />
      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center bg-ink-950/80 p-6">
          <p className="rounded-2xl border-2 border-dashed border-red-line px-10 py-8 text-xl font-semibold">Drop PDFs or images</p>
        </div>
      )}
      <Suspense>
        {modal === 'scan' && <CameraScannerModal />}
        {modal === 'settings' && <SettingsModal />}
        {modal === 'export' && hasDoc && <ExportModal />}
      </Suspense>
      {/* After the dialogs: it must lie on top of an open one, and Back must close what the user sees. */}
      {waiting && (
        <Modal title="A document is already open" onClose={() => setWaiting(null)} footer={
          <>
            <Button className="flex-1" onClick={() => decide('open')}>Open instead</Button>
            <Button tone="primary" className="flex-1" onClick={() => decide('append')}>Add to this one</Button>
          </>
        }>
          <p className="text-sm leading-relaxed text-fog-300">
            Add {waiting.length === 1 ? 'this file' : `these ${waiting.length} files`} to the end of the document, or open {waiting.length === 1 ? 'it' : 'them'} in its place? The open document stays in your drafts.
          </p>
        </Modal>
      )}
      <PasswordDialog />
      <JobOverlay />
      <Toasts />
    </div>
  );
}
