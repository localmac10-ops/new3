import type { CompressionPreset, DocContent } from '../types/pdf';
import type { CompressionResult } from '../core/compressionEngine';
import { createStore, useStore } from './createStore';
import { docStore } from './documentStore';

/** A smaller copy that Compress made and the user has neither downloaded into the document nor thrown away. */
export interface SmallerCopy {
  result: CompressionResult;
  original: Uint8Array<ArrayBuffer>;
  level: CompressionPreset;
  /** The document as it was when the copy was made. Any edit after that makes the copy stale. */
  madeFrom: DocContent;
}

interface CompressState {
  copy: SmallerCopy | null;
}

/** Lives outside the panel, so the Save dialog knows about a copy that was made and not applied. */
export const compressStore = createStore<CompressState>({ copy: null });
export const useCompress = <R,>(select: (s: CompressState) => R): R => useStore(compressStore, select);

/** The copy, as long as it still matches the open document. */
export const freshCopy = (copy: SmallerCopy | null, content: DocContent | null): SmallerCopy | null =>
  copy && copy.madeFrom === content ? copy : null;

// Two whole files are held here. They go as soon as the document moves on.
docStore.subscribe(() => {
  const { copy } = compressStore.get();
  if (copy && copy.madeFrom !== docStore.get().content) compressStore.set({ copy: null });
});
