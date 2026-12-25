import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dismissToast, MAX_TOASTS, PART_NOT_LOADED_TEXT, toast, uiStore } from '../store/uiStore';

const shown = () => uiStore.get().toasts.map((t) => `${t.tone}: ${t.text}${t.count > 1 ? ` x${t.count}` : ''}`);

describe('notices', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    uiStore.set({ toasts: [] });
  });
  afterEach(() => vi.useRealTimers());

  it('says in plain words that a part of the app did not load, never the browser\'s sentence with a web address', () => {
    const quiet = vi.spyOn(console, 'warn').mockImplementation(() => {});
    toast('Failed to fetch dynamically imported module: http://localhost/assets/pdf-edit-abc.js', 'error');
    expect(uiStore.get().toasts.map((t) => t.text)).toEqual([PART_NOT_LOADED_TEXT]);
    expect(quiet).toHaveBeenCalledOnce();
    quiet.mockRestore();
  });

  it('never shows more than two, and the oldest error makes room', () => {
    expect(MAX_TOASTS).toBe(2);
    toast('first', 'error');
    toast('second', 'error');
    toast('third', 'error');
    expect(shown()).toEqual(['error: second', 'error: third']);
  });

  it('replaces the last plain notice, but keeps an error beside it', () => {
    toast('Undid: highlight');
    toast('Redid: highlight');
    expect(shown()).toEqual(['info: Redid: highlight']);
    toast('broken', 'error');
    toast('Saved', 'success');
    expect(shown()).toEqual(['error: broken', 'success: Saved']);
  });

  it('counts a repeat on the notice that shows, and lets it stay its full time again', () => {
    toast('"a.pdf" is not a valid PDF', 'error');
    vi.advanceTimersByTime(6000);
    toast('"a.pdf" is not a valid PDF', 'error');
    expect(shown()).toEqual(['error: "a.pdf" is not a valid PDF x2']);
    // The first timer would have ended here.
    vi.advanceTimersByTime(2000);
    expect(shown()).toHaveLength(1);
    vi.advanceTimersByTime(5000);
    expect(shown()).toEqual([]);
    // Once gone, the same text is a new notice.
    toast('"a.pdf" is not a valid PDF', 'error');
    expect(shown()).toEqual(['error: "a.pdf" is not a valid PDF']);
  });

  it('goes away by itself, an error later than the rest, or at once when dismissed', () => {
    toast('broken', 'error');
    toast('Saved', 'success');
    vi.advanceTimersByTime(4000);
    expect(shown()).toEqual(['error: broken']);
    vi.advanceTimersByTime(3000);
    expect(shown()).toEqual([]);
    toast('again', 'error');
    dismissToast(uiStore.get().toasts[0].id);
    expect(shown()).toEqual([]);
  });
});
