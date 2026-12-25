import { createStore, useStore } from './createStore';

interface OrganizeState {
  selected: Set<string>;
  /** Pages that just changed place. The grid scrolls to them and marks them for a moment. */
  moved: { ids: Set<string>; tick: number } | null;
}

export const organizeStore = createStore<OrganizeState>({ selected: new Set(), moved: null });
export const useOrganize = <R,>(select: (s: OrganizeState) => R): R => useStore(organizeStore, select);

let ticks = 0;
/** Call right after reordering, however it was done: by dragging, by the buttons or by the keyboard. */
export function markMoved(ids: Iterable<string>): void {
  organizeStore.set({ moved: { ids: new Set(ids), tick: ++ticks } });
}
