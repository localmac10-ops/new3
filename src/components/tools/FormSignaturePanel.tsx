import { useEffect, useRef, useState } from 'react';
import { Camera, Check, Trash2 } from 'lucide-react';
import type { FormFieldOverlay, SavedSignature, SignaturePlacement } from '../../types/pdf';
import { SIGNATURE_VIEW } from '../../core/docContent';
import { DATE_FORMAT, isoToPdfDate, pdfDateToIso } from '../../core/dateFormat';
import { updateItems } from '../../store/documentStore';
import { toast, uiStore, useUi, type FormMode } from '../../store/uiStore';
import { attempt } from '../../store/session';
import { deleteSignature, listSignatures, MAX_SIGNATURES, saveSignature } from '../../core/storage';
import { photoSignature, strokeOutline, vectorSignature, type InkPoint } from '../../core/signatureEngine';
import { Button, cx, Hint, inputClass, Labeled, Segmented, Slider, Swatches, Toggle } from '../ui';
import { DeleteSelected, useSelected } from './selection';

const INKS = ['#111827', '#1E3A8A', '#E5283C'];

/* ---------- Sign ---------- */

export function SignPanel() {
  const [saved, setSaved] = useState<SavedSignature[]>([]);
  const [color, setColor] = useState('#111827');
  const pending = useUi((s) => s.pendingSignature);
  const placed = useSelected('signatures');
  const photo = useRef<HTMLInputElement>(null);
  useEffect(() => void listSignatures().then(setSaved), []);

  const keep = async (sig: SavedSignature) => {
    uiStore.set({ pendingSignature: sig, selectedId: null });
    if (saved.length >= MAX_SIGNATURES) return toast(`Tap the page to place it. It is not kept for next time, because ${MAX_SIGNATURES} signatures are saved already. Delete one to make room.`);
    setSaved((s) => [sig, ...s]);
    toast('Tap the page to place your signature.');
    await saveSignature(sig);
  };
  const nextName = () => {
    let n = saved.length + 1;
    while (saved.some((s) => s.name === `Signature ${n}`)) n++;
    return `Signature ${n}`;
  };
  const rename = (sig: SavedSignature, name: string) => {
    const next = { ...sig, name };
    setSaved(saved.map((s) => (s.id === sig.id ? next : s)));
    void attempt(() => saveSignature(next));
  };
  return (
    <>
      {placed && <PlacedSignature sig={placed} />}
      <SignaturePad color={color} make={(strokes) => vectorSignature(strokes, color, nextName())} onDone={(s) => void attempt(() => keep(s))} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Swatches label="Ink colour" colors={INKS} value={color} onChange={setColor} />
        <Button icon={Camera} className="whitespace-nowrap" onClick={() => photo.current?.click()}>From photo</Button>
        <input ref={photo} type="file" accept="image/*" hidden aria-label="Signature photo" onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void attempt(async () => keep(await photoSignature(file, nextName())));
        }} />
      </div>
      {saved.length > 0 && (
        <div>
          <p className="mb-2 text-[13px] font-medium text-fog-200">Saved on this device, {saved.length} of {MAX_SIGNATURES}</p>
          <ul className="grid grid-cols-2 gap-2">
            {saved.map((s) => (
              <li key={s.id} className="relative">
                <button type="button" aria-label={`Use ${s.name}`} aria-pressed={pending?.id === s.id}
                  className={cx('flex h-20 w-full items-center justify-center rounded-lg bg-paper p-3', pending?.id === s.id && 'outline-2 outline-offset-2 outline-red-line')}
                  onClick={() => uiStore.set({ pendingSignature: s, selectedId: null })}>
                  {s.kind === 'vector'
                    ? <svg viewBox={`0 0 ${SIGNATURE_VIEW} ${SIGNATURE_VIEW / s.aspectRatio}`} className="size-full"><path d={s.svgPathData} fill={s.strokeColorHex} /></svg>
                    : <img src={s.pngDataUrl} alt="" className="max-h-full max-w-full" />}
                </button>
                {/* The bin sits beside the name, not on the picture: a tap meant to use a signature must not delete it. */}
                <div className="mt-1 flex items-center">
                  <input aria-label="Signature name" className="min-h-11 min-w-0 flex-1 rounded-md bg-transparent px-1 text-[13px] text-fog-300 hover:bg-line/6 focus:bg-ink-950" value={s.name}
                    onChange={(e) => rename(s, e.target.value)} />
                  <button type="button" aria-label={`Delete ${s.name}`} title={`Delete ${s.name}`} className="flex size-11 shrink-0 items-center justify-center rounded-lg text-fog-400 transition-colors hover:bg-line/6 hover:text-red-soft"
                    onClick={() => {
                      if (pending?.id === s.id) uiStore.set({ pendingSignature: null });
                      setSaved(saved.filter((x) => x.id !== s.id));
                      void attempt(() => deleteSignature(s.id));
                    }}><Trash2 size={16} aria-hidden /></button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
      <Hint>{pending ? 'Now tap the page to place it. Drag to move, use the corner to resize.' : 'This draws your signature on the page. It is not a certificate-based digital signature.'}</Hint>
    </>
  );
}

function PlacedSignature({ sig }: { sig: SignaturePlacement }) {
  const set = (patch: Partial<SignaturePlacement>, key: string) =>
    updateItems('Edit signature', [{ layer: 'signatures', item: { ...sig, ...patch } }], `signature:${sig.id}:${key}`);
  return (
    <div className="space-y-4 border-b border-line/6 pb-4" data-testid="placed-signature">
      <p className="text-sm font-semibold">Signature on the page</p>
      {sig.kind === 'vector' && (
        <>
          <Swatches label="Signature colour" colors={INKS} value={sig.strokeColorHex} onChange={(strokeColorHex) => set({ strokeColorHex }, 'color')} />
          <Slider label="Bolder strokes" min={0} max={3} step={0.25} value={sig.strokeWidthPt} format={(v) => (v ? `+${v} pt` : 'As drawn')} onChange={(strokeWidthPt) => set({ strokeWidthPt }, 'width')} />
        </>
      )}
      <DeleteSelected id={sig.id} label="Remove from the page" />
    </div>
  );
}

function SignaturePad({ color, make, onDone }: { color: string; make(strokes: InkPoint[][]): SavedSignature | null; onDone(s: SavedSignature): void }) {
  const pad = useRef<SVGSVGElement>(null);
  const [strokes, setStrokes] = useState<InkPoint[][]>([]);
  const drawing = useRef(false);
  const point = (e: React.PointerEvent | PointerEvent): InkPoint => {
    const r = (pad.current as SVGSVGElement).getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top, t: e.timeStamp };
  };
  return (
    <div>
      <div className="relative">
        <svg ref={pad} role="img" aria-label="Signature pad" data-testid="signature-pad"
          className="no-callout h-40 w-full touch-none rounded-xl bg-paper"
          onPointerDown={(e) => {
            if (!e.isPrimary) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            drawing.current = true;
            const p = point(e);
            setStrokes((s) => [...s, [p]]);
          }}
          onPointerMove={(e) => {
            if (!drawing.current || !e.isPrimary) return;
            const batch = e.nativeEvent.getCoalescedEvents?.() ?? [];
            const pts = (batch.length ? batch : [e]).map(point);
            setStrokes((s) => [...s.slice(0, -1), [...s[s.length - 1], ...pts]]);
          }}
          onPointerUp={(e) => e.isPrimary && (drawing.current = false)}
          onPointerCancel={() => (drawing.current = false)}>
          <line x1="6%" x2="94%" y1={122} y2={122} stroke="#d8d3c6" pointerEvents="none" />
          <path d={strokes.map((s) => strokeOutline(s)).join('')} fill={color} />
        </svg>
        {strokes.length === 0 && <span className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-ink-500">Sign here</span>}
      </div>
      <div className="mt-3 flex gap-2">
        <Button disabled={!strokes.length} onClick={() => setStrokes([])}>Clear</Button>
        <Button tone="primary" icon={Check} className="flex-1 whitespace-nowrap" disabled={!strokes.length} onClick={() => {
          const sig = make(strokes);
          if (!sig) return toast('That was too short. Try again.', 'error');
          setStrokes([]);
          onDone(sig);
        }}>Use signature</Button>
      </div>
    </div>
  );
}

/* ---------- Forms ---------- */

export function FormsPanel() {
  const mode = useUi((s) => s.formMode);
  const field = useSelected('formFields');
  const set = (patch: Partial<FormFieldOverlay>, key: string) => 
    field && updateItems('Edit field', [{ layer: 'formFields', item: { ...field, ...patch } }], `field:${field.id}:${key}`);
  return (
    <>
      <Segmented<FormMode> label="Form mode" value={mode} onChange={(formMode) => uiStore.set({ formMode, selectedId: null })}
        options={[{ value: 'fill', label: 'Fill' }, { value: 'text', label: 'Text' }, { value: 'checkbox', label: 'Check' }, { value: 'date', label: 'Date' }, { value: 'dropdown', label: 'List' }]} />
      {!field && <Hint>{mode === 'fill' ? 'Tap a field on the page and type.' : 'Drag a box where the new field should go, or tap for a standard size.'}</Hint>}
      {field && (
        <div className="space-y-4">
          <Labeled label="Field name">
            <input className={inputClass} value={field.name} onChange={(e) => set({ name: e.target.value }, 'name')} />
          </Labeled>
          {field.fieldType === 'dropdown' && (
            <Labeled label="Choices, one per line">
              <textarea rows={3} className={inputClass} value={(field.options ?? []).join('\n')} onChange={(e) => set({ options: e.target.value.split('\n') }, 'options')} />
            </Labeled>
          )}
          {field.fieldType === 'checkbox'
            ? <Toggle label="Checked" checked={field.value === true} onChange={(value) => set({ value }, 'value')} />
            : field.fieldType === 'dropdown'
              ? (
                <Labeled label="Selected">
                  <select className={inputClass} value={String(field.value)} onChange={(e) => set({ value: e.target.value }, 'value')}>
                    <option value="">Nothing</option>
                    {[...new Set((field.options ?? []).filter(Boolean))].map((o) => <option key={o}>{o}</option>)}
                  </select>
                </Labeled>
              )
              : field.fieldType === 'date'
              ? (
                <Labeled label="Value">
                  <input type="date" className={inputClass} value={pdfDateToIso(String(field.value), DATE_FORMAT) ?? ''} onChange={(e) => set({ value: isoToPdfDate(e.target.value, DATE_FORMAT) }, 'value')} />
                </Labeled>
              )
              : (
                <>
                  <Labeled label="Value"><input className={inputClass} value={String(field.value)} onChange={(e) => set({ value: e.target.value }, 'value')} /></Labeled>
                  <Toggle label="Several lines" checked={field.multiline ?? false} onChange={(multiline) => set({ multiline }, 'multi')} />
                </>
              )}
          <Toggle label="Required" hint="PDF readers ask for it before sending the form" checked={field.required ?? false} onChange={(required) => set({ required }, 'required')} />
          <DeleteSelected id={field.id} label="Delete this field" />
        </div>
      )}
      <Hint>New fields stay fillable in any PDF reader. To lock them, choose Flatten when saving.</Hint>
    </>
  );
}
