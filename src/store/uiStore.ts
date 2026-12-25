import type { ActiveTool, FieldType, PdfRect, RedactionBox, SavedSignature } from '../types/pdf';
import { createStore, useStore } from './createStore';

/** The contract's tools, and four with a panel of their own. */
export type ToolId = ActiveTool | 'annotate' | 'sign' | 'stamp' | 'scan';

export type AnnotateMode = 'highlight' | 'pen' | 'note' | 'select';
export type FormMode = 'fill' | FieldType;

export interface Toast {
  id: number;
  tone: 'info' | 'success' | 'error';
  text: string;
  /** How often the same notice came in while it was showing. */
  count: number;
}

/** Where the phone's tool panel is, in pixels, once it has come to rest. */
export interface SheetPlace {
  /** How much of the page area's lower end it covers. */
  cover: number;
  /** How much of the page area stays free above it. */
  room: number;
  /** Its width when it stands beside the page instead (phone held sideways). */
  beside: number;
}

export interface UiState {
  tool: ToolId;
  modal: 'settings' | 'export' | 'scan' | null;
  /** Object being edited on the page. */
  selectedId: string | null;
  zoom: number;
  currentPage: number;
  /** A place the viewer is asked to bring into view, once. `spot` is a box on that page in display points; without it the page's top. */
  scrollTo: { page: number; at: number; spot?: PdfRect } | null;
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
  /** Set by the phone's tool panel while it is open. */
  sheet: SheetPlace | null;
}

export const uiStore = createStore<UiState>({
  tool: 'select', modal: null, selectedId: null, zoom: 1, currentPage: 0, scrollTo: null,
  annotateMode: 'highlight', highlightColor: '#FFE066', inkColor: '#E5283C', inkWidth: 2, highlightOpacity: 1, inkOpacity: 1,
  redactFill: '#000000', textMode: 'edit',
  formMode: 'fill', pendingSignature: null, password: null, toasts: [], sheet: null,
});
export const useUi = <R,>(select: (s: UiState) => R): R => useStore(uiStore, select);

export function setTool(tool: ToolId): void {
  // Scanning happens in its own window, over whatever is open.
  if (tool === 'scan') uiStore.set({ modal: 'scan' });
  else uiStore.set({ tool, selectedId: null, pendingSignature: null });
}

/** Never more notices at once than this: they lie over the page, and a pile of them buries it. */
export const MAX_TOASTS = 2;
let toastId = 0;
const timers = new Map<number, ReturnType<typeof setTimeout>>();
/** What browsers say when a part of the app that loads on demand did not arrive. It names a web address and helps nobody. */
const PART_NOT_LOADED = /dynamically imported module|Importing a module script failed|Unable to preload CSS/i;
export const PART_NOT_LOADED_TEXT = 'A part of Redline could not be loaded. Close Redline, open it again and repeat the step.';
export function toast(text: string, tone: Toast['tone'] = 'info'): void {
  if (PART_NOT_LOADED.test(text)) {
    console.warn(text);
    text = PART_NOT_LOADED_TEXT;
  }
  const { toasts } = uiStore.get();
  // The same notice again is counted on the one that shows, which then stays its full time once more.
  const same = toasts.find((t) => t.text === text && t.tone === tone);
  const id = same ? same.id : ++toastId;
  uiStore.set({
    toasts: same
      ? toasts.map((t) => (t === same ? { ...t, count: t.count + 1 } : t))
      // A new notice replaces the last one. An error stays until read or timed out, and the oldest makes room.
      : [...toasts.filter((t) => t.tone === 'error'), { id, tone, text, count: 1 }].slice(-MAX_TOASTS),
  });
  clearTimeout(timers.get(id));
  timers.set(id, setTimeout(() => dismissToast(id), tone === 'error' ? 7000 : 4000));
}
export function dismissToast(id: number): void {
  clearTimeout(timers.get(id));
  timers.delete(id);
  const { toasts } = uiStore.get();
  if (toasts.some((t) => t.id === id)) uiStore.set({ toasts: toasts.filter((t) => t.id !== id) });
}
