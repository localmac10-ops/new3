import type { ActiveTool, FieldType, RedactionBox, SavedSignature } from '../types/pdf';
import { createStore, useStore } from './createStore';

/** The contract's tools, and four with a panel of their own. */
export type ToolId = ActiveTool | 'annotate' | 'sign' | 'stamp' | 'scan';

export type AnnotateMode = 'highlight' | 'pen' | 'note' | 'select';
export type FormMode = 'fill' | FieldType;

export interface Toast {
  id: number;
  tone: 'info' | 'success' | 'error';
  text: string;
}

export interface UiState {
  tool: ToolId;
  modal: 'settings' | 'export' | 'scan' | null;
  /** Object being edited on the page. */
  selectedId: string | null;
  zoom: number;
  currentPage: number;
  scrollTo: { page: number; at: number } | null;
  annotateMode: AnnotateMode;
  highlightColor: string;
  inkColor: string;
  inkWidth: number;
  highlightOpacity: number;
  inkOpacity: number;
  redactFill: RedactionBox['fillColor'];
  textMode: 'edit' | 'add';
  formMode: FormMode;
  /** Signature waiting to be placed with a tap. */
  pendingSignature: SavedSignature | null;
  password: { retry: boolean; name: string; answer(pw: string | null): void } | null;
  toasts: Toast[];
}

export const uiStore = createStore<UiState>({
  tool: 'select', modal: null, selectedId: null, zoom: 1, currentPage: 0, scrollTo: null,
  annotateMode: 'highlight', highlightColor: '#FFE066', inkColor: '#E5283C', inkWidth: 2, highlightOpacity: 1, inkOpacity: 1,
  redactFill: '#000000', textMode: 'edit',
  formMode: 'fill', pendingSignature: null, password: null, toasts: [],
});
export const useUi = <R,>(select: (s: UiState) => R): R => useStore(uiStore, select);

export function setTool(tool: ToolId): void {
  // Scanning happens in its own window, over whatever is open.
  if (tool === 'scan') uiStore.set({ modal: 'scan' });
  else uiStore.set({ tool, selectedId: null, pendingSignature: null });
}

let toastId = 0;
export function toast(text: string, tone: Toast['tone'] = 'info'): void {
  const id = ++toastId;
  // A new notice replaces the last one. Errors stay until read or timed out.
  uiStore.set({ toasts: [...uiStore.get().toasts.filter((t) => t.tone === 'error').slice(-2), { id, tone, text }] });
  setTimeout(() => dismissToast(id), tone === 'error' ? 9000 : 4000);
}
export function dismissToast(id: number): void {
  uiStore.set({ toasts: uiStore.get().toasts.filter((t) => t.id !== id) });
}
