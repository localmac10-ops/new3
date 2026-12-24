import { useEffect, useRef, useState } from 'react';
import { Camera, Check, Trash2 } from 'lucide-react';
import type { FieldObject } from '../../types/pdf';
import { updateObject } from '../../store/documentStore';
import { toast, uiStore, useUi, type FormMode } from '../../store/uiStore';
import { attempt } from '../../store/session';
import { deleteSignature, listSignatures, saveSignature, type SavedSignature } from '../../core/storage';
import { photoSignature, strokeOutline, vectorSignature, type InkPoint } from '../../core/signatureEngine';
import { Button, cx, Hint, inputClass, Labeled, Segmented, Swatches, Toggle } from '../ui';
import { DeleteSelected, useSelected } from './selection';

/* ---------- Sign ---------- */

export function SignPanel() {
  const [saved, setSaved] = useState<SavedSignature[]>([]);
  const [color, setColor] = useState('#111827');
  const pending = useUi((s) => s.pendingSignature);
  const photo = useRef<HTMLInputElement>(null);
  useEffect(() => void listSignatures().then(setSaved), []);

  const keep = async (sig: SavedSignature) => {
    setSaved((s) => [...s, sig]);
    uiStore.set({ pendingSignature: sig, selectedId: null });
    toast('Tap the page to place your signature.');
    await saveSignature(sig);
  };
  return (
    <>
      <SignaturePad color={color} onDone={(s) => void attempt(() => keep(s))} />
      <div className="flex items-center justify-between gap-2">
        <Swatches label="Ink colour" colors={['#111827', '#1E3A8A', '#E5283C']} value={color} onChange={setColor} />
        <Button icon={Camera} onClick={() => photo.current?.click()}>From photo</Button>
        <input ref={photo} type="file" accept="image/*" hidden aria-label="Signature photo" onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void attempt(async () => keep(await photoSignature(file)));
        }} />
      </div>
      {saved.length > 0 && (
        <div>
          <p className="mb-2 text-[13px] font-medium text-fog-200">Saved on this device</p>
          <ul className="grid grid-cols-2 gap-2">
            {saved.map((s) => (
              <li key={s.id} className="relative">
                <button type="button" aria-label="Use this signature" aria-pressed={pending?.id === s.id}
                  className={cx('flex h-20 w-full items-center justify-center rounded-lg bg-paper p-3', pending?.id === s.id && 'outline-2 outline-offset-2 outline-red-line')}
                  onClick={() => uiStore.set({ pendingSignature: s, selectedId: null })}>
                  {s.kind === 'vector'
                    ? <svg viewBox={`0 0 ${s.w} ${s.h}`} className="size-full"><path d={s.data} fill={s.color} /></svg>
                    : <img src={s.data} alt="" className="max-h-full max-w-full" />}
                </button>
                <button type="button" aria-label="Delete saved signature" className="absolute right-0 top-0 p-2.5 text-ink-500 hover:text-red-deep"
                  onClick={() => {
                    if (pending?.id === s.id) uiStore.set({ pendingSignature: null });
                    setSaved(saved.filter((x) => x.id !== s.id));
                    void deleteSignature(s.id);
                  }}><Trash2 size={14} aria-hidden /></button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <Hint>{pending ? 'Now tap the page to place it. Drag to move, use the corner to resize.' : 'This draws your signature on the page. It is not a certificate-based digital signature.'}</Hint>
    </>
  );
}

function SignaturePad({ color, onDone }: { color: string; onDone(s: SavedSignature): void }) {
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
            if (!drawing.current) return;
            const batch = e.nativeEvent.getCoalescedEvents?.() ?? [];
            const pts = (batch.length ? batch : [e]).map(point);
            setStrokes((s) => [...s.slice(0, -1), [...s[s.length - 1], ...pts]]);
          }}
          onPointerUp={() => (drawing.current = false)}
          onPointerCancel={() => (drawing.current = false)}>
          <line x1="6%" x2="94%" y1={122} y2={122} stroke="#d8d3c6" pointerEvents="none" />
          <path d={strokes.map(strokeOutline).join('')} fill={color} />
        </svg>
        {strokes.length === 0 && <span className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-ink-500">Sign here</span>}
      </div>
      <div className="mt-3 flex gap-2">
        <Button className="flex-1" disabled={!strokes.length} onClick={() => setStrokes([])}>Clear</Button>
        <Button tone="primary" icon={Check} className="flex-1" disabled={!strokes.length} onClick={() => {
          const sig = vectorSignature(strokes, color);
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
  const field = useSelected('field') as FieldObject | null;
  const set = (patch: Partial<FieldObject>, key: string) => field && updateObject('Edit field', { ...field, ...patch }, `field:${field.id}:${key}`);
  return (
    <>
      <Segmented<FormMode> label="Form mode" value={mode} onChange={(formMode) => uiStore.set({ formMode, selectedId: null })}
        options={[{ value: 'fill', label: 'Fill' }, { value: 'text', label: 'Text' }, { value: 'checkbox', label: 'Check' }, { value: 'dropdown', label: 'List' }]} />
      {!field && <Hint>{mode === 'fill' ? 'Tap a field on the page and type.' : 'Drag a box where the new field should go, or tap for a standard size.'}</Hint>}
      {field && (
        <div className="space-y-4">
          <Labeled label="Field name">
            <input className={inputClass} value={field.name} onChange={(e) => set({ name: e.target.value }, 'name')} />
          </Labeled>
          {field.fieldType === 'dropdown' && (
            <Labeled label="Choices, one per line">
              <textarea rows={3} className={inputClass} value={field.options.join('\n')} onChange={(e) => set({ options: e.target.value.split('\n') }, 'options')} />
            </Labeled>
          )}
          {field.fieldType === 'checkbox'
            ? <Toggle label="Checked" checked={field.value !== ''} onChange={(v) => set({ value: v ? 'On' : '' }, 'value')} />
            : field.fieldType === 'dropdown'
              ? (
                <Labeled label="Selected">
                  <select className={inputClass} value={field.value} onChange={(e) => set({ value: e.target.value }, 'value')}>
                    <option value="">Nothing</option>
                    {[...new Set(field.options.filter(Boolean))].map((o) => <option key={o}>{o}</option>)}
                  </select>
                </Labeled>
              )
              : (
                <>
                  <Labeled label="Value"><input className={inputClass} value={field.value} onChange={(e) => set({ value: e.target.value }, 'value')} /></Labeled>
                  <Toggle label="Several lines" checked={field.multiline} onChange={(multiline) => set({ multiline }, 'multi')} />
                </>
              )}
          <DeleteSelected id={field.id} />
        </div>
      )}
      <Hint>New fields stay fillable in any PDF reader. To lock them, choose Flatten when saving.</Hint>
    </>
  );
}
