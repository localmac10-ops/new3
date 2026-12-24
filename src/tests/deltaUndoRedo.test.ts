import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnnotationOverlay, DocContent, FormFieldOverlay, InlineTextEdit, OperationDelta, Placed, SignaturePlacement } from '../types/pdf';
import {
  addItems, applyDelta, commit, commitRedactions, docStore, fillField, openContent, redo, referencedBlobKeys, registerSource, removeItems, reorderPages,
  setStamps, undo, updateItems, withUsedSources,
} from '../store/documentStore';
import { livePages, NO_STAMPS, placedItems } from '../core/docContent';
import { deleteDeltas, duplicateDeltas, rotateDeltas } from '../core/pageOrder';
import { CanvasPool } from '../core/canvasPool';
import { buildProfile, clampCanvasSize, pickTier, type DeviceSignals } from '../core/deviceTier';
import { contentFor, pageRef, sourceFor } from './helpers';

const base = { pageId: 'p1', rot: 0 as const, rect: { x: 0, y: 0, width: 20, height: 20 } };
const noteItem = (id: string, noteText = id): AnnotationOverlay => ({ ...base, id, kind: 'note', noteText, colorHex: '#FFE066', opacity: 1 });
const note = (id: string, text?: string): Placed => ({ layer: 'annotations', item: noteItem(id, text) });
const text = (newText: string): InlineTextEdit => ({
  ...base, id: 't1', originalText: 'Old', newText, isNewBlock: false, fontFamily: 'Helvetica', bold: false, italic: false, fontSizePt: 12, fittedSizePt: 12,
  lines: [newText], lineHeightMultiplier: 1.2, autoExpandHeight: true, textColorHex: '#111827', sampledBgHex: '#FFFFFF',
});
const sign = (strokeColorHex: string): SignaturePlacement => ({ ...base, id: 's1', signatureId: 'x', kind: 'vector', svgPathData: 'M0 0Z', strokeColorHex, strokeWidthPt: 0 });
const field = (id: string, value: string | boolean): FormFieldOverlay => ({ ...base, id, name: id, fieldType: 'text', value, fromExistingPdf: true });
const now = () => docStore.get();
const content = () => now().content as DocContent;
const ids = () => content().annotations.map((o) => o.id);

beforeEach(() => openContent('test', contentFor({ a: 2 }, [pageRef(), pageRef({ id: 'p2', sourcePageIndex: 1 })])));

describe('undo and redo', () => {
  it('walks back through every kind of edit to the exact start state, then forward again', () => {
    const start = content();
    registerSource(sourceFor('b', 1));
    const edits: (() => void)[] = [
      () => addItems('Add', [note('n1'), note('n2'), note('n3')]),
      () => updateItems('Edit', [note('n2', 'changed')]),
      () => removeItems('Delete', ['n1', 'n3']),
      () => addItems('Text', [{ layer: 'textEdits', item: text('New') }]),
      () => updateItems('Text', [{ layer: 'textEdits', item: text('Newer') }]),
      () => addItems('Sign', [{ layer: 'signatures', item: sign('#111827') }]),
      () => updateItems('Sign', [{ layer: 'signatures', item: sign('#E5283C') }]),
      () => addItems('Mark', [{ layer: 'redactions', item: { ...base, id: 'r1', fillColor: '#FFFFFF' } }]),
      () => fillField(field('a:Name', 'Asha')),
      () => removeItems('Delete', ['a:Name', 't1']),
      () => setStamps('Stamp', { watermarkText: 'DRAFT' }),
      () => commit('Rotate', rotateDeltas(new Set(['p1']), -90)),
      () => commit('Duplicate', duplicateDeltas(content().pages, new Set(['p1', 'p2']))),
      () => reorderPages('Move', [...livePages(content())].reverse()),
      () => commit('Delete', deleteDeltas(new Set(['p2']))),
      () => commit('Add pages', [{ kind: 'APPEND_PAGES', pages: content().sources.b.pages }]),
      () => commit('Compress', [{ kind: 'REPLACE_SOURCE', newSourceDocId: 'b' }]),
    ];
    const states = [content()];
    for (const edit of edits) {
      edit();
      states.push(content());
    }
    for (let i = edits.length - 1; i >= 0; i--) {
      expect(undo()).not.toBeNull();
      expect(now().content).toEqual(states[i]);
    }
    expect(undo()).toBeNull();
    expect({ ...content(), sources: start.sources }).toEqual(start);
    while (redo());
    expect(now().content).toEqual(states[edits.length]);
  });

  it('puts deleted items back in their old stacking order', () => {
    addItems('Add', ['a', 'b', 'c', 'd'].map((i) => note(i)));
    removeItems('Delete', ['b', 'd']);
    expect(ids()).toEqual(['a', 'c']);
    undo();
    expect(ids()).toEqual(['a', 'b', 'c', 'd']);
  });

  it('merges fast typing into one step but not separate edits', () => {
    vi.useFakeTimers();
    addItems('Add', [{ layer: 'textEdits', item: text('') }]);
    const type = (t: string) => updateItems('Type', [{ layer: 'textEdits', item: text(t) }], 'text:t1');
    for (const t of ['H', 'He', 'Hey']) type(t);
    // The merged step still says what was there before the first letter.
    expect(now().undo[1].deltas).toMatchObject([{ kind: 'UPDATE_TEXT_EDIT', prev: { newText: '' }, next: { newText: 'Hey' } }]);
    vi.advanceTimersByTime(5000);
    type('Hey you');
    vi.useRealTimers();
    expect(now().undo).toHaveLength(3);
    undo();
    undo();
    expect(content().textEdits[0].newText).toBe('');
  });

  it('remembers the last 100 steps and drops older ones', () => {
    for (let i = 0; i < 130; i++) fillField(field(`a:f${i}`, 'x'));
    expect(now().undo).toHaveLength(100);
    while (undo());
    expect(content().formFields).toHaveLength(30);
  });

  it('drops the redo branch after a new edit', () => {
    addItems('Add', [note('n1')]);
    undo();
    addItems('Add', [note('n2')]);
    expect(redo()).toBeNull();
    expect(ids()).toEqual(['n2']);
  });

  it('stores one small delta per step, never the document or PDF bytes', () => {
    registerSource(sourceFor('b', 400));
    commit('Compress', [{ kind: 'REPLACE_SOURCE', newSourceDocId: 'b' }]);
    fillField(field('b:Name', 'Asha'));
    expect(JSON.stringify(now().undo).length).toBeLessThan(600);
    expect([...referencedBlobKeys()].sort()).toEqual(['a', 'b']);
  });

  it('keeps only files that are still in use when saving a draft', () => {
    registerSource(sourceFor('b', 1));
    registerSource(sourceFor('c', 1));
    commit('Add pages', [{ kind: 'APPEND_PAGES', pages: content().sources.b.pages }]);
    expect(Object.keys(withUsedSources(content()).sources)).toEqual(['a', 'b']);
  });

  it('leaves no way back after a redaction', () => {
    addItems('Mark', [{ layer: 'redactions', item: { ...base, id: 'r1', fillColor: '#000000', matchedText: 'Secret' } }]);
    commitRedactions(sourceFor('clean', 2), ['r1'], {
      passed: true, auditedAt: 1, pagesAudited: 2, leakedSnippets: [], rasterDpiUsed: 200, metadataStripped: true, checks: [], elsewhere: [],
    });
    expect([undo(), redo()]).toEqual([null, null]);
    expect(JSON.stringify(now())).not.toContain('Secret');
    expect([...referencedBlobKeys()]).toEqual(['clean']);
  });
});

describe('document content', () => {
  it('hides deleted pages but keeps them for undo', () => {
    commit('Delete', deleteDeltas(new Set(['p1'])));
    expect(content().pages).toHaveLength(2);
    expect(livePages(content()).map((p) => p.id)).toEqual(['p2']);
    expect(livePages(content())).toBe(livePages(content()));
    // Moving the rest never brings a deleted page back.
    reorderPages('Move', livePages(content()));
    expect(content().pages.map((p) => [p.id, p.deleted])).toEqual([['p2', false], ['p1', true]]);
  });

  it('paints redactions last and leaves answers to the form itself', () => {
    addItems('Mark', [{ layer: 'redactions', item: { ...base, id: 'r1', fillColor: '#000000' } }]);
    addItems('Text', [{ layer: 'textEdits', item: text('x') }, note('n1')]);
    fillField(field('a:Name', 'Asha'));
    expect(placedItems(content()).map((p) => p.item.id)).toEqual(['t1', 'n1', 'r1']);
  });

  it('updates a field in place instead of adding it twice', () => {
    const put = (value: string): OperationDelta => ({ kind: 'UPSERT_FORM_FIELD', item: field('f', value) });
    const c = [put('1'), put('2')].reduce(applyDelta, contentFor({ a: 1 }, [pageRef()]));
    expect(c.formFields).toMatchObject([{ value: '2' }]);
    expect(c.stamps).toBe(NO_STAMPS);
  });
});

function fakeCanvas(w: number, h: number) {
  return { width: w, height: h, remove: vi.fn(), getContext: () => ({ setTransform: vi.fn(), clearRect: vi.fn() }) } as unknown as HTMLCanvasElement;
}

describe('canvas pool', () => {
  it('never holds more off-screen pages than allowed and frees what it evicts', () => {
    const pool = new CanvasPool(() => 2);
    const first = fakeCanvas(100, 100);
    const evicted: string[] = [];
    for (const k of ['1', '2', '3']) {
      pool.enter(k, () => false, () => evicted.push(k));
      pool.commit(k, k === '1' ? first : fakeCanvas(50, 50));
    }
    expect(pool.size).toBe(2);
    expect(evicted).toEqual(['1']);
    expect([first.width, first.height]).toEqual([0, 0]);
    expect(pool.pixels).toBe(5000);
  });

  it('keeps pages that are on screen and cancels work of evicted ones', () => {
    const pool = new CanvasPool(() => 1);
    const cancel = vi.fn();
    pool.enter('seen', () => true, () => undefined);
    pool.enter('margin', () => false, () => undefined).renderTask = { cancel };
    pool.enter('new', () => true, () => undefined);
    expect(cancel).toHaveBeenCalledOnce();
    expect(pool.get('seen')).toBeDefined();
    expect(pool.commit('margin', fakeCanvas(1, 1))).toBe(false);
  });
});

describe('device tier', () => {
  const strong: DeviceSignals = { deviceMemoryGb: 8, cpuCores: 8, saveData: false, isIOSSafari: false, supportsOffscreenCanvas: true, prefersReducedMotion: false };
  it('puts weak, saving or iOS devices in eco', () => {
    expect(pickTier(strong)).toBe('standard');
    for (const weak of [{ deviceMemoryGb: 2 }, { cpuCores: 4 }, { saveData: true }, { isIOSSafari: true }]) expect(pickTier({ ...strong, ...weak })).toBe('eco');
  });
  it('applies the ceilings and lets the user override them', () => {
    expect(buildProfile(strong, 'eco', 3)).toMatchObject({ tier: 'eco', maxLiveCanvases: 2, maxViewportDpr: 1.5, maxCanvasPixels: 4_200_000, defaultOcrDpi: 190 });
    expect(buildProfile(strong, 'auto', 3)).toMatchObject({ tier: 'standard', maxLiveCanvases: 5, maxViewportDpr: 2.5, defaultRedactionDpi: 300 });
  });
  it('never exceeds the pixel budget and keeps the shape', () => {
    const c = clampCanvasSize(5000, 7000, 4_200_000);
    expect(c.w * c.h).toBeLessThanOrEqual(4_200_000);
    expect(c.w / c.h).toBeCloseTo(5 / 7, 2);
  });
});
