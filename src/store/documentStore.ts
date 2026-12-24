import type { DocContent, DocDelta, FormFieldOverlay, PageDescriptor, Placed, RedactionAuditResult, SourceMeta, StampConfig } from '../types/pdf';
import { livePages, NO_PAGES, untouched } from '../core/docContent';
import { normalizeRotation } from '../core/coordinates';
import { createStore, useStore } from './createStore';

/** One undo step. It holds deltas, never copies of the document or the PDF. */
export interface HistoryEntry {
  label: string;
  deltas: DocDelta[];
  mergeKey: string | null;
  at: number;
}

export interface DocState {
  /** Names the draft on the device this document is saved to. */
  id: string;
  name: string;
  content: DocContent | null;
  /** The document before the oldest undo step. `content` is always this plus every step in `undo`. */
  checkpoint: DocContent | null;
  undo: HistoryEntry[];
  redo: HistoryEntry[];
  /** True when there are edits not yet exported. */
  dirty: boolean;
}

const HISTORY_LIMIT = 100;
const MERGE_WINDOW_MS = 1200;

const CLOSED: DocState = { id: '', name: '', content: null, checkpoint: null, undo: [], redo: [], dirty: false };
export const docStore = createStore<DocState>(CLOSED);
export const useDoc = <R,>(select: (s: DocState) => R): R => useStore(docStore, select);
export const usePages = () => useDoc((s) => (s.content ? livePages(s.content) : NO_PAGES));

export function newId(): string {
  // randomUUID needs a secure context; getRandomValues does not.
  return Array.from(crypto.getRandomValues(new Uint8Array(9)), (b) => b.toString(16).padStart(2, '0')).join('');
}

/* ---------- Deltas ---------- */

const without = <T extends { id: string }>(list: T[], id: string) => list.filter((x) => x.id !== id);
const swap = <T extends { id: string }>(list: T[], next: T) => list.map((x) => (x.id === next.id ? next : x));

export function applyDelta(c: DocContent, d: DocDelta): DocContent {
  switch (d.kind) {
    case 'ADD_REDACTION': return { ...c, redactions: [...c.redactions, d.item] };
    case 'REMOVE_REDACTION': return { ...c, redactions: without(c.redactions, d.id) };
    case 'ADD_TEXT_EDIT': return { ...c, textEdits: [...c.textEdits, d.item] };
    case 'UPDATE_TEXT_EDIT': return { ...c, textEdits: swap(c.textEdits, d.next) };
    case 'REMOVE_TEXT_EDIT': return { ...c, textEdits: without(c.textEdits, d.id) };
    case 'ADD_ANNOTATION': return { ...c, annotations: [...c.annotations, d.item] };
    case 'REMOVE_ANNOTATION': return { ...c, annotations: without(c.annotations, d.id) };
    case 'UPSERT_FORM_FIELD': {
      const known = c.formFields.some((f) => f.id === d.item.id);
      return { ...c, formFields: known ? swap(c.formFields, d.item) : [...c.formFields, d.item] };
    }
    case 'REMOVE_FORM_FIELD': return { ...c, formFields: without(c.formFields, d.id) };
    case 'ADD_SIGNATURE': return { ...c, signatures: [...c.signatures, d.item] };
    case 'UPDATE_SIGNATURE': return { ...c, signatures: swap(c.signatures, d.next) };
    case 'REMOVE_SIGNATURE': return { ...c, signatures: without(c.signatures, d.id) };
    case 'ROTATE_PAGE':
      return { ...c, pages: c.pages.map((p) => (p.id === d.pageId ? { ...p, rotation: normalizeRotation(p.rotation + d.deltaDeg) } : p)) };
    case 'DUPLICATE_PAGE': return { ...c, pages: [...c.pages.slice(0, d.insertAfterIndex + 1), d.newPage, ...c.pages.slice(d.insertAfterIndex + 1)] };
    case 'DELETE_PAGE': return { ...c, pages: c.pages.map((p) => (p.id === d.pageId ? { ...p, deleted: true } : p)) };
    case 'REORDER_PAGES': {
      const byId = new Map(c.pages.map((p) => [p.id, p]));
      return { ...c, pages: d.nextOrder.map((id) => byId.get(id) as PageDescriptor) };
    }
    case 'APPEND_PAGES': return { ...c, pages: [...c.pages, ...d.pages] };
    case 'SET_STAMP_CONFIG': return { ...c, stamps: d.next };
    case 'COMMIT_REDACTIONS':
    case 'REPLACE_SOURCE':
      // Every pending edit is already part of the new file.
      return untouched(c.sources, d.newSourceDocId);
  }
}

const replay = (from: DocContent, steps: HistoryEntry[]) => steps.flatMap((s) => s.deltas).reduce(applyDelta, from);

export function requireContent(): DocContent {
  const c = docStore.get().content;
  if (!c) throw new Error('No document is open.');
  return c;
}

/** Applies edits as one undo step. Steps sharing a mergeKey in quick succession become one. */
export function commit(label: string, deltas: DocDelta[], mergeKey: string | null = null): void {
  if (deltas.length === 0) return;
  const s = docStore.get();
  const content = deltas.reduce(applyDelta, requireContent());
  const last = s.undo[s.undo.length - 1];
  const now = Date.now();
  if (mergeKey && last?.mergeKey === mergeKey && now - last.at < MERGE_WINDOW_MS) {
    // Same target, so the newer step replaces the older one. Only the state before the first one is kept.
    const merged = deltas.map((d, i) => ('prev' in d ? { ...d, prev: (last.deltas[i] as typeof d).prev } as DocDelta : d));
    docStore.set({ content, undo: [...s.undo.slice(0, -1), { ...last, deltas: merged, at: now }], redo: [], dirty: true });
    return;
  }
  const undo = [...s.undo, { label, deltas, mergeKey, at: now }];
  const old = undo.splice(0, Math.max(0, undo.length - HISTORY_LIMIT));
  docStore.set({ content, checkpoint: replay(s.checkpoint as DocContent, old), undo, redo: [], dirty: true });
}

export function undo(): string | null {
  const s = docStore.get();
  const entry = s.undo[s.undo.length - 1];
  if (!entry || !s.checkpoint) return null;
  const kept = s.undo.slice(0, -1);
  docStore.set({ content: replay(s.checkpoint, kept), undo: kept, redo: [...s.redo, entry], dirty: true });
  return entry.label;
}

export function redo(): string | null {
  const s = docStore.get();
  const entry = s.redo[s.redo.length - 1];
  if (!entry || !s.content) return null;
  docStore.set({
    content: replay(s.content, [entry]),
    undo: [...s.undo, { ...entry, mergeKey: null }],
    redo: s.redo.slice(0, -1),
    dirty: true,
  });
  return entry.label;
}

export function forgetHistory(): void {
  docStore.set({ checkpoint: docStore.get().content, undo: [], redo: [] });
}

/* ---------- Edits ---------- */

function added(p: Placed): DocDelta {
  switch (p.layer) {
    case 'redactions': return { kind: 'ADD_REDACTION', item: p.item };
    case 'textEdits': return { kind: 'ADD_TEXT_EDIT', item: p.item };
    case 'annotations': return { kind: 'ADD_ANNOTATION', item: p.item };
    case 'formFields': return { kind: 'UPSERT_FORM_FIELD', item: p.item };
    case 'signatures': return { kind: 'ADD_SIGNATURE', item: p.item };
  }
}

function removed(layer: Placed['layer'], id: string): DocDelta {
  switch (layer) {
    case 'redactions': return { kind: 'REMOVE_REDACTION', id };
    case 'textEdits': return { kind: 'REMOVE_TEXT_EDIT', id };
    case 'annotations': return { kind: 'REMOVE_ANNOTATION', id };
    case 'formFields': return { kind: 'REMOVE_FORM_FIELD', id };
    case 'signatures': return { kind: 'REMOVE_SIGNATURE', id };
  }
}

function updated(c: DocContent, p: Placed): DocDelta[] {
  const { id } = p.item;
  const prev = c[p.layer].find((x) => x.id === id);
  if (!prev) return [];
  switch (p.layer) {
    case 'textEdits': return [{ kind: 'UPDATE_TEXT_EDIT', id, prev: prev as typeof p.item, next: p.item }];
    case 'signatures': return [{ kind: 'UPDATE_SIGNATURE', id, prev: prev as typeof p.item, next: p.item }];
    case 'formFields': return [{ kind: 'UPSERT_FORM_FIELD', item: p.item, prev: prev as typeof p.item }];
    default: return [removed(p.layer, id), added(p)];
  }
}

export const addItems = (label: string, items: Placed[]) => commit(label, items.map(added));

export function updateItems(label: string, items: Placed[], mergeKey: string | null = null): void {
  const c = requireContent();
  commit(label, items.flatMap((p) => updated(c, p)), mergeKey);
}

const LAYERS: Placed['layer'][] = ['textEdits', 'signatures', 'annotations', 'formFields', 'redactions'];

export function removeItems(label: string, ids: string[]): void {
  const c = requireContent();
  commit(label, ids.flatMap((id) => LAYERS.filter((l) => c[l].some((x) => x.id === id)).map((l) => removed(l, id))));
}

/** Stores an answer typed into one of the PDF's own fields. */
export function fillField(item: FormFieldOverlay): void {
  const prev = requireContent().formFields.find((f) => f.id === item.id);
  commit('Fill field', [{ kind: 'UPSERT_FORM_FIELD', item, prev }], `form:${item.id}`);
}

export function setStamps(label: string, patch: Partial<StampConfig>): void {
  const prev = requireContent().stamps;
  commit(label, [{ kind: 'SET_STAMP_CONFIG', prev, next: { ...prev, ...patch } }], `stamps:${label}`);
}

/** Puts the live pages in a new order. Deleted ones wait at the end. */
export function reorderPages(label: string, next: PageDescriptor[]): void {
  const prevOrder = requireContent().pages.map((p) => p.id);
  const shown = new Set(next.map((p) => p.id));
  commit(label, [{ kind: 'REORDER_PAGES', prevOrder, nextOrder: [...shown, ...prevOrder.filter((id) => !shown.has(id))] }]);
}

/* ---------- Files ---------- */

/** Makes another PDF known without showing its pages yet. Not a step of its own: the delta that uses it is. */
export function registerSource(src: SourceMeta): void {
  const s = docStore.get();
  const know = (c: DocContent | null) => c && { ...c, sources: { ...c.sources, [src.id]: src } };
  docStore.set({ content: know(s.content), checkpoint: know(s.checkpoint) });
}

export function openContent(name: string, content: DocContent, dirty = false, id = newId()): void {
  docStore.set({ id, name, content, checkpoint: content, undo: [], redo: [], dirty });
}

/** Switches to the redacted file. No step of the old one survives: undo must never bring redacted text back. */
export function commitRedactions(source: SourceMeta, committedIds: string[], audit: RedactionAuditResult): void {
  const { id, name } = docStore.get();
  const before = { ...requireContent(), sources: { [source.id]: source } };
  openContent(name, applyDelta(before, { kind: 'COMMIT_REDACTIONS', committedIds, newSourceDocId: source.id, audit }), true, id);
}

export function closeDocument(): void {
  docStore.set(CLOSED);
}

/** Drops files that no page comes from any more. */
export function withUsedSources(c: DocContent): DocContent {
  const used = new Set(c.pages.map((p) => p.sourceDocId));
  return { ...c, sources: Object.fromEntries(Object.entries(c.sources).filter(([id]) => used.has(id))) };
}

/** Every blob the current state or its history can still reach. */
export function referencedBlobKeys(): Set<string> {
  const s = docStore.get();
  const ids = new Set<string>();
  for (const c of [s.content, s.checkpoint]) c?.pages.forEach((p) => ids.add(p.sourceDocId));
  for (const d of [...s.undo, ...s.redo].flatMap((e) => e.deltas)) {
    if (d.kind === 'APPEND_PAGES') d.pages.forEach((p) => ids.add(p.sourceDocId));
    if (d.kind === 'REPLACE_SOURCE') ids.add(d.newSourceDocId);
  }
  return new Set([...ids].map((id) => s.content?.sources[id]?.blobKey).filter((k) => k !== undefined));
}
