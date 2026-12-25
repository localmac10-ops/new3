import { memo, useEffect, useMemo, useRef, useState } from 'react';
import type { FontFamily, InlineTextEdit, PageDescriptor, PdfRect, Placed, Rotation, TextLine } from '../../types/pdf';
import {
  apply, contains, displayToPdf, localToDisplay, mapRect, pageRotation, pdfToDisplay, rectFromPoints, visualSize, type Point,
} from '../../core/coordinates';
import { annotationRect, livePages, placedItems, placedRect, SIGNATURE_VIEW } from '../../core/docContent';
import { addItems, removeItems, updateItems, useDoc } from '../../store/documentStore';
import { uiStore, useUi, type UiState } from '../../store/uiStore';
import { attempt } from '../../store/session';
import { getGlyphs, getTextLines, withFontStyle } from '../../core/pdfLoader';
import { INK_TENSION, inkPath, makeHighlight, makeInk, makeNote, thinPoints } from '../../core/annotationEngine';
import { makeField } from '../../core/formEngine';
import { BLEED_PT, makeMark, textUnder } from '../../core/redactionMarks';
import { placeSignature } from '../../core/signatureEngine';
import { numberAnchor, numberLabel, watermarkCentres } from '../../core/stampLayout';
import { BASELINE } from '../../core/textLayout';
import { onStrokeCancel, samplePage } from './viewport';
import { useAsync } from '../hooks';
import { cx } from '../ui';

interface Props {
  page: PageDescriptor;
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
    case 'form': return s.formMode === 'fill' ? 'none' : 'area';
    case 'text': return 'tap';
    case 'sign': return s.pendingSignature ? 'tap' : 'pan';
    default: return 'none';
  }
}

/** Font stacks close to the PDF standard fonts. Line widths are forced to match the export. */
export const CSS_FONT: Record<FontFamily, string> = {
  Helvetica: '"Redline Sans", Helvetica, Arial, "Redline Devanagari", "Redline Noto", sans-serif',
  TimesRoman: '"Times New Roman", Tinos, "Liberation Serif", Times, "Redline Devanagari", "Redline Noto", serif',
  Courier: '"Courier New", Cousine, "Liberation Mono", Courier, "Redline Devanagari", "Redline Noto", monospace',
  NotoSans: '"Redline Noto", "Redline Devanagari", sans-serif',
};

/** What an item is to the user. */
function kindOf(p: Placed) {
  switch (p.layer) {
    case 'redactions': return 'redact';
    case 'textEdits': return 'text';
    case 'formFields': return 'field';
    case 'signatures': return p.item.kind === 'vector' ? 'signature' : 'image';
    case 'annotations': return p.item.kind;
  }
}

export const PageOverlay = memo(function PageOverlay({ page, index, size, scale }: Props) {
  const content = useDoc((s) => s.content);
  const placed = useMemo(() => (content ? placedItems(content).filter((p) => p.item.pageId === page.id) : []), [content, page.id]);
  const mode = useUi(modeOf);
  const tool = useUi((s) => s.tool);
  const editing = useUi((s) => s.tool === 'text' && s.textMode === 'edit');
  const selectedId = useUi((s) => s.selectedId);
  const svg = useRef<SVGSVGElement>(null);
  const [draft, setDraft] = useState<{ from: Point; points: Point[] } | null>(null);
  useEffect(() => onStrokeCancel(() => setDraft(null)), []);
  const rotation = pageRotation(page);
  const toPdf = useMemo(() => displayToPdf(page.view, rotation), [page.view, rotation]);
  const lines = useAsync<TextLine[]>(() => (editing ? getTextLines(page) : Promise.resolve([])), [editing, page.sourceDocId, page.sourcePageIndex]);
  const covered = placed.flatMap((p) => (p.layer === 'textEdits' && p.item.coverRect ? [p.item.coverRect] : []));

  const local = (e: { clientX: number; clientY: number }): Point => {
    const r = (svg.current as SVGSVGElement).getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * size.w, y: ((e.clientY - r.top) / r.height) * size.h };
  };
  const pdfPoint = (p: Point) => apply(toPdf, p.x, p.y);

  const down = (e: React.PointerEvent) => {
    if (e.button !== 0 || !e.isPrimary) return; // a second finger means pinch, which cancels the draft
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
    if (!draft || !e.isPrimary) return;
    setDraft(null);
    const end = local(e);
    if (mode === 'tap' && Math.hypot(end.x - draft.from.x, end.y - draft.from.y) * scale > 10) return; // that was a scroll
    const area = mapRect(toPdf, rectFromPoints(draft.from, end));
    void attempt(() => finish(draft.points, area, pdfPoint(end)));
  };

  const finish = async (points: Point[], area: PdfRect, at: Point) => {
    const ui = uiStore.get();
    if (uiStore.get().selectedId && mode === 'tap') uiStore.set({ selectedId: null });
    const big = Math.max(area.width, area.height) * scale > 6;
    if (mode === 'pen') {
      const item = makeInk(page, thinPoints(points, 0.8).map(pdfPoint), ui.inkColor, ui.inkWidth, ui.inkOpacity);
      return addItems('Draw', [{ layer: 'annotations', item }]);
    }
    if (tool === 'annotate' && ui.annotateMode === 'highlight') {
      if (!big) return;
      const item = makeHighlight(page, area, await getTextLines(page), ui.highlightColor, ui.highlightOpacity);
      return addItems('Highlight', [{ layer: 'annotations', item }]);
    }
    if (tool === 'annotate') {
      const note = makeNote(page, at, '#FFE066');
      addItems('Add note', [{ layer: 'annotations', item: note }]);
      return uiStore.set({ selectedId: note.id });
    }
    if (tool === 'redact') {
      if (!big) return uiStore.set({ selectedId: null });
      const text = textUnder(await getTextLines(page), await getGlyphs(page), area);
      return addItems('Mark for redaction', [{ layer: 'redactions', item: makeMark(page, area, text, 'Drawn', ui.redactFill) }]);
    }
    if (tool === 'form' && ui.formMode !== 'fill') {
      const field = makeField(page, area.width * scale < 8 && area.height * scale < 8 ? { ...at, width: 0, height: 0 } : area, ui.formMode, content?.formFields ?? []);
      addItems('Add field', [{ layer: 'formFields', item: field }]);
      return uiStore.set({ selectedId: field.id });
    }
    if (tool === 'sign' && ui.pendingSignature) {
      const sig = placeSignature(page, at, ui.pendingSignature);
      addItems('Sign', [{ layer: 'signatures', item: sig }]);
      return uiStore.set({ selectedId: sig.id, pendingSignature: null, toasts: [] });
    }
    if (tool === 'text') {
      const engine = await import('../../core/textEditEngine');
      if (ui.textMode === 'add') {
        const t = await engine.newText(page, at);
        addItems('Add text', [{ layer: 'textEdits', item: t }]);
        return uiStore.set({ selectedId: t.id });
      }
      const line = (await getTextLines(page)).find((l) => contains(l.rect, at, 3) && !covered.some((c) => contains(c, at)));
      if (!line) return;
      const shown = mapRect(pdfToDisplay(page.view, rotation), line.rect);
      const sample = samplePage(page.id, shown, size.w);
      const colors = sample ? engine.sampleColors(sample.img, sample.box) : { bg: '#ffffff', ink: '#111827' };
      const t = await engine.editLine(page, await withFontStyle(page, line), colors);
      addItems('Edit text', [{ layer: 'textEdits', item: t }]);
      uiStore.set({ selectedId: t.id });
    }
  };

  const drawing = mode === 'pen' || mode === 'area';
  const canPick = tool !== 'select' && !(tool === 'annotate' && (mode === 'pen' || mode === 'area'));
  const draftRect = draft && mode === 'area' ? rectFromPoints(draft.from, draft.points[draft.points.length - 1]) : null;
  return (
    <>
      <HighlightLayer page={page} placed={placed} size={size} />
      <svg
        ref={svg}
        data-testid={`overlay-${index}`}
        viewBox={`0 0 ${size.w} ${size.h}`}
        className={cx('no-callout absolute inset-0 size-full overflow-visible', drawing ? 'z-[3] cursor-crosshair' : 'z-[1]', tool === 'select' && 'pointer-events-none', mode === 'tap' && 'z-[3]')}
        style={{ touchAction: drawing ? 'none' : 'pan-x pan-y' }}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={() => setDraft(null)}
      >
        <rect width={size.w} height={size.h} fill="transparent" />
        <StampPreview page={page} index={index} size={size} />
        {editing && lines?.map((l, i) => {
          if (covered.some((c) => contains(c, { x: l.rect.x + l.rect.width / 2, y: l.rect.y + l.rect.height / 2 }))) return null;
          const r = mapRect(pdfToDisplay(page.view, rotation), l.rect);
          return <rect key={i} data-line={i} x={r.x - 1} y={r.y - 1} width={r.width + 2} height={r.height + 2} rx={1.5} className="cursor-text fill-red-line/0 stroke-red-line/35 hover:fill-red-line/10 hover:stroke-red-line" strokeWidth={0.7} />;
        })}
        {placed.map((p) => (
          <ItemView key={p.item.id} placed={p} page={page} scale={scale} toPoint={(e) => pdfPoint(local(e))} selected={p.item.id === selectedId} pickable={canPick} />
        ))}
        {draft && mode === 'pen' && (
          <PenDraft points={draft.points} />
        )}
        {draftRect && (
          <rect {...draftRect}
            className={tool === 'redact' ? 'fill-black/80 stroke-red-line' : tool === 'form' ? 'fill-blue-400/20 stroke-blue-600' : 'fill-yellow-300/40 stroke-yellow-500'}
            strokeWidth={1 / scale} />
        )}
      </svg>
    </>
  );
});

/** Sits outside the overlay's own layer, because multiply only blends with what shares a stacking context. */
function HighlightLayer({ page, placed, size }: { page: PageDescriptor; placed: Placed[]; size: { w: number; h: number } }) {
  const toDisplay = pdfToDisplay(page.view, pageRotation(page));
  return (
    <svg aria-hidden viewBox={`0 0 ${size.w} ${size.h}`} className="pointer-events-none absolute inset-0 size-full" style={{ mixBlendMode: 'multiply' }}>
      {placed.map((p) => p.layer === 'annotations' && p.item.lineRects?.map((r, i) => (
        <rect key={`${p.item.id}-${i}`} {...mapRect(toDisplay, r)} fill={p.item.colorHex} fillOpacity={p.item.opacity} />
      )))}
    </svg>
  );
}

function PenDraft({ points }: { points: Point[] }) {
  const color = useUi((s) => s.inkColor);
  const width = useUi((s) => s.inkWidth);
  const opacity = useUi((s) => s.inkOpacity);
  return <path d={`M${points.map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join('L')}`} fill="none" stroke={color} strokeOpacity={opacity} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" />;
}

function StampPreview({ page, index, size }: { page: PageDescriptor; index: number; size: { w: number; h: number } }) {
  const s = useDoc((d) => d.content?.stamps);
  const count = useDoc((d) => (d.content ? livePages(d.content).length : 0));
  if (!s) return null;
  const label = numberLabel(s, index, count);
  const at = numberAnchor(s.pageNumberPosition ?? 'none', size.w, size.h, s.pageNumberSizePt);
  return (
    <g pointerEvents="none" data-stamps={page.id}>
      {s.watermarkText && watermarkCentres(s, size.w, size.h).map((c, i) => (
        <text key={i} transform={`translate(${c.x} ${c.y}) rotate(${-s.watermarkAngleDeg})`} textAnchor="middle" dy={s.watermarkSizePt * 0.35}
          fontSize={s.watermarkSizePt} fontWeight={700} fill={s.watermarkColorHex} fillOpacity={s.watermarkOpacity} fontFamily={CSS_FONT.Helvetica}>{s.watermarkText}</text>
      ))}
      {label && (
        <text x={at.x} y={at.y} textAnchor={at.align === 1 ? 'end' : 'middle'} fontSize={s.pageNumberSizePt} fill={s.pageNumberColorHex} fontFamily={CSS_FONT.Helvetica}>{label}</text>
      )}
    </g>
  );
}

interface ItemProps {
  placed: Placed;
  page: PageDescriptor;
  scale: number;
  selected: boolean;
  pickable: boolean;
  toPoint(e: { clientX: number; clientY: number }): Point;
}

function resizeOf(p: Placed): 'free' | 'aspect' | 'width' | null {
  switch (p.layer) {
    case 'signatures': return 'aspect';
    case 'textEdits': return p.item.autoExpandHeight ? 'width' : 'free';
    case 'annotations': return null;
    default: return 'free';
  }
}

interface Drag {
  kind: 'move' | 'size';
  from: Point;
  now: Point;
}

function ItemView({ placed, page, scale, selected, pickable, toPoint }: ItemProps) {
  const [drag, setDrag] = useState<Drag | null>(null);
  useEffect(() => onStrokeCancel(() => setDrag(null)), []);
  const shown = drag ? withDrag(placed, drag) : placed;
  const kind = kindOf(placed);
  const resize = resizeOf(placed);
  const { id, rot } = placed.item;
  const rect = placedRect(shown);
  const m = localToDisplay(rect, rot, page.view, pageRotation(page));
  const { w, h } = visualSize(rect, rot);
  const px = 1 / scale;
  // A note is drawn about 12 px small. Where notes are worked on, a finger gets a full touch target around it.
  const noteTool = useUi((s) => s.tool === 'annotate');
  const reach = kind === 'note' && noteTool ? Math.max(w, h, 45 * px) : 0; // a hair over 44: rounding must not take it under

  const begin = (what: Drag['kind']) => (e: React.PointerEvent) => {
    if (!pickable || e.button !== 0 || !e.isPrimary) return;
    e.stopPropagation();
    if (uiStore.get().pendingSignature) uiStore.set({ pendingSignature: null });
    uiStore.set({ selectedId: id });
    if (what === 'move' && kind === 'highlight') return;
    (e.target as Element).setPointerCapture(e.pointerId);
    const p = toPoint(e);
    setDrag({ kind: what, from: p, now: p });
  };
  const move = (e: React.PointerEvent) => drag && e.isPrimary && setDrag({ ...drag, now: toPoint(e) });
  const end = (e: React.PointerEvent) => {
    if (!drag || !e.isPrimary) return;
    setDrag(null);
    if (Math.hypot(drag.now.x - drag.from.x, drag.now.y - drag.from.y) * scale < 4) return;
    const next = withDrag(placed, drag);
    if (next.layer === 'textEdits' && drag.kind === 'size') {
      void attempt(async () => {
        const { relayout } = await import('../../core/textEditEngine');
        updateItems('Resize text', [{ layer: 'textEdits', item: await relayout(next.item, page) }]);
      });
    } else updateItems(drag.kind === 'move' ? 'Move' : 'Resize', [next]);
  };

  return (
    <g
      data-object={kind}
      data-object-id={id}
      transform={`matrix(${m.join(' ')})`}
      className={cx(pickable && 'cursor-move')}
      pointerEvents={pickable ? undefined : 'none'}
      style={{ touchAction: pickable ? 'none' : undefined }}
      onPointerDown={begin('move')}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={() => setDrag(null)}
    >
      {reach > 0 && <rect data-hit="note" x={(w - reach) / 2} y={(h - reach) / 2} width={reach} height={reach} fill="transparent" />}
      <Body p={shown} w={w} h={h} page={page} />
      {selected && pickable && (
        <>
          <rect x={-3 * px} y={-3 * px} width={w + 6 * px} height={h + 6 * px} fill="none" className="stroke-red-line" strokeWidth={1.5 * px} strokeDasharray={`${5 * px} ${3 * px}`} pointerEvents="none" />
          {resize && (
            <g onPointerDown={begin('size')} className="cursor-nwse-resize" data-handle="resize">
              <circle cx={w} cy={resize === 'width' ? h / 2 : h} r={22 * px} fill="transparent" />
              <circle cx={w} cy={resize === 'width' ? h / 2 : h} r={6 * px} className="fill-white stroke-red-line" strokeWidth={2 * px} />
            </g>
          )}
          {/* On a rewritten line the cross takes the rewrite away and the line itself comes back. */}
          <g role="button" aria-label={placed.layer === 'textEdits' && !placed.item.isNewBlock ? 'Discard this edit' : 'Delete'} className="cursor-pointer" transform={`translate(${w} ${-4 * px}) scale(${px})`}
            onPointerDown={(e) => {
              e.stopPropagation();
              uiStore.set({ selectedId: null });
              removeItems('Delete', [id]);
            }}>
            <circle r={22} cy={-10} fill="transparent" />
            <circle r={11} cy={-10} className="fill-red-deep" />
            <path d="M-4 -14L4 -6M4 -14L-4 -6" stroke="#fff" strokeWidth={2} strokeLinecap="round" />
          </g>
        </>
      )}
    </g>
  );
}

function withDrag(p: Placed, d: Drag): Placed {
  const dx = d.now.x - d.from.x;
  const dy = d.now.y - d.from.y;
  if (d.kind === 'move') {
    if (p.layer === 'annotations' && p.item.points) {
      return { ...p, item: { ...p.item, points: p.item.points.map((q) => ({ x: q.x + dx, y: q.y + dy })) } };
    }
    const at = placedRect(p);
    return withRect(p, { ...at, x: at.x + dx, y: at.y + dy });
  }
  // Work in the item's own upright frame, then map back. The top-left corner stays put.
  const { rot } = p.item;
  const old = placedRect(p);
  const [right, down] = rot === 0 ? [dx, -dy] : rot === 90 ? [dy, dx] : rot === 180 ? [-dx, dy] : [-dy, -dx];
  const was = visualSize(old, rot);
  const resize = resizeOf(p);
  let w = Math.max(8, was.w + right);
  let h = Math.max(8, was.h + down);
  if (resize === 'width') h = was.h;
  if (resize === 'aspect') {
    w = Math.max(16, w);
    h = (w * was.h) / was.w;
  }
  const { x, y, width, height } = old;
  return withRect(p,
    rot === 0 ? { x, y: y + height - h, width: w, height: h }
    : rot === 90 ? { x, y, width: h, height: w }
    : rot === 180 ? { x: x + width - w, y, width: w, height: h }
    : { x: x + width - h, y: y + height - w, width: h, height: w });
}

const withRect = (p: Placed, rect: PdfRect) => ({ ...p, item: { ...p.item, rect } }) as Placed;

function Body({ p, w, h, page }: { p: Placed; w: number; h: number; page: PageDescriptor }) {
  const showMarks = useUi((s) => s.tool === 'redact');
  const toDisplay = pdfToDisplay(page.view, pageRotation(page));
  if (p.layer === 'redactions') {
    return (
      <g>
        {/* As large as the area that gets burned. */}
        <rect x={-BLEED_PT} y={-BLEED_PT} width={w + 2 * BLEED_PT} height={h + 2 * BLEED_PT} fill={p.item.fillColor} fillOpacity={showMarks ? 0.75 : 0.6} className="stroke-red-line" strokeWidth={1} />
        <path d={`M0 ${h / 2}H${w}`} className="stroke-red-line" strokeWidth={Math.min(2, h / 6)} />
      </g>
    );
  }
  if (p.layer === 'textEdits') {
    const o = p.item;
    return (
      <g>
        {o.coverRect && (
          <OnPage rect={o.rect} rot={o.rot} page={page}><rect {...mapRect(toDisplay, o.coverRect)} fill={o.sampledBgHex} pointerEvents="none" /></OnPage>
        )}
        <rect width={w} height={h} fill="transparent" />
        {o.lines.map((line, i) => (
          <TextRow key={i} text={line} y={o.fittedSizePt * (o.lineHeightMultiplier * i + BASELINE)} o={o} />
        ))}
      </g>
    );
  }
  if (p.layer === 'signatures') {
    const o = p.item;
    if (o.kind === 'image') return <image href={o.pngDataUrl} width={w} height={h} preserveAspectRatio="none" />;
    const k = w / SIGNATURE_VIEW;
    return (
      <g>
        <rect width={w} height={h} fill="transparent" />
        <path d={o.svgPathData} fill={o.strokeColorHex} stroke={o.strokeWidthPt ? o.strokeColorHex : 'none'} strokeWidth={o.strokeWidthPt / k} transform={`scale(${k})`} />
      </g>
    );
  }
  if (p.layer === 'formFields') {
    const o = p.item;
    const size = Math.min(12, Math.max(5, h * 0.62));
    return (
      <g>
        <rect width={w} height={h} className={cx('fill-blue-100', o.required ? 'stroke-red-line' : 'stroke-blue-600')} strokeWidth={0.8} />
        {o.fieldType === 'checkbox'
          ? o.value && <path d={`M${w * 0.22} ${h * 0.52}L${w * 0.43} ${h * 0.74}L${w * 0.8} ${h * 0.26}`} className="stroke-ink-900" fill="none" strokeWidth={Math.min(w, h) * 0.12} />
          : <text x={4} y={size * 1.05 + (o.multiline ? 2 : (h - Math.min(12, h * 0.62) * 1.3) / 2)} fontSize={size} className={o.value ? 'fill-ink-900' : 'fill-blue-700'}>{o.value || o.name}</text>}
      </g>
    );
  }
  const o = p.item;
  if (o.kind === 'highlight') {
    return (
      <OnPage rect={annotationRect(o)} rot={o.rot} page={page}>
        {o.lineRects?.map((r, i) => <rect key={i} {...mapRect(toDisplay, r)} fill="transparent" />)}
      </OnPage>
    );
  }
  if (o.kind === 'ink') {
    return (
      <g>
        <rect width={w} height={h} fill="transparent" />
        <OnPage rect={annotationRect(o)} rot={o.rot} page={page}>
          <path d={inkPath(o.points ?? [], INK_TENSION, 'svg')} transform={`matrix(${toDisplay.join(' ')})`}
            fill="none" stroke={o.colorHex} strokeOpacity={o.opacity} strokeWidth={o.strokeWidthPt} strokeLinecap="round" strokeLinejoin="round" />
        </OnPage>
      </g>
    );
  }
  return (
    <g>
      <rect x={1} y={1} width={w - 2} height={h - 2} rx={2} fill={o.colorHex} stroke="#333" strokeWidth={0.6} />
      <path d={`M${w * 0.25} ${h * 0.3}H${w * 0.75}M${w * 0.25} ${h * 0.5}H${w * 0.75}M${w * 0.25} ${h * 0.7}H${w * 0.75}`} stroke="#333" strokeWidth={0.6} />
    </g>
  );
}

/** Undoes the item's own transform, for children given in page coordinates. */
function OnPage({ rect, rot, page, children }: { rect: PdfRect; rot: Rotation; page: PageDescriptor; children: React.ReactNode }) {
  const [a, b, c, d, e, f] = localToDisplay(rect, rot, page.view, pageRotation(page));
  const det = a * d - b * c;
  const inverse = [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
  return <g transform={`matrix(${inverse.join(' ')})`}>{children}</g>;
}

/** Forces each line to the width it will have in the PDF, whatever font the device substitutes. */
function TextRow({ text, y, o }: { text: string; y: number; o: InlineTextEdit }) {
  const width = useAsync(async () => {
    const { ensureScreenFonts, screenMeasure } = await import('../../core/fontEngine');
    await ensureScreenFonts(text, o.fontFamily);
    return screenMeasure(o)(text, o.fittedSizePt);
  }, [text, o.fittedSizePt, o.fontFamily, o.bold, o.italic]);
  return (
    <text
      y={y} fontSize={o.fittedSizePt} fill={o.textColorHex} fontFamily={CSS_FONT[o.fontFamily]} fontWeight={o.bold ? 700 : 400}
      fontStyle={o.italic ? 'italic' : 'normal'} textLength={width || undefined} lengthAdjust="spacingAndGlyphs"
    >
      {text}
    </text>
  );
}
