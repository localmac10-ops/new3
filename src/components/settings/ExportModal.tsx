import { useEffect, useRef, useState } from 'react';
import { Download, EyeOff, RotateCw, Share2 } from 'lucide-react';
import { docStore, useDoc } from '../../store/documentStore';
import { canShare, countMarks, downloadBlob, exportDocument, shareBlob } from '../../store/session';
import { isNative } from '../../core/native';
import { setTool, uiStore } from '../../store/uiStore';
import { Button, formatBytes, Hint, inputClass, Labeled, Modal, Segmented, Toggle } from '../ui';

export default function ExportModal() {
  const content = useDoc((s) => s.content);
  const [name, setName] = useState(docStore.get().name);
  const [flatten, setFlatten] = useState(false);
  const [strip, setStrip] = useState(false);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [tries, setTries] = useState(0);
  const run = useRef(0);
  const marks = countMarks(content);
  const close = () => uiStore.set({ modal: null });

  // The file is built before the buttons unlock: sharing must start right on the tap.
  useEffect(() => {
    if (marks > 0) return;
    const ticket = ++run.current;
    setBlob(null);
    setFailed(false);
    // A build nobody waits for any more (a switch was flipped, the dialog closed) stops at once.
    const stale = new AbortController();
    void exportDocument({ flattenForms: flatten, stripMetadata: strip }, stale.signal).then((b) => {
      if (ticket !== run.current) return;
      setBlob(b ?? null);
      // The reason was already shown. Without this the button would say "Preparing" for ever.
      setFailed(!b);
    });
    return () => {
      run.current++;
      stale.abort();
    };
    // `content`: files from another app can be added to the document while this dialog is open.
  }, [flatten, strip, marks, tries, content]);

  const fileName = `${name.trim().replace(/[\\/:*?"<>|]+/g, '-') || 'document'}.pdf`;
  if (marks > 0) {
    return (
      <Modal title="Save PDF" onClose={close} footer={
        <Button tone="primary" icon={EyeOff} wide onClick={() => {
          close();
          setTool('redact');
        }}>Go to Redact</Button>
      }>
        <p className="text-sm leading-relaxed text-fog-300">
          {marks} redaction mark{marks === 1 ? ' is' : 's are'} not applied yet, so the text underneath is still in the file. Apply or clear the marks before saving.
        </p>
      </Modal>
    );
  }
  // Saving and sharing wait for a system picker in the Android app. Until it is gone, a second tap does nothing.
  // The Android share sheet reports that it opened, not that a file went anywhere, so sharing there does not count as saved.
  const deliver = async (send: (b: Blob, name: string) => Promise<boolean>, after?: () => void, kept = true) => {
    if (!blob || busy) return;
    setBusy(true);
    try {
      if (!(await send(blob, fileName))) return;
      if (kept) docStore.set({ dirty: false });
      after?.();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Save PDF" onClose={close} footer={
      <>
        {blob && canShare(blob, fileName) && (
          <Button icon={Share2} className="flex-1" disabled={busy} onClick={() => void deliver(shareBlob, undefined, !isNative())}>Share</Button>
        )}
        {failed ? (
          <Button tone="primary" icon={RotateCw} className="flex-1" onClick={() => setTries((n) => n + 1)}>Try again</Button>
        ) : (
          <Button tone="primary" icon={Download} className="flex-1" disabled={!blob || busy} onClick={() => void deliver((b, n) => downloadBlob(b, n, true), close)}>
            {blob ? `${isNative() ? 'Save to device' : 'Download'}, ${formatBytes(blob.size)}` : 'Preparing'}
          </Button>
        )}
      </>
    }>
      <Labeled label="File name"><input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} /></Labeled>
      <div className="space-y-2">
        <p className="text-[13px] font-medium text-fog-200">Form fields</p>
        <Segmented label="Form fields" value={flatten ? 'flat' : 'live'} onChange={(v) => setFlatten(v === 'flat')} options={[{ value: 'live', label: 'Keep fillable' }, { value: 'flat', label: 'Flatten' }]} />
        {flatten && <Hint>Answers become plain page content that nobody can edit.</Hint>}
        <Toggle label="Remove metadata" hint="Author, title, dates, software and XMP data" checked={strip} onChange={setStrip} />
      </div>
    </Modal>
  );
}
