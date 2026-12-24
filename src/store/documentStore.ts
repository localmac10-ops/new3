import type { DocContent, PageRef, PdfObject, SourceMeta, Stamps } from '../types/pdf';
import { createStore, useStore } from './createStore';

/** Reversible edits. Undo keeps these deltas, never copies of the PDF. */
export type DocOp =
  | { t: 'add'; obj: PdfObject; index: number }
  | { t: 'remove'; obj: PdfObject; index: number }
  | { t: 'update'; before: PdfObject; after: PdfObject }
  | { t: 'pages'; before: PageRef[]; after: PageRef[] }
  | { t: 'form'; key: string; before: string | undefined; after: string | undefined }
  | { t: 'stamps'; before: Stamps; after: Stamps }
  | { t: 'base'; before: DocContent; after: DocContent };

export interface HistoryEntry {
  label: string;
  ops: DocOp[];
  mergeKey: string | null;
  at: number;
}

export interface DocState {
  /** Names the draft on the device this document is saved to. */
  id: string;
  name: string;
  content: DocContent | null;
  undo: HistoryEntry[];
  redo: HistoryEntry[];
  /** True when there are edits not yet exported. */
  dirty: boolean;
}

export const NO_STAMPS: Stamps = { watermark: null, numbering: null };
const HISTORY_LIMIT = 100;
const MERGE_WINDOW_MS = 1200;

export const docStore = createStore<DocState>({ id: '', name: '', content: null, undo: [], redo: [], dirty: false });
export const useDoc = <R,>(select: (s: DocState) => R): R => useStore(docStore, select);

export function newId(): string {
  // randomUUID needs a secure context; getRandomValues does not.
  return Array.from(crypto.getRandomValues(new Uint8Array(9)), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function applyOp(c: DocContent, op: DocOp): DocContent {
  switch (op.t) {
    case 'add': {
      const objects = [...c.objects];
      objects.splice(op.index, 0, op.obj);
      return { ...c, objects };
    }
    case 'remove':
      return { ...c, objects: c.objects.filter((o) => o.id !== op.obj.id) };
    case 'update':
      return { ...c, objects: c.objects.map((o) => (o.id === op.after.id ? op.after : o)) };
    case 'pages':
      return { ...c, pages: op.after };
    case 'form': {
      const formValues = { ...c.formValues };
      if (op.after === undefined) delete formValues[op.key];
      else formValues[op.key] = op.after;
      return { ...c, formValues };
    }
    case 'stamps':
      return { ...c, stamps: op.after };
    case 'base':
      return op.after;
  }
}

export function invertOp(op: DocOp): DocOp {
  switch (op.t) {
    case 'add': return { ...op, t: 'remove' };
    case 'remove': return { ...op, t: 'add' };
    case 'update': return { ...op, before: op.after, after: op.before };
    case 'pages': return { ...op, before: op.after, after: op.before };
    case 'form': return { ...op, before: op.after, after: op.before };
    case 'stamps': return { ...op, before: op.after, after: op.before };
    case 'base': return { ...op, before: op.after, after: op.before };
  }
}

export function requireContent(): DocContent {
  const c = docStore.get().content;
  if (!c) throw new Error('No document is open.');
  return c;
}

/** Applies edits as one undo step. Steps sharing a mergeKey in quick succession become one. */
export function commit(label: string, ops: DocOp[], mergeKey: string | null = null): void {
  if (ops.length === 0) return;
  const s = docStore.get();
  const content = ops.reduce(applyOp, requireContent());
  const last = s.undo[s.undo.length - 1];
  const now = Date.now();
  let undo: HistoryEntry[];
  if (mergeKey && last?.mergeKey === mergeKey && now - last.at < MERGE_WINDOW_MS) {
    undo = [...s.undo.slice(0, -1), { ...last, ops: mergeOps(last.ops, ops), at: now }];
  } else {
    undo = [...s.undo, { label, ops, mergeKey, at: now }].slice(-HISTORY_LIMIT);
  }
  docStore.set({ content, undo, redo: [], dirty: true });
}

/** Keeps the first `before` and the last `after` when both steps touch the same single target. */
function mergeOps(a: DocOp[], b: DocOp[]): DocOp[] {
  if (a.length === 1 && b.length === 1) {
    const [x, y] = [a[0], b[0]];
    if (x.t === 'update' && y.t === 'update' && x.after.id === y.after.id) return [{ ...x, after: y.after }];
    if (x.t === 'form' && y.t === 'form' && x.key === y.key) return [{ ...x, after: y.after }];
    if (x.t === 'stamps' && y.t === 'stamps') return [{ ...x, after: y.after }];
  }
  return [...a, ...b];
}

export function undo(): string | null {
  const s = docStore.get();
  const entry = s.undo[s.undo.length - 1];
  if (!entry || !s.content) return null;
  const content = [...entry.ops].reverse().map(invertOp).reduce(applyOp, s.content);
  docStore.set({ content, undo: s.undo.slice(0, -1), redo: [...s.redo, entry], dirty: true });
  return entry.label;
}

export function redo(): string | null {
  const s = docStore.get();
  const entry = s.redo[s.redo.length - 1];
  if (!entry || !s.content) return null;
  const content = entry.ops.reduce(applyOp, s.content);
  docStore.set({
    content,
    undo: [...s.undo, { ...entry, mergeKey: null }],
    redo: s.redo.slice(0, -1),
    dirty: true,
  });
  return entry.label;
}

export function addObjects(label: string, objects: PdfObject[]): void {
  const start = requireContent().objects.length;
  commit(label, objects.map((obj, i) => ({ t: 'add' as const, obj, index: start + i })));
}

export function updateObject(label: string, after: PdfObject, mergeKey: string | null = null): void {
  const before = requireContent().objects.find((o) => o.id === after.id);
  if (before) commit(label, [{ t: 'update', before, after }], mergeKey);
}

export function removeObjects(label: string, ids: string[]): void {
  const { objects } = requireContent();
  // Highest index first, so undo (which runs in reverse) puts each one back in place.
  const ops: DocOp[] = [];
  for (let index = objects.length - 1; index >= 0; index--) {
    if (ids.includes(objects[index].id)) ops.push({ t: 'remove', obj: objects[index], index });
  }
  commit(label, ops);
}

export function setPages(label: string, after: PageRef[]): void {
  commit(label, [{ t: 'pages', before: requireContent().pages, after }]);
}

export function setFormValue(key: string, after: string): void {
  commit('Fill field', [{ t: 'form', key, before: requireContent().formValues[key], after }], `form:${key}`);
}

export function setStamps(label: string, patch: Partial<Stamps>): void {
  const before = requireContent().stamps;
  commit(label, [{ t: 'stamps', before, after: { ...before, ...patch } }], 'stamps');
}

/** Registers another PDF without adding its pages yet. Not undoable: unused sources cost nothing. */
export function registerSource(src: SourceMeta): void {
  const c = requireContent();
  docStore.set({ content: { ...c, sources: { ...c.sources, [src.id]: src } } });
}

export function openContent(name: string, content: DocContent, dirty = false, id = newId()): void {
  docStore.set({ id, name, content, undo: [], redo: [], dirty });
}

export function closeDocument(): void {
  docStore.set({ id: '', name: '', content: null, undo: [], redo: [], dirty: false });
}

/** Every blob the current state or its history can still reach. */
export function referencedBlobKeys(): Set<string> {
  const s = docStore.get();
  const keys = new Set<string>();
  const add = (c: DocContent) => Object.values(c.sources).forEach((src) => keys.add(src.blobKey));
  if (s.content) add(s.content);
  for (const e of [...s.undo, ...s.redo]) {
    for (const op of e.ops) {
      if (op.t === 'base') {
        add(op.before);
        add(op.after);
      }
    }
  }
  return keys;
}
