/* When the camera shoots by itself: the sheet it sees has held still for about a second. Plain math on the outlines the page finder gives, so it runs in unit tests. */
import type { Quad } from './docDetect';

/** Between two looks no corner may move further than this share of the picture's longer side. Above the page finder's own jitter, below a hand that is still settling. */
export const STILL = 0.02;
/** And none may drift further than this from where the wait began: a slow slide is not holding still. */
export const DRIFT = 0.03;
/** How long the sheet must hold still, counted from the second look that agrees with the first. */
export const HOLD_MS = 900;
/** A sheet that was shot is not shot again until a corner is this far from where it was, or the outline is gone. */
export const MOVED = 0.08;
/** The outline counts as gone after this many looks in a row without a sheet. */
export const LOST_AFTER = 2;

/**
 * What one look led to. `search`: no sheet in view. `moving`: a sheet, not yet still. `holding`: still since `since`,
 * the shot comes at `since + HOLD_MS`. `shoot`: now. `shot`: this sheet has been taken already.
 */
export type AutoStep = { state: 'search' | 'moving' | 'shoot' | 'shot' } | { state: 'holding'; since: number };

/** The furthest any corner moved from one outline to the other, as a share of the picture's longer side. */
export function quadShift(a: Quad, b: Quad, w: number, h: number): number {
  return Math.max(...a.map((p, i) => Math.hypot((p.x - b[i].x) * w, (p.y - b[i].y) * h))) / Math.max(w, h);
}

/**
 * Follows the outlines look by look. `see` is told each one (null for a look that found no sheet) and answers what
 * to do; `took` is told of every shot, by hand or not, so the sheet in view is not taken twice.
 */
export function autoShot() {
  let last: Quad | null = null;
  let hold: { quad: Quad; since: number } | null = null;
  /** The sheet that was shot. `'next'`: a shot was just taken, and the first outline seen after it shows where that sheet lies. */
  let taken: Quad | 'next' | null = null;
  /** The outline as it was when the shot was taken: where the sheet is taken to lie if no look comes after the shot. */
  let before: Quad | null = null;
  let misses = 0;
  return {
    /** `fresh` is false for an outline that took so long to arrive that the sheet may have moved since: it can keep a wait going, but not end it with a shot. */
    see(quad: Quad | null, w: number, h: number, now: number, fresh = true): AutoStep {
      if (!quad) {
        last = hold = null;
        if (++misses >= LOST_AFTER) taken = null;
        return { state: taken ? 'shot' : 'search' };
      }
      misses = 0;
      const was = last;
      last = quad;
      if (taken) {
        if (taken === 'next') taken = quad;
        if (quadShift(quad, taken, w, h) <= MOVED) return { state: 'shot' };
        // A new sheet, or the same one somewhere else: the wait starts over with this look.
        taken = hold = null;
        return { state: 'moving' };
      }
      if (!was || quadShift(quad, was, w, h) > STILL || (hold && quadShift(quad, hold.quad, w, h) > DRIFT)) {
        hold = null;
        return { state: 'moving' };
      }
      hold ??= { quad, since: now };
      return fresh && now - hold.since >= HOLD_MS ? { state: 'shoot' } : { state: 'holding', since: hold.since };
    },
    /**
     * A shot was taken. Where its sheet lies is read from the next look, not from the last one: a user who lays down
     * a new page and presses the shutter at once is ahead of the outline, which still shows the page before.
     * Only looks that began after the shot may be passed to `see` from here on.
     */
    took(): void {
      taken = 'next';
      before = last;
      misses = 0;
      hold = null;
    },
    /** Nobody looked for a while (a page was viewed), or the switch just went on: the wait for a still sheet starts from nothing. The page that was shot stays known. */
    pause(): void {
      if (taken === 'next') taken = before;
      last = hold = null;
    },
  };
}

export type AutoShot = ReturnType<typeof autoShot>;
