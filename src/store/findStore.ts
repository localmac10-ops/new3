import type { PdfRect, TextLine } from '../types/pdf';
import { createStore, useStore } from './createStore';

export interface FindHit {
  pageId: string;
  /**
   * Where the hit is, in the page's PDF space. Worked out from the share of its line that lies before and after it:
   * close enough to scroll there. A page on screen draws the exact letters.
   */
  rect: PdfRect;
  /** The line it was found in, with the place inside it. Hits on one line share it. Absent for text typed with the Edit tool, which is marked as a whole. */
  line?: TextLine;
  start: number;
  end: number;
}

/** Looking for a word. Nothing of this is part of the document: it is not saved, not undone and not exported. */
export interface FindState {
  open: boolean;
  query: string;
  /** In reading order of the document. They arrive page by page while a search runs. */
  hits: FindHit[];
  /** The words `hits` were found for. While the reader types, the hits on show still answer the words before. */
  answers: string;
  /** The hit the reader is at, or -1. */
  current: number;
  searching: boolean;
  /** How far the running search is. */
  pagesDone: number;
  pagesTotal: number;
  /** Pages the search found no text on at all: scans and photos without OCR. */
  pagesWithoutText: number;
  /** Pages whose text could not be read because of an error. */
  pagesFailed: number;
  /** Changes when the field should take the keyboard (again). */
  focus: number;
}

export const NO_RESULTS = { hits: [] as FindHit[], answers: '', current: -1, searching: false, pagesDone: 0, pagesTotal: 0, pagesWithoutText: 0, pagesFailed: 0 };

export const findStore = createStore<FindState>({ open: false, query: '', focus: 0, ...NO_RESULTS });
export const useFind = <R,>(select: (s: FindState) => R): R => useStore(findStore, select);

export function openFind(): void {
  findStore.set({ open: true, focus: findStore.get().focus + 1 });
}

/** The words stay, so opening the bar again continues where the reader left off. */
export function closeFind(): void {
  if (findStore.get().open) findStore.set({ open: false, ...NO_RESULTS });
}

/** A document was closed: nothing of the last search belongs to the next one. */
export function forgetFind(): void {
  findStore.set({ open: false, query: '', ...NO_RESULTS });
}
