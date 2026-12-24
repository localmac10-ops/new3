import { useEffect, useRef, useState } from 'react';
import { Download, EyeOff, Share2 } from 'lucide-react';
import { docStore, useDoc } from '../../store/documentStore';
import { attempt, canShare, countMarks, downloadBlob, exportDocument, shareBlob } from '../../store/session';
import { setTool, toast, uiStore } from '../../store/uiStore';
import { Button, formatBytes, Hint, inputClass, Labeled, Modal, Segmented, Toggle } from '../ui';

export default function ExportModal() {
  const content = useDoc((s) => s.content);
  const [name, setName] = useState(docStore.get().name);
  const [flatten, setFlatten] = useState(false);
  const [strip, setStrip] = useState(false);
  const [blob, setBlob] = useState<Blob | null>(null);
  const run = useRef(0);
  const marks = countMarks(content);
  const close = () => uiStore.set({ modal: null });

  // The file is built before the buttons unlock: sharing must start right on the tap.
  useEffect(() => {
    if (marks > 0) return;
    const ticket = ++run.current;
    setBlob(null);
    void exportDocument({ flattenForms: flatten, stripMetadata: strip }).then((b) => ticket === run.current && setBlob(b ?? null));
    return () => {
      run.current++;
    };
  }, [flatten, strip, marks]);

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
  const saved = () => docStore.set({ dirty: false });
  return (
    <Modal title="Save PDF" onClose={close} footer={
      <>
        {blob && canShare(blob, fileName) && (
          <Button icon={Share2} className="flex-1" onClick={() => void attempt(async () => {
            await shareBlob(blob, fileName);
            saved();
          })}>Share</Button>
        )}
        <Button tone="primary" icon={Download} className="flex-1" disabled={!blob} onClick={() => {
          if (!blob) return;
          downloadBlob(blob, fileName);
          saved();
          toast(`Saved ${fileName}`, 'success');
          close();
        }}>{blob ? `Download, ${formatBytes(blob.size)}` : 'Preparing'}</Button>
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
