import { useEffect, useRef, useState } from 'react';
import { Check, Download, EyeOff, Minimize2, Printer, RotateCw, Share2 } from 'lucide-react';
import { docStore, useDoc } from '../../store/documentStore';
import { canShare, countMarks, downloadBlob, exportDocument, printBlob, shareBlob, useCompressed as applyCompressed } from '../../store/session';
import { compressStore, freshCopy, useCompress } from '../../store/compressStore';
import { isNative } from '../../core/native';
import { livePages } from '../../core/docContent';
import { hasFillableFields } from '../../core/pdfLoader';
import { setTool, uiStore } from '../../store/uiStore';
import { Button, formatBytes, Hint, inputClass, Labeled, Modal, Segmented, Toggle } from '../ui';

/** Last in the footer whatever stands beside it: full width on a phone, the widest button of one row on a wide screen. */
const MAIN_ACTION = 'order-last basis-full whitespace-nowrap md:basis-0 md:flex-[2]';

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
  // Compress made a smaller copy that was neither downloaded into the document nor dropped. Saving must not pass over it in silence.
  const smaller = freshCopy(useCompress((s) => s.copy), content);
  const offer = smaller?.result.improved ? smaller.result : null;
  const [switched, setSwitched] = useState<{ before: number; after: number } | null>(null);
  // Only a document with form fields is asked what to do with them.
  const [fields, setFields] = useState(false);
  useEffect(() => {
    if (!content) return setFields(false);
    let live = true;
    // When the file cannot be asked, the choice stays: flattening nothing does no harm.
    void hasFillableFields(content).then((yes) => live && setFields(yes), () => live && setFields(true));
    return () => {
      live = false;
    };
  }, [content]);
  const flat = flatten && fields;
  const close = () => uiStore.set({ modal: null });

  // The file is built before the buttons unlock: sharing must start right on the tap.
  useEffect(() => {
    if (marks > 0) return;
    const ticket = ++run.current;
    setBlob(null);
    setFailed(false);
    // A build nobody waits for any more (a switch was flipped, the dialog closed) stops at once.
    const stale = new AbortController();
    void exportDocument({ flattenForms: flat, stripMetadata: strip }, stale.signal).then((b) => {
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
  }, [flat, strip, marks, tries, content]);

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
      // On a phone the main button has a row of its own, so its words and the size stay on one line. Other actions share the row above it.
      <div className="flex w-full flex-wrap gap-2">
        {blob && canShare(blob, fileName) && (
          <Button icon={Share2} className="flex-1" disabled={busy} onClick={() => void deliver(shareBlob, undefined, !isNative())}>Share</Button>
        )}
        {/* Android's print dialog reports that it opened, not that paper came out, so printing does not count as saved either. */}
        {blob && isNative() && (
          <Button icon={Printer} className="flex-1" disabled={busy} onClick={() => void deliver((b, n) => printBlob(b, n, content ? livePages(content).length : undefined), undefined, false)}>Print</Button>
        )}
        {failed ? (
          <Button tone="primary" icon={RotateCw} className={MAIN_ACTION} onClick={() => setTries((n) => n + 1)}>Try again</Button>
        ) : (
          <Button tone={offer ? 'secondary' : 'primary'} icon={Download} className={MAIN_ACTION} disabled={!blob || busy} onClick={() => void deliver((b, n) => downloadBlob(b, n, true), close)}>
            {blob ? `${isNative() ? 'Save to device' : 'Download'}, ${formatBytes(blob.size)}` : 'Preparing'}
          </Button>
        )}
      </div>
    }>
      {offer && (
        <div data-testid="smaller-offer" className="space-y-3 rounded-xl bg-red-line/10 p-3 ring-1 ring-inset ring-red-line/40">
          <div>
            <p className="text-sm font-semibold text-fog-50">This saves the full-size document</p>
            <p className="text-[13px] leading-relaxed text-fog-300">
              Compress made a smaller copy of {formatBytes(offer.after)}, but the open document is still the {formatBytes(offer.before)} one, and that is what gets saved here.
            </p>
          </div>
          <Button tone="primary" icon={Minimize2} wide disabled={busy} onClick={() => {
            setBusy(true);
            void applyCompressed(offer.bytes).then(() => {
              // The store drops the copy once the document has really been replaced.
              if (!compressStore.get().copy) setSwitched({ before: offer.before, after: offer.after });
            }).finally(() => setBusy(false));
          }}>Use the smaller version</Button>
        </div>
      )}
      {!offer && switched && (
        <p role="status" data-testid="smaller-used" className="flex items-start gap-2 text-[13px] leading-relaxed text-fog-300">
          <Check size={16} strokeWidth={2.5} className="mt-0.5 shrink-0 text-ok" aria-hidden />
          <span>The smaller version is now the open document: {formatBytes(switched.after)}, was {formatBytes(switched.before)}. Undo brings the original back.</span>
        </p>
      )}
      <Labeled label="File name"><input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} /></Labeled>
      {fields && (
        <div className="space-y-2">
          <p className="text-[13px] font-medium text-fog-200">Form fields</p>
          <Segmented label="Form fields" value={flatten ? 'flat' : 'live'} onChange={(v) => setFlatten(v === 'flat')} options={[{ value: 'live', label: 'Keep fillable' }, { value: 'flat', label: 'Flatten' }]} />
          <Hint>{flatten ? 'Answers become plain page content that nobody can edit.' : 'Whoever gets the file can still fill in or change the answers.'}</Hint>
        </div>
      )}
      <Toggle label="Remove metadata" hint="Hidden author, title, dates and software" checked={strip} onChange={setStrip} />
    </Modal>
  );
}
