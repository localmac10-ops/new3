import { useEffect, useRef, useState } from 'react';
import { Bold, Camera, Check, Highlighter, Italic, MousePointer2, PenLine, StickyNote, Trash2 } from 'lucide-react';
import type { FieldObject, FontKind, NumberPosition, TextObject } from '../../types/pdf';
import { removeObjects, requireContent, setStamps, updateObject, useDoc } from '../../store/documentStore';
import { toast, uiStore, useUi, type AnnotateMode, type FormMode } from '../../store/uiStore';
import { attempt } from '../../store/session';
import { deleteSignature, listSignatures, saveSignature, type SavedSignature } from '../../core/storage';
import { HIGHLIGHT_COLORS, INK_COLORS } from '../../engines/annotationEngine';
import { photoSignature, strokeOutline, vectorSignature, type InkPoint } from '../../engines/signatureEngine';
import { DEFAULT_NUMBERING, DEFAULT_WATERMARK } from '../../engines/stampLayout';
import { Button, cx, Hint, IconButton, inputClass, Labeled, Segmented, Slider, Swatches, Toggle } from '../ui';

function useSelected<K extends string>(kind: K) {
  const id = useUi((s) => s.selectedId);
  const o = useDoc((s) => s.content?.objects.find((x) => x.id === id));
  return o && o.kind === kind ? o : null;
}

const DeleteSelected = ({ id }: { id: string }) => (
  <Button icon={Trash2} wide onClick={() => {
    uiStore.set({ selectedId: null });
    removeObjects('Delete', [id]);
  }}>Delete</Button>
);

/* ---------- Text ---------- */

export function TextPanel() {
  const mode = useUi((s) => s.textMode);
  const selected = useSelected('text') as TextObject | null;
  return (
    <>
      <Segmented label="Text mode" value={mode} onChange={(textMode) => uiStore.set({ textMode, selectedId: null })}
        options={[{ value: 'edit', label: 'Edit a line' }, { value: 'add', label: 'Add text' }]} />
      {selected ? <TextEditor key={selected.id} object={selected} /> : (
        <Hint>{mode === 'edit' ? 'Tap an outlined line to rewrite it. Longer text wraps, then shrinks to fit.' : 'Tap the page where the text should start.'}</Hint>
      )}
    </>
  );
}

function TextEditor({ object }: { object: TextObject }) {
  const [text, setText] = useState(object.text);
  const [missing, setMissing] = useState<string[]>([]);
  const area = useRef<HTMLTextAreaElement>(null);
  const run = useRef(0);
  useEffect(() => {
    area.current?.focus({ preventScroll: true });
    area.current?.select();
  }, []);

  const change = (patch: Partial<TextObject>) => {
    const ticket = ++run.current;
    void attempt(async () => {
      const engine = await import('../../engines/textEditEngine');
      const { unsupportedChars } = await import('../../engines/fontEngine');
      const now = requireContent().objects.find((o) => o.id === object.id);
      const page = requireContent().pages.find((p) => p.id === object.pageId);
      if (!now || now.kind !== 'text' || !page) return;
      const next = await engine.relayout({ ...now, ...patch }, page);
      if (patch.text !== undefined) setMissing(await unsupportedChars(patch.text));
      // Typing is faster than measuring: only the newest result counts.
      if (ticket === run.current) updateObject('Edit text', next, `text:${object.id}`);
    });
  };
  return (
    <div className="space-y-4">
      <Labeled label="Text">
        <textarea ref={area} rows={3} className={cx(inputClass, 'resize-y')} value={text}
          onChange={(e) => {
            setText(e.target.value);
            change({ text: e.target.value });
          }} />
      </Labeled>
      {missing.length > 0 && <p role="alert" className="text-[13px] text-red-soft">No bundled font can draw: {missing.join(' ')}</p>}
      <div className="flex items-center gap-2">
        <select aria-label="Font" className={inputClass} value={object.font} onChange={(e) => change({ font: e.target.value as FontKind })}>
          <option value="sans">Helvetica</option>
          <option value="serif">Times</option>
          <option value="mono">Courier</option>
        </select>
        <IconButton icon={Bold} label="Bold" active={object.bold} onClick={() => change({ bold: !object.bold })} />
        <IconButton icon={Italic} label="Italic" active={object.italic} onClick={() => change({ italic: !object.italic })} />
      </div>
      <Slider label="Size" min={5} max={72} step={0.5} value={object.wantedSize} onChange={(wantedSize) => change({ wantedSize })}
        format={(v) => (object.size < v - 0.05 ? `${v} pt, shrunk to ${object.size.toFixed(1)}` : `${v} pt`)} />
      <Swatches label="Text colour" colors={['#111827', '#E5283C', '#1C4ED8', '#FFFFFF']} value={object.color} onChange={(color) => change({ color })} />
      {object.cover && <Hint>The old text is covered, not deleted, and can still be copied. Use Redact for anything secret.</Hint>}
      <DeleteSelected id={object.id} />
    </div>
  );
}

/* ---------- Mark up ---------- */

export function AnnotatePanel() {
  const mode = useUi((s) => s.annotateMode);
  const highlight = useUi((s) => s.highlightColor);
  const ink = useUi((s) => s.inkColor);
  const width = useUi((s) => s.inkWidth);
  const note = useSelected('note');
  return (
    <>
      <Segmented<AnnotateMode> label="Mark up mode" value={mode} onChange={(annotateMode) => uiStore.set({ annotateMode, selectedId: null })}
        options={[
          { value: 'highlight', label: 'Highlight', icon: Highlighter }, { value: 'pen', label: 'Pen', icon: PenLine },
          { value: 'note', label: 'Note', icon: StickyNote }, { value: 'select', label: 'Move', icon: MousePointer2 },
        ]} />
      {mode === 'highlight' && (
        <>
          <Swatches label="Highlight colour" colors={HIGHLIGHT_COLORS} value={highlight} onChange={(highlightColor) => uiStore.set({ highlightColor })} />
          <Hint>Drag across text. The highlight snaps to the lines you touch.</Hint>
        </>
      )}
      {mode === 'pen' && (
        <>
          <Swatches label="Pen colour" colors={INK_COLORS} value={ink} onChange={(inkColor) => uiStore.set({ inkColor })} />
          <Slider label="Thickness" min={0.5} max={12} step={0.5} value={width} format={(v) => `${v} pt`} onChange={(inkWidth) => uiStore.set({ inkWidth })} />
        </>
      )}
      {mode === 'select' && <Hint>Tap a drawing or note to move or delete it.</Hint>}
      {mode === 'note' && !note && <Hint>Tap the page to drop a note.</Hint>}
      {note && note.kind === 'note' && (
        <div className="space-y-4">
          <Labeled label="Note">
            <textarea key={note.id} autoFocus rows={3} className={inputClass} placeholder="Write a comment" value={note.text}
              onChange={(e) => updateObject('Edit note', { ...note, text: e.target.value }, `note:${note.id}`)} />
          </Labeled>
          <DeleteSelected id={note.id} />
        </div>
      )}
    </>
  );
}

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

/* ---------- Stamp ---------- */

const POSITIONS: { value: NumberPosition; label: string }[] = [
  { value: 'tl', label: 'Top left' }, { value: 'tc', label: 'Top centre' }, { value: 'tr', label: 'Top right' },
  { value: 'bl', label: 'Bottom left' }, { value: 'bc', label: 'Bottom centre' }, { value: 'br', label: 'Bottom right' },
];

export function StampPanel() {
  const stamps = useDoc((s) => s.content?.stamps);
  if (!stamps) return null;
  const { watermark: wm, numbering: num } = stamps;
  const setWm = (p: Partial<typeof DEFAULT_WATERMARK>) => wm && setStamps('Watermark', { watermark: { ...wm, ...p } });
  const setNum = (p: Partial<typeof DEFAULT_NUMBERING>) => num && setStamps('Page numbers', { numbering: { ...num, ...p } });
  return (
    <>
      <Toggle label="Watermark" hint="On every page, as crisp vector text" checked={wm !== null}
        onChange={(on) => setStamps('Watermark', { watermark: on ? DEFAULT_WATERMARK : null })} />
      {wm && (
        <div className="space-y-3">
          <Labeled label="Watermark text"><input className={inputClass} value={wm.text} onChange={(e) => setWm({ text: e.target.value })} /></Labeled>
          <Slider label="Size" min={12} max={160} value={wm.size} format={(v) => `${v} pt`} onChange={(size) => setWm({ size })} />
          <Slider label="Opacity" min={0.05} max={0.9} step={0.05} value={wm.opacity} format={(v) => `${Math.round(v * 100)}%`} onChange={(opacity) => setWm({ opacity })} />
          <Slider label="Angle" min={-90} max={90} step={5} value={wm.angle} format={(v) => `${v}°`} onChange={(angle) => setWm({ angle })} />
          <Swatches label="Watermark colour" colors={['#E5283C', '#6B7280', '#1C4ED8']} value={wm.color} onChange={(color) => setWm({ color })} />
          <Toggle label="Repeat across the page" checked={wm.tiled} onChange={(tiled) => setWm({ tiled })} />
        </div>
      )}
      <div className="border-t border-white/6 pt-3">
        <Toggle label="Page numbers" checked={num !== null} onChange={(on) => setStamps('Page numbers', { numbering: on ? DEFAULT_NUMBERING : null })} />
      </div>
      {num && (
        <div className="space-y-3">
          <Labeled label="Format: {n} is the page, {total} the last page">
            <input className={inputClass} value={num.format} onChange={(e) => setNum({ format: e.target.value })} />
          </Labeled>
          <Labeled label="Position">
            <select className={inputClass} value={num.position} onChange={(e) => setNum({ position: e.target.value as NumberPosition })}>
              {POSITIONS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
            </select>
          </Labeled>
          <Slider label="Size" min={6} max={28} value={num.size} format={(v) => `${v} pt`} onChange={(size) => setNum({ size })} />
          <Labeled label="First number">
            <input type="number" min={0} className={inputClass} value={num.start} onChange={(e) => setNum({ start: Math.max(0, Math.floor(Number(e.target.value) || 0)) })} />
          </Labeled>
          <Toggle label="Skip the first page" checked={num.skipFirst} onChange={(skipFirst) => setNum({ skipFirst })} />
        </div>
      )}
    </>
  );
}
