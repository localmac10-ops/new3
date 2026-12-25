import { useEffect, useRef, useState } from 'react';
import { Bold, Highlighter, Italic, MousePointer2, PenLine, StickyNote, Undo2 } from 'lucide-react';
import type { FontFamily, InlineTextEdit } from '../../types/pdf';
import { requireContent, updateItems } from '../../store/documentStore';
import { uiStore, useUi, type AnnotateMode } from '../../store/uiStore';
import { attempt } from '../../store/session';
import { HIGHLIGHT_COLORS, INK_COLORS } from '../../core/annotationEngine';
import { overflows } from '../../core/textLayout';
import { cx, Hint, IconButton, inputClass, Labeled, Segmented, Slider, Swatches, Toggle } from '../ui';
import { DeleteSelected, useSelected } from './selection';

/* ---------- Text ---------- */

export function TextPanel() {
  const mode = useUi((s) => s.textMode);
  const selected = useSelected('textEdits');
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

function TextEditor({ object }: { object: InlineTextEdit }) {
  const [text, setText] = useState(object.newText);
  const [missing, setMissing] = useState<string[]>([]);
  const area = useRef<HTMLTextAreaElement>(null);
  const run = useRef(0);
  useEffect(() => {
    area.current?.focus({ preventScroll: true });
    area.current?.select();
  }, []);

  const change = (patch: Partial<InlineTextEdit>) => {
    const ticket = ++run.current;
    void attempt(async () => {
      const engine = await import('../../core/textEditEngine');
      const { unsupportedChars } = await import('../../core/fontEngine');
      const now = requireContent().textEdits.find((o) => o.id === object.id);
      const page = requireContent().pages.find((p) => p.id === object.pageId);
      if (!now || !page) return;
      const next = await engine.relayout({ ...now, ...patch }, page);
      setMissing(await unsupportedChars(next.newText, next.fontFamily));
      // Typing is faster than measuring: only the newest result counts.
      if (ticket === run.current) updateItems('Edit text', [{ layer: 'textEdits', item: next }], `text:${object.id}`);
    });
  };
  const oneStyle = object.fontFamily === 'NotoSans'; // only the regular weight is bundled
  return (
    <div className="space-y-4">
      <Labeled label="Text">
        <textarea ref={area} rows={3} className={cx(inputClass, 'resize-y')} value={text}
          onChange={(e) => {
            setText(e.target.value);
            change({ newText: e.target.value });
          }} />
      </Labeled>
      <p className="text-[13px] tabular-nums text-fog-400" data-testid="wrap-preview">
        Wraps to {object.lines.length} line{object.lines.length === 1 ? '' : 's'} at {object.fittedSizePt.toFixed(1)} pt
      </p>
      {missing.length > 0 && <p role="alert" className="text-[13px] text-red-soft">No bundled font can draw: {missing.join(' ')}</p>}
      <div className="flex items-center gap-2">
        <select aria-label="Font" className={inputClass} value={object.fontFamily} onChange={(e) => {
          const fontFamily = e.target.value as FontFamily;
          change(fontFamily === 'NotoSans' ? { fontFamily, bold: false, italic: false } : { fontFamily });
        }}>
          <option value="Helvetica">Helvetica</option>
          <option value="TimesRoman">Times</option>
          <option value="Courier">Courier</option>
          <option value="NotoSans">Noto Sans</option>
        </select>
        <IconButton icon={Bold} label="Bold" active={object.bold} disabled={oneStyle} onClick={() => change({ bold: !object.bold })} />
        <IconButton icon={Italic} label="Italic" active={object.italic} disabled={oneStyle} onClick={() => change({ italic: !object.italic })} />
      </div>
      <Slider label="Size" min={5} max={72} step={0.5} value={object.fontSizePt} onChange={(fontSizePt) => change({ fontSizePt })}
        format={(v) => (object.fittedSizePt < v - 0.05 ? `${v} pt, shrunk to ${object.fittedSizePt.toFixed(1)}` : `${v} pt`)} />
      <Slider label="Line spacing" min={1} max={2} step={0.05} value={object.lineHeightMultiplier} format={(v) => v.toFixed(2)} onChange={(lineHeightMultiplier) => change({ lineHeightMultiplier })} />
      <Toggle label="Grow with the text" hint="Off keeps the box size, and the text shrinks to fit" checked={object.autoExpandHeight} onChange={(autoExpandHeight) => change({ autoExpandHeight })} />
      {overflows(object) && <p role="alert" className="text-[13px] text-red-soft">The text does not fit. Make the box larger or the text shorter.</p>}
      <Swatches label="Text colour" colors={['#111827', '#E5283C', '#1C4ED8', '#FFFFFF']} value={object.textColorHex} onChange={(textColorHex) => change({ textColorHex })} />
      {!object.isNewBlock && <Hint>The old text is covered, not deleted, and can still be copied. Use Redact for anything secret.</Hint>}
      {/* Removing the edit of a line uncovers the line. It does not delete the line. */}
      {object.isNewBlock
        ? <DeleteSelected id={object.id} label="Delete this text" />
        : <DeleteSelected id={object.id} label="Discard this edit, keep the original line" icon={Undo2} />}
    </div>
  );
}

/* ---------- Mark up ---------- */

const percent = (v: number) => `${Math.round(v * 100)}%`;

export function AnnotatePanel() {
  const mode = useUi((s) => s.annotateMode);
  const highlight = useUi((s) => s.highlightColor);
  const ink = useUi((s) => s.inkColor);
  const width = useUi((s) => s.inkWidth);
  const selected = useSelected('annotations');
  const note = selected?.kind === 'note' ? selected : null;
  const highlightOpacity = useUi((s) => s.highlightOpacity);
  const inkOpacity = useUi((s) => s.inkOpacity);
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
          <Slider label="Opacity" min={0.1} max={1} step={0.05} value={highlightOpacity} format={percent} onChange={(v) => uiStore.set({ highlightOpacity: v })} />
          <Hint>Drag across text. The highlight snaps to the lines you touch.</Hint>
        </>
      )}
      {mode === 'pen' && (
        <>
          <Swatches label="Pen colour" colors={INK_COLORS} value={ink} onChange={(inkColor) => uiStore.set({ inkColor })} />
          <Slider label="Thickness" min={0.5} max={12} step={0.5} value={width} format={(v) => `${v} pt`} onChange={(inkWidth) => uiStore.set({ inkWidth })} />
          <Slider label="Opacity" min={0.1} max={1} step={0.05} value={inkOpacity} format={percent} onChange={(v) => uiStore.set({ inkOpacity: v })} />
        </>
      )}
      {mode === 'select' && <Hint>Tap a drawing or note to move or delete it.</Hint>}
      {mode === 'note' && !note && <Hint>Tap the page to drop a note.</Hint>}
      {note && (
        <div className="space-y-4">
          <Labeled label="Note">
            <textarea key={note.id} autoFocus rows={3} className={inputClass} placeholder="Write a comment" value={note.noteText}
              onChange={(e) => updateItems('Edit note', [{ layer: 'annotations', item: { ...note, noteText: e.target.value } }], `note:${note.id}`)} />
          </Labeled>
          <DeleteSelected id={note.id} label="Delete this note" />
        </div>
      )}
    </>
  );
}
