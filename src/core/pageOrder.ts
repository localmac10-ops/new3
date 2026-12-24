import type { DocDelta, PageDescriptor } from '../types/pdf';
import { newId } from '../store/documentStore';

export function movePages(pages: PageDescriptor[], ids: Set<string>, toIndex: number): PageDescriptor[] {
  const moving = pages.filter((p) => ids.has(p.id));
  const before = pages.slice(0, toIndex).filter((p) => !ids.has(p.id));
  const after = pages.slice(toIndex).filter((p) => !ids.has(p.id));
  return [...before, ...moving, ...after];
}

/** Moves the selection one step, keeping its order. */
export function nudgePages(pages: PageDescriptor[], ids: Set<string>, dir: -1 | 1): PageDescriptor[] {
  const first = pages.findIndex((p) => ids.has(p.id));
  const last = pages.findLastIndex((p) => ids.has(p.id));
  if (first < 0) return pages;
  return movePages(pages, ids, dir < 0 ? Math.max(0, first - 1) : Math.min(pages.length, last + 2));
}

export const rotateDeltas = (ids: Set<string>, deltaDeg: 90 | -90): DocDelta[] => [...ids].map((pageId) => ({ kind: 'ROTATE_PAGE', pageId, deltaDeg }));
export const deleteDeltas = (ids: Set<string>): DocDelta[] => [...ids].map((pageId) => ({ kind: 'DELETE_PAGE', pageId }));

/** Every copy goes right after its page. `all` is the document's full list, deleted pages included. */
export function duplicateDeltas(all: PageDescriptor[], ids: Set<string>): DocDelta[] {
  // Last page first: a copy must not shift the pages still to be copied.
  return all.flatMap((p, insertAfterIndex): DocDelta[] =>
    ids.has(p.id) ? [{ kind: 'DUPLICATE_PAGE', sourcePageId: p.id, newPage: { ...p, id: newId() }, insertAfterIndex }] : [],
  ).reverse();
}

/** Parses "1-3, 5, 8-" into zero-based page lists, one per comma-separated part. */
export function parseRanges(input: string, count: number): number[][] {
  const parts = input.split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0) throw new Error('Enter page ranges, for example 1-3, 5, 8-10.');
  return parts.map((part) => {
    const m = /^(\d+)?\s*(-)?\s*(\d+)?$/.exec(part);
    if (!m || (!m[1] && !m[3])) throw new Error(`"${part}" is not a page range.`);
    const from = m[1] ? Number(m[1]) : 1;
    const to = m[2] ? (m[3] ? Number(m[3]) : count) : from;
    if (from < 1 || to > count || from > to) throw new Error(`"${part}" is outside pages 1-${count}.`);
    return Array.from({ length: to - from + 1 }, (_, i) => from - 1 + i);
  });
}
