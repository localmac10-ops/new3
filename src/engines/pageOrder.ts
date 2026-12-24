import type { PageRef, Rotation } from '../types/pdf';
import { normalizeRotation } from '../core/coordinates';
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
