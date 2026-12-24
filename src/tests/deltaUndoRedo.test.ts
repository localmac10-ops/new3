import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NoteObject } from '../types/pdf';
import {
  addObjects, commit, docStore, openContent, redo, referencedBlobKeys, removeObjects, setFormValue, setPages, setStamps, undo, updateObject,
} from '../store/documentStore';
import { DEFAULT_WATERMARK } from '../core/stampLayout';
import { CanvasPool } from '../core/canvasPool';
import { buildProfile, clampCanvasSize, pickTier, type DeviceSignals } from '../core/deviceTier';
import { contentFor, pageRef } from './helpers';

const note = (id: string, text = id): NoteObject => ({ id, pageId: 'p1', kind: 'note', rect: { x: 0, y: 0, w: 20, h: 20 }, rot: 0, text, color: '#FFE066' });
const now = () => docStore.get();
const ids = () => now().content?.objects.map((o) => o.id);

beforeEach(() => openContent('test', contentFor({ a: 2 }, [pageRef(), pageRef({ id: 'p2', sourceIndex: 1 })])));

describe('undo and redo', () => {
  it('walks back through every kind of edit to the exact start state, then forward again', () => {
    const start = now().content;
    addObjects('Add', [note('n1'), note('n2'), note('n3')]);
    updateObject('Edit', note('n2', 'changed'));
    removeObjects('Delete', ['n1', 'n3']);
    setFormValue('a:Name', 'Asha');
    setStamps('Stamp', { watermark: DEFAULT_WATERMARK });
    setPages('Pages', [...(start?.pages ?? [])].reverse());
    const end = now().content;
    let steps = 0;
    while (undo()) steps++;
    expect(steps).toBe(6);
    expect(now().content).toEqual({ ...start, formValues: {} });
    while (redo());
    expect(now().content).toEqual(end);
  });

  it('puts deleted objects back in their old stacking order', () => {
    addObjects('Add', ['a', 'b', 'c', 'd'].map((i) => note(i)));
    removeObjects('Delete', ['b', 'd']);
    expect(ids()).toEqual(['a', 'c']);
    undo();
    expect(ids()).toEqual(['a', 'b', 'c', 'd']);
  });

  it('merges fast typing into one step but not separate edits', () => {
    vi.useFakeTimers();
    addObjects('Add', [note('n1', '')]);
    for (const t of ['H', 'He', 'Hey']) updateObject('Type', note('n1', t), 'note:n1');
    vi.advanceTimersByTime(5000);
    updateObject('Type', note('n1', 'Hey you'), 'note:n1');
    vi.useRealTimers();
    expect(now().undo).toHaveLength(3);
    undo();
    undo();
    expect(now().content?.objects[0]).toMatchObject({ text: '' });
  });

  it('remembers the last 100 steps and drops older ones', () => {
    for (let i = 0; i < 130; i++) setFormValue(`f${i}`, 'x');
    expect(docStore.get().undo).toHaveLength(100);
    while (undo());
    expect(Object.keys(docStore.get().content!.formValues)).toHaveLength(30);
  });

  it('drops the redo branch after a new edit', () => {
    addObjects('Add', [note('n1')]);
    undo();
    addObjects('Add', [note('n2')]);
    expect(redo()).toBeNull();
    expect(ids()).toEqual(['n2']);
  });

  it('keeps only references to PDF bytes in history', () => {
    const before = now().content as NonNullable<ReturnType<typeof now>['content']>;
    commit('Compress', [{ t: 'base', before, after: contentFor({ b: 2 }, before.pages) }]);
    expect(JSON.stringify(now().undo).length).toBeLessThan(2000);
    expect([...referencedBlobKeys()].sort()).toEqual(['a', 'b']);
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
