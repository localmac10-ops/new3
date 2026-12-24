import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { docStore, redo, removeObjects, undo, useDoc } from './store/documentStore';
import { setTool, toast, uiStore, useUi } from './store/uiStore';
import { loadSession, takeSharedFiles, type SavedSession } from './core/storage';
import { TopBar } from './components/TopBar';
import { EmptyDropzone } from './components/EmptyDropzone';
import { JobOverlay, PasswordDialog, Toasts } from './components/Feedback';
import { useKeyboardInset } from './components/hooks';
import { Button, Modal } from './components/ui';

const Workspace = lazy(() => import('./components/Workspace'));
const SettingsModal = lazy(() => import('./components/SettingsModal'));
const ExportModal = lazy(() => import('./components/ExportModal'));
const ScanPanel = lazy(() => import('./components/tools/ScanPanel'));

/** pdf.js and friends load with the first document, not with the start screen. */
async function withSession(run: (s: typeof import('./store/session')) => Promise<unknown>): Promise<void> {
  try {
    await run(await import('./store/session'));
  } catch (err) {
    console.error(err);
    toast('This part of Redline is not on the device yet. Connect once and try again.', 'error');
  }
}
const open = (files: File[], mode: 'open' | 'append') => withSession((s) => s.openFiles(files, mode));

interface LaunchQueue {
  setConsumer(fn: (p: { files?: FileSystemFileHandle[] }) => void): void;
}

const isTyping = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

export function App() {
  const hasDoc = useDoc((s) => s.content !== null);
  const modal = useUi((s) => s.modal);
  const tool = useUi((s) => s.tool);
  const picker = useRef<HTMLInputElement>(null);
  const [waiting, setWaiting] = useState<File[] | null>(null);
  const [saved, setSaved] = useState<SavedSession | null>(null);
  const [dragging, setDragging] = useState(false);
  useKeyboardInset();

  /** With a document already open, ask what the new files are for. */
  const receive = useCallback((files: File[]) => {
    if (files.length === 0) return;
    if (docStore.get().content) setWaiting(files);
    else void open(files, 'open');
  }, []);
  const pick = useCallback(() => picker.current?.click(), []);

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

  // Settings can delete the saved document, so look again whenever a dialog closes.
  useEffect(() => {
    if (hasDoc) setSaved(null);
    else if (modal === null && !docStore.get().content) void loadSession().then((s) => docStore.get().content || setSaved(s));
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
        removeObjects('Delete', [selectedId]);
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
        receive([...e.dataTransfer.files]);
      }}
    >
      <TopBar onOpen={pick} />
      {hasDoc ? (
        <Suspense fallback={<div className="desk flex-1" />}><Workspace onOpen={pick} /></Suspense>
      ) : (
        <EmptyDropzone
          onOpen={pick} onScan={() => setTool('scan')} saved={saved}
          onRestore={() => saved && void withSession((s) => s.restoreSession(saved)).then(() => setSaved(null))}
          onForget={() => {
            setSaved(null);
            void withSession((s) => s.closeAndForget());
          }}
        />
      )}
      <input
        ref={picker} type="file" hidden multiple accept="application/pdf,image/jpeg,image/png,image/webp" aria-label="Open files" data-testid="file-input"
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = '';
          receive(files);
        }}
      />
      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center bg-ink-950/80 p-6">
          <p className="rounded-2xl border-2 border-dashed border-red-line px-10 py-8 text-xl font-semibold">Drop PDFs or images</p>
        </div>
      )}
      {waiting && (
        <Modal title="A document is already open" onClose={() => setWaiting(null)} footer={
          <>
            <Button className="flex-1" onClick={() => decide('open')}>Open instead</Button>
            <Button tone="primary" className="flex-1" onClick={() => decide('append')}>Add to this one</Button>
          </>
        }>
          <p className="text-sm leading-relaxed text-fog-300">
            Add {waiting.length === 1 ? 'this file' : `these ${waiting.length} files`} to the end of the document, or open {waiting.length === 1 ? 'it' : 'them'} in its place? Edits you have not saved are lost when another document opens.
          </p>
        </Modal>
      )}
      <Suspense>
        {!hasDoc && tool === 'scan' && (
          <Modal title="Scan to PDF" onClose={() => setTool('view')}><ScanPanel /></Modal>
        )}
        {modal === 'settings' && <SettingsModal />}
        {modal === 'export' && hasDoc && <ExportModal />}
      </Suspense>
      <PasswordDialog />
      <JobOverlay />
      <Toasts />
    </div>
  );
}
