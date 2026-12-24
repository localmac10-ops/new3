import { memo, useMemo, useRef, useState } from 'react';
import type { PageRef, PdfObject, Rect, TextLine } from '../../types/pdf';
import {
  apply, contains, displayToPdf, localToDisplay, mapRect, pageRotation, pdfToDisplay, rectFromPoints, visualSize, type Point,
} from '../../core/coordinates';
import { addObjects, removeObjects, updateObject, useDoc } from '../../store/documentStore';
import { uiStore, useUi, type UiState } from '../../store/uiStore';
import { attempt } from '../../store/session';
import { getGlyphs, getTextLines } from '../../core/pdfLoader';
import { INK_TENSION, inkPath, makeHighlight, makeInk, makeNote, thinPoints } from '../../core/annotationEngine';
import { makeField } from '../../core/formEngine';
import { BLEED_PT, makeMark, textUnder } from '../../core/redactionMarks';
import { placeSignature } from '../../core/signatureEngine';
import { numberAnchor, numberLabel, watermarkCentres } from '../../core/stampLayout';
import { samplePage } from './viewport';
import { useAsync } from '../hooks';
import { cx } from '../ui';

interface Props {
  page: PageRef;
  index: number;
  size: { w: number; h: number };
  scale: number;
}

type Mode = 'none' | 'pan' | 'pen' | 'area' | 'tap';

/** What a press on the empty page does with the current tool. */
function modeOf(s: UiState): Mode {
  switch (s.tool) {
    case 'annotate': return s.annotateMode === 'pen' ? 'pen' : s.annotateMode === 'highlight' ? 'area' : s.annotateMode === 'note' ? 'tap' : 'pan';
    case 'redact': return 'area';
    case 'forms': return s.formMode === 'fill' ? 'none' : 'area';
    case 'text': return 'tap';
    case 'sign': return s.pendingSignature ? 'tap' : 'pan';
    default: return 'none';
  }
}

/** Font stacks close to the PDF standard fonts. Line widths are forced to match the export. */
export const CSS_FONT = {
  sans: '"Redline Sans", Helvetica, Arial, "Redline Devanagari", "Redline Noto", sans-serif',
  serif: '"Times New Roman", Tinos, "Liberation Serif", Times, "Redline Devanagari", "Redline Noto", serif',
  mono: '"Courier New", Cousine, "Liberation Mono", Courier, "Redline Devanagari", "Redline Noto", monospace',
};

export const PageOverlay = memo(function PageOverlay({ page, index, size, scale }: Props) {
  const all = useDoc((s) => s.content?.objects);
  const objects = useMemo(() => (all ?? []).filter((o) => o.pageId === page.id), [all, page.id]);
  const mode = useUi(modeOf);
  const tool = useUi((s) => s.tool);
  const editing = useUi((s) => s.tool === 'text' && s.textMode === 'edit');
  const selectedId = useUi((s) => s.selectedId);
  const svg = useRef<SVGSVGElement>(null);
  const [draft, setDraft] = useState<{ from: Point; points: Point[] } | null>(null);
  const rotation = pageRotation(page);
  const toPdf = useMemo(() => displayToPdf(page.view, rotation), [page.view, rotation]);
  const lines = useAsync<TextLine[]>(() => (editing ? getTextLines(page) : Promise.resolve([])), [editing, page.sourceId, page.sourceIndex]);
  const covered = objects.flatMap((o) => (o.kind === 'text' && o.cover ? [o.cover.rect] : []));

  const local = (e: { clientX: number; clientY: number }): Point => {
    const r = (svg.current as SVGSVGElement).getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * size.w, y: ((e.clientY - r.top) / r.height) * size.h };
  };
  const pdfPoint = (p: Point) => apply(toPdf, p.x, p.y);

  const down = (e: React.PointerEvent) => {
    if (e.button !== 0 || !e.isPrimary) return setDraft(null); // a second finger means pinch, not ink
    if (mode === 'none' || mode === 'pan') return uiStore.set({ selectedId: null });
    if (mode === 'pen' || mode === 'area') e.currentTarget.setPointerCapture(e.pointerId);
    const p = local(e);
    setDraft({ from: p, points: [p] });
  };
  const move = (e: React.PointerEvent) => {
    if (!draft || !e.isPrimary || mode === 'tap') return;
    const batch = e.nativeEvent.getCoalescedEvents?.() ?? [];
    const pts = (batch.length ? batch : [e]).map(local);
    setDraft({ ...draft, points: mode === 'pen' ? [...draft.points, ...pts] : [pts[pts.length - 1]] });
  };
  const up = (e: React.PointerEvent) => {
    if (!draft) return;
    setDraft(null);
    const end = local(e);
    if (mode === 'tap' && Math.hypot(end.x - draft.from.x, end.y - draft.from.y) * scale > 10) return; // that was a scroll
    const area = mapRect(toPdf, rectFromPoints(draft.from, end));
    void attempt(() => finish(draft.points, area, pdfPoint(end)));
  };

  const finish = async (points: Point[], area: Rect, at: Point) => {
    const ui = uiStore.get();
    if (uiStore.get().selectedId && mode === 'tap') uiStore.set({ selectedId: null });
    const big = Math.max(area.w, area.h) * scale > 6;
    if (mode === 'pen') {
      return addObjects('Draw', [makeInk(page, thinPoints(points, 0.8).map(pdfPoint), ui.inkColor, ui.inkWidth)]);
    }
    if (tool === 'annotate' && ui.annotateMode === 'highlight') {
      if (big) addObjects('Highlight', [makeHighlight(page, area, await getTextLines(page), ui.highlightColor)]);
      return;
    }
    if (tool === 'annotate') {
      const note = makeNote(page, at, '#FFE066');
      addObjects('Add note', [note]);
      return uiStore.set({ selectedId: note.id });
    }
    if (tool === 'redact') {
      if (!big) return uiStore.set({ selectedId: null });
      const mark = makeMark(page, area, textUnder(await getTextLines(page), await getGlyphs(page), area));
      return addObjects('Mark for redaction', [mark]);
    }
    if (tool === 'forms' && ui.formMode !== 'fill') {
      const field = makeField(page, area.w * scale < 8 && area.h * scale < 8 ? { ...at, w: 0, h: 0 } : area, ui.formMode, all ?? []);
      addObjects('Add field', [field]);
      return uiStore.set({ selectedId: field.id });
    }
    if (tool === 'sign' && ui.pendingSignature) {
      const sig = placeSignature(page, at, ui.pendingSignature);
      addObjects('Sign', [sig]);
      return uiStore.set({ selectedId: sig.id, pendingSignature: null, toasts: [] });
    }
    if (tool === 'text') {
      const engine = await import('../../core/textEditEngine');
      if (ui.textMode === 'add') {
        const t = await engine.newText(page, at);
        addObjects('Add text', [t]);
        return uiStore.set({ selectedId: t.id });
      }
      const line = (await getTextLines(page)).find((l) => contains(l.rect, at, 3) && !covered.some((c) => contains(c, at)));
      if (!line) return;
      const shown = mapRect(pdfToDisplay(page.view, rotation), line.rect);
      const sample = samplePage(page.id, shown, size.w);
      const colors = sample ? engine.sampleColors(sample.img, sample.box) : { bg: '#ffffff', ink: '#111827' };
      const t = await engine.editLine(page, line, colors);
      addObjects('Edit text', [t]);
      uiStore.set({ selectedId: t.id });
    }
  };

  const drawing = mode === 'pen' || mode === 'area';
  const canPick = tool !== 'view' && !(tool === 'annotate' && (mode === 'pen' || mode === 'area'));
  const draftRect = draft && mode === 'area' ? rectFromPoints(draft.from, draft.points[draft.points.length - 1]) : null;
  return (
    <>
      <HighlightLayer page={page} objects={objects} size={size} />
      <svg
        ref={svg}
        data-testid={`overlay-${index}`}
        viewBox={`0 0 ${size.w} ${size.h}`}
        className={cx('no-callout absolute inset-0 size-full overflow-visible', drawing ? 'z-[3] cursor-crosshair' : 'z-[1]', tool === 'view' && 'pointer-events-none', mode === 'tap' && 'z-[3]')}
        style={{ touchAction: drawing ? 'none' : 'pan-x pan-y' }}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={() => setDraft(null)}
      >
        <rect width={size.w} height={size.h} fill="transparent" />
        <StampPreview page={page} index={index} size={size} />
        {editing && lines?.map((l, i) => {
          if (covered.some((c) => contains(c, { x: l.rect.x + l.rect.w / 2, y: l.rect.y + l.rect.h / 2 }))) return null;
          const r = mapRect(pdfToDisplay(page.view, rotation), l.rect);
          return <rect key={i} data-line={i} x={r.x - 1} y={r.y - 1} width={r.w + 2} height={r.h + 2} rx={1.5} className="cursor-text fill-red-line/0 stroke-red-line/35 hover:fill-red-line/10 hover:stroke-red-line" strokeWidth={0.7} />;
        })}
        {objects.map((o) => (
          <ObjectView key={o.id} object={o} page={page} scale={scale} toPoint={(e) => pdfPoint(local(e))} selected={o.id === selectedId} pickable={canPick} />
        ))}
        {draft && mode === 'pen' && (
          <PenDraft points={draft.points} />
        )}
        {draftRect && (
          <rect {...{ x: draftRect.x, y: draftRect.y, width: draftRect.w, height: draftRect.h }}
            className={tool === 'redact' ? 'fill-black/80 stroke-red-line' : tool === 'forms' ? 'fill-blue-400/20 stroke-blue-600' : 'fill-yellow-300/40 stroke-yellow-500'}
            strokeWidth={1 / scale} />
        )}
      </svg>
    </>
  );
});

/** Sits outside the overlay's own layer, because multiply only blends with what shares a stacking context. */
function HighlightLayer({ page, objects, size }: { page: PageRef; objects: PdfObject[]; size: { w: number; h: number } }) {
  const toDisplay = pdfToDisplay(page.view, pageRotation(page));
  return (
    <svg aria-hidden viewBox={`0 0 ${size.w} ${size.h}`} className="pointer-events-none absolute inset-0 size-full" style={{ mixBlendMode: 'multiply' }}>
      {objects.map((o) => o.kind === 'highlight' && o.rects.map((r, i) => {
        const d = mapRect(toDisplay, r);
        return <rect key={`${o.id}-${i}`} x={d.x} y={d.y} width={d.w} height={d.h} fill={o.color} />;
      }))}
    </svg>
  );
}

function PenDraft({ points }: { points: Point[] }) {
  const color = useUi((s) => s.inkColor);
  const width = useUi((s) => s.inkWidth);
  return <path d={`M${points.map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join('L')}`} fill="none" stroke={color} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" />;
}

function StampPreview({ page, index, size }: { page: PageRef; index: number; size: { w: number; h: number } }) {
  const stamps = useDoc((s) => s.content?.stamps);
  const count = useDoc((s) => s.content?.pages.length ?? 0);
  if (!stamps) return null;
  const { watermark: wm, numbering: num } = stamps;
  const label = num ? numberLabel(num, index, count) : null;
  const at = num ? numberAnchor(num.position, size.w, size.h, num.size) : null;
  return (
    <g pointerEvents="none" data-stamps={page.id}>
      {wm?.text && watermarkCentres(wm, size.w, size.h).map((c, i) => (
        <text key={i} transform={`translate(${c.x} ${c.y}) rotate(${-wm.angle})`} textAnchor="middle" dy={wm.size * 0.35}
          fontSize={wm.size} fontWeight={700} fill={wm.color} fillOpacity={wm.opacity} fontFamily={CSS_FONT.sans}>{wm.text}</text>
      ))}
      {num && label && at && (
        <text x={at.x} y={at.y} textAnchor={at.align === 0 ? 'start' : at.align === 1 ? 'end' : 'middle'} fontSize={num.size} fill={num.color} fontFamily={CSS_FONT.sans}>{label}</text>
      )}
    </g>
  );
}

interface ObjectProps {
  object: PdfObject;
  page: PageRef;
  scale: number;
  selected: boolean;
  pickable: boolean;
  toPoint(e: { clientX: number; clientY: number }): Point;
}

const RESIZE: Record<PdfObject['kind'], 'free' | 'aspect' | 'width' | null> = {
  redact: 'free', field: 'free', signature: 'aspect', image: 'aspect', text: 'width', highlight: null, ink: null, note: null,
};

function ObjectView({ object, page, scale, selected, pickable, toPoint }: ObjectProps) {
  const [drag, setDrag] = useState<{ kind: 'move' | 'size'; from: Point; now: Point } | null>(null);
  const o = drag ? withDrag(object, drag) : object;
  const rotation = pageRotation(page);
  const m = localToDisplay(o.rect, o.rot, page.view, rotation);
  const { w, h } = visualSize(o.rect, o.rot);
  const px = 1 / scale;

  const begin = (kind: 'move' | 'size') => (e: React.PointerEvent) => {
    if (!pickable || e.button !== 0 || !e.isPrimary) return;
    e.stopPropagation();
    if (uiStore.get().pendingSignature) uiStore.set({ pendingSignature: null });
    uiStore.set({ selectedId: o.id });
    if (kind === 'move' && object.kind === 'highlight') return;
    (e.target as Element).setPointerCapture(e.pointerId);
    const p = toPoint(e);
    setDrag({ kind, from: p, now: p });
  };
  const move = (e: React.PointerEvent) => drag && setDrag({ ...drag, now: toPoint(e) });
  const end = () => {
    if (!drag) return;
    setDrag(null);
    if (Math.hypot(drag.now.x - drag.from.x, drag.now.y - drag.from.y) * scale < 4) return;
    const next = withDrag(object, drag);
    if (next.kind === 'text' && drag.kind === 'size') {
      void attempt(async () => updateObject('Resize text', await (await import('../../core/textEditEngine')).relayout(next, page)));
    } else updateObject(drag.kind === 'move' ? 'Move' : 'Resize', next);
  };

  return (
    <g
      data-object={o.kind}
      data-object-id={o.id}
      transform={`matrix(${m.join(' ')})`}
      className={cx(pickable && 'cursor-move')}
      pointerEvents={pickable ? undefined : 'none'}
      style={{ touchAction: pickable ? 'none' : undefined }}
      onPointerDown={begin('move')}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={() => setDrag(null)}
    >
      <Body o={o} w={w} h={h} page={page} />
      {selected && pickable && (
        <>
          <rect x={-3 * px} y={-3 * px} width={w + 6 * px} height={h + 6 * px} fill="none" className="stroke-red-line" strokeWidth={1.5 * px} strokeDasharray={`${5 * px} ${3 * px}`} pointerEvents="none" />
          {RESIZE[o.kind] && (
            <g onPointerDown={begin('size')} className="cursor-nwse-resize" data-handle="resize">
              <circle cx={w} cy={RESIZE[o.kind] === 'width' ? h / 2 : h} r={20 * px} fill="transparent" />
              <circle cx={w} cy={RESIZE[o.kind] === 'width' ? h / 2 : h} r={6 * px} className="fill-white stroke-red-line" strokeWidth={2 * px} />
            </g>
          )}
          <g role="button" aria-label="Delete" className="cursor-pointer" transform={`translate(${w} ${-4 * px}) scale(${px})`}
            onPointerDown={(e) => {
              e.stopPropagation();
              uiStore.set({ selectedId: null });
              removeObjects('Delete', [o.id]);
            }}>
            <circle r={20} cy={-10} fill="transparent" />
            <circle r={11} cy={-10} className="fill-red-deep" />
            <path d="M-4 -14L4 -6M4 -14L-4 -6" stroke="#fff" strokeWidth={2} strokeLinecap="round" />
          </g>
        </>
      )}
    </g>
  );
}

function withDrag(o: PdfObject, d: { kind: 'move' | 'size'; from: Point; now: Point }): PdfObject {
  const dx = d.now.x - d.from.x;
  const dy = d.now.y - d.from.y;
  if (d.kind === 'move') return { ...o, rect: { ...o.rect, x: o.rect.x + dx, y: o.rect.y + dy } };
  // Work in the object's own upright frame, then map back. The top-left corner stays put.
  const [right, down] = o.rot === 0 ? [dx, -dy] : o.rot === 90 ? [dy, dx] : o.rot === 180 ? [-dx, dy] : [-dy, -dx];
  const old = visualSize(o.rect, o.rot);
  let w = Math.max(8, old.w + right);
  let h = Math.max(8, old.h + down);
  if (RESIZE[o.kind] === 'width') h = old.h;
  if (RESIZE[o.kind] === 'aspect') {
    w = Math.max(16, w);
    h = (w * old.h) / old.w;
  }
  const { x, y, w: rw, h: rh } = o.rect;
  const rect =
    o.rot === 0 ? { x, y: y + rh - h, w, h }
    : o.rot === 90 ? { x, y, w: h, h: w }
    : o.rot === 180 ? { x: x + rw - w, y, w, h }
    : { x: x + rw - h, y: y + rh - w, w: h, h: w };
  return { ...o, rect };
}

const LINE = 1.2;

function Body({ o, w, h, page }: { o: PdfObject; w: number; h: number; page: PageRef }) {
  const showMarks = useUi((s) => s.tool === 'redact');
  switch (o.kind) {
    case 'redact':
      return (
        <g>
          {/* As large as the area that gets burned. */}
          <rect x={-BLEED_PT} y={-BLEED_PT} width={w + 2 * BLEED_PT} height={h + 2 * BLEED_PT} className={showMarks ? 'fill-black/75 stroke-red-line' : 'fill-black/60 stroke-red-line'} strokeWidth={1} />
          <path d={`M0 ${h / 2}H${w}`} className="stroke-red-line" strokeWidth={Math.min(2, h / 6)} />
        </g>
      );
    case 'text':
      return (
        <g>
          {o.cover && <CoverPatch cover={o.cover} o={o} page={page} />}
          <rect width={w} height={h} fill="transparent" />
          {o.lines.map((line, i) => (
            <TextRow key={i} text={line} y={o.size * (LINE * i + 0.95)} o={o} />
          ))}
        </g>
      );
    case 'highlight': {
      // Rects are absolute, so undo the group's own transform first.
      const m = localToDisplay(o.rect, o.rot, page.view, pageRotation(page));
      return (
        <g transform={`matrix(${inverse(m)})`}>
          {o.rects.map((r, i) => {
            const d = mapRect(pdfToDisplay(page.view, pageRotation(page)), r);
            return <rect key={i} x={d.x} y={d.y} width={d.w} height={d.h} fill="transparent" />;
          })}
        </g>
      );
    }
    case 'ink': {
      const toLocal = localFromPdf(o);
      return (
        <g>
          <rect width={w} height={h} fill="transparent" />
          <g transform={toLocal} fill="none" stroke={o.color} strokeWidth={o.width} strokeLinecap="round" strokeLinejoin="round">
            {o.strokes.map((s, i) => <path key={i} d={inkPath(s, INK_TENSION, 'svg')} />)}
          </g>
        </g>
      );
    }
    case 'note':
      return (
        <g>
          <rect x={1} y={1} width={w - 2} height={h - 2} rx={2} fill={o.color} stroke="#333" strokeWidth={0.6} />
          <path d={`M${w * 0.25} ${h * 0.3}H${w * 0.75}M${w * 0.25} ${h * 0.5}H${w * 0.75}M${w * 0.25} ${h * 0.7}H${w * 0.75}`} stroke="#333" strokeWidth={0.6} />
        </g>
      );
    case 'signature':
      return (
        <g>
          <rect width={w} height={h} fill="transparent" />
          <path d={o.path} fill={o.color} transform={`scale(${w / o.viewW})`} />
        </g>
      );
    case 'image':
      return <image href={o.png} width={w} height={h} preserveAspectRatio="none" />;
    case 'field':
      return (
        <g>
          <rect width={w} height={h} className="fill-blue-100 stroke-blue-600" strokeWidth={0.8} />
          {o.fieldType === 'checkbox'
            ? o.value && <path d={`M${w * 0.22} ${h * 0.52}L${w * 0.43} ${h * 0.74}L${w * 0.8} ${h * 0.26}`} className="stroke-ink-900" fill="none" strokeWidth={Math.min(w, h) * 0.12} />
            : <text x={4} y={Math.min(12, Math.max(5, h * 0.62)) * 1.05 + (o.multiline ? 2 : (h - Math.min(12, h * 0.62) * 1.3) / 2)} fontSize={Math.min(12, Math.max(5, h * 0.62))} className={o.value ? 'fill-ink-900' : 'fill-blue-700'}>{o.value || o.name}</text>}
        </g>
      );
  }
}

const inverse = (m: number[]) => {
  const [a, b, c, d, e, f] = m;
  const det = a * d - b * c;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det].join(' ');
};

/** Maps rect-relative PDF coordinates (y up, unrotated) into the object's upright local frame (y down). */
function localFromPdf(o: PdfObject): string {
  const { w, h } = o.rect;
  switch (o.rot) {
    case 0: return `matrix(1 0 0 -1 0 ${h})`;
    case 90: return 'matrix(0 1 1 0 0 0)';
    case 180: return `matrix(-1 0 0 1 ${w} 0)`;
    case 270: return `matrix(0 -1 -1 0 ${h} ${w})`;
  }
}

function CoverPatch({ cover, o, page }: { cover: { rect: Rect; color: string }; o: PdfObject; page: PageRef }) {
  const rotation = pageRotation(page);
  const d = mapRect(pdfToDisplay(page.view, rotation), cover.rect);
  return (
    <g transform={`matrix(${inverse(localToDisplay(o.rect, o.rot, page.view, rotation))})`} pointerEvents="none">
      <rect x={d.x} y={d.y} width={d.w} height={d.h} fill={cover.color} />
    </g>
  );
}

/** Forces each line to the width it will have in the PDF, whatever font the device substitutes. */
function TextRow({ text, y, o }: { text: string; y: number; o: Extract<PdfObject, { kind: 'text' }> }) {
  const width = useAsync(async () => {
    const { ensureScreenFonts, screenMeasure } = await import('../../core/fontEngine');
    await ensureScreenFonts(text);
    return screenMeasure(o)(text, o.size);
  }, [text, o.size, o.font, o.bold, o.italic]);
  return (
    <text
      y={y} fontSize={o.size} fill={o.color} fontFamily={CSS_FONT[o.font]} fontWeight={o.bold ? 700 : 400}
      fontStyle={o.italic ? 'italic' : 'normal'} textLength={width || undefined} lengthAdjust="spacingAndGlyphs"
    >
      {text}
    </text>
  );
}
