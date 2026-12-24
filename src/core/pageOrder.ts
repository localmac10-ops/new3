import type { PageRef, Rotation } from '../types/pdf';
import { normalizeRotation } from './coordinates';
import { newId } from '../store/documentStore';

export function movePages(pages: PageRef[], ids: Set<string>, toIndex: number): PageRef[] {
  const moving = pages.filter((p) => ids.has(p.id));
  const before = pages.slice(0, toIndex).filter((p) => !ids.has(p.id));
  const after = pages.slice(toIndex).filter((p) => !ids.has(p.id));
  return [...before, ...moving, ...after];
}

/** Moves the selection one step, keeping its order. */
export function nudgePages(pages: PageRef[], ids: Set<string>, dir: -1 | 1): PageRef[] {
  const first = pages.findIndex((p) => ids.has(p.id));
  const last = pages.findLastIndex((p) => ids.has(p.id));
  if (first < 0) return pages;
  return movePages(pages, ids, dir < 0 ? Math.max(0, first - 1) : Math.min(pages.length, last + 2));
}

export function rotatePages(pages: PageRef[], ids: Set<string>, by: Rotation): PageRef[] {
  return pages.map((p) => (ids.has(p.id) ? { ...p, rotation: normalizeRotation(p.rotation + by) } : p));
}

export function duplicatePages(pages: PageRef[], ids: Set<string>): PageRef[] {
  return pages.flatMap((p) => (ids.has(p.id) ? [p, { ...p, id: newId() }] : [p]));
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
