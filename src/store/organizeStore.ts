import { createStore, useStore } from './createStore';

export const organizeStore = createStore<{ selected: Set<string> }>({ selected: new Set() });
export const useOrganize = <R,>(select: (s: { selected: Set<string> }) => R): R => useStore(organizeStore, select);
