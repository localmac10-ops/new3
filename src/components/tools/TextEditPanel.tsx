import { useEffect, useRef, useState } from 'react';
import { Bold, Highlighter, Italic, MousePointer2, PenLine, StickyNote } from 'lucide-react';
import type { FontKind, TextObject } from '../../types/pdf';
import { requireContent, updateObject } from '../../store/documentStore';
import { uiStore, useUi, type AnnotateMode } from '../../store/uiStore';
import { attempt } from '../../store/session';
import { HIGHLIGHT_COLORS, INK_COLORS } from '../../core/annotationEngine';
import { cx, Hint, IconButton, inputClass, Labeled, Segmented, Slider, Swatches } from '../ui';
import { DeleteSelected, useSelected } from './selection';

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
      const engine = await import('../../core/textEditEngine');
      const { unsupportedChars } = await import('../../core/fontEngine');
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
      <p className="text-[13px] tabular-nums text-fog-400" data-testid="wrap-preview">
        Wraps to {object.lines.length} line{object.lines.length === 1 ? '' : 's'} at {object.size.toFixed(1)} pt
      </p>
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
