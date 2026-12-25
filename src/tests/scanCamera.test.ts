import { afterEach, describe, expect, it, vi } from 'vitest';
import { autoShot, DRIFT, HOLD_MS, LOST_AFTER, MOVED, quadShift, STILL } from '../core/autoShot';
import { autoShotWanted, closeCamera, hasTorch, placeOnPaper, rememberAutoShot, setTorch } from '../core/cameraScanEngine';
import type { Quad } from '../core/docDetect';

afterEach(() => vi.unstubAllGlobals());

describe('a scan on the paper of the PDF', () => {
  it('fills the paper with a page that was cut to its sheet', () => {
    // A sheet of A4 photographed and cut out: same shape as the paper, so nothing is left white.
    const a4 = placeOnPaper(2100, 2970, 'a4', true);
    expect(a4.page).toEqual([595.28, 841.89]);
    expect(a4.x).toBeCloseTo(0, 1);
    expect(a4.y).toBeCloseTo(0, 1);
    expect(a4.w).toBeCloseTo(595.28, 1);
    expect(a4.h).toBeCloseTo(841.89, 1);
  });

  it('keeps the shape of a sheet that is not the shape of the paper, centred, touching two edges', () => {
    // A square sheet on A4: as wide as the paper, the same white above as below.
    const square = placeOnPaper(1000, 1000, 'a4', true);
    expect(square.w).toBeCloseTo(595.28, 2);
    expect(square.h).toBeCloseTo(595.28, 2);
    expect(square.x).toBeCloseTo(0, 5);
    expect(square.y).toBeCloseTo((841.89 - 595.28) / 2, 2);
    // A long receipt on Letter: as tall as the paper.
    const slip = placeOnPaper(400, 1600, 'letter', true);
    expect(slip.h).toBeCloseTo(792, 5);
    expect(slip.w / slip.h).toBeCloseTo(0.25, 5);
    expect(slip.x).toBeCloseTo((612 - slip.w) / 2, 5);
  });

  it('leaves a margin round a photo that was not cut', () => {
    const photo = placeOnPaper(2100, 2970, 'a4', false);
    expect(Math.min(photo.x, photo.y)).toBeCloseTo(18, 1);
    expect(photo.x + photo.w).toBeLessThanOrEqual(595.28 - 18 + 0.01);
    expect(photo.y + photo.h).toBeLessThanOrEqual(841.89 - 18 + 0.01);
    expect(photo.w / photo.h).toBeCloseTo(2100 / 2970, 5);
  });

  it('turns the paper sideways for a wide picture', () => {
    const wide = placeOnPaper(2970, 2100, 'a4', true);
    expect(wide.page).toEqual([841.89, 595.28]);
    expect(wide.w).toBeCloseTo(841.89, 1);
  });
});

describe('the torch of the camera', () => {
  // A camera track as a phone gives it: it says whether it has a light, and takes the order to switch it.
  const camera = (torch: boolean | undefined, refuse = false) => {
    const asked: unknown[] = [];
    const track = {
      stopped: false,
      getCapabilities: () => (torch === undefined ? {} : { torch }),
      applyConstraints: (c: unknown) => {
        asked.push(c);
        return refuse ? Promise.reject(new Error('NotSupportedError')) : Promise.resolve();
      },
      stop() {
        this.stopped = true;
      },
    };
    const stream = { getVideoTracks: () => [track], getTracks: () => [track] } as unknown as MediaStream;
    return { stream, track, asked };
  };

  it('is offered only by a camera that says it has one', () => {
    expect(hasTorch(camera(true).stream)).toBe(true);
    expect(hasTorch(camera(false).stream)).toBe(false);
    expect(hasTorch(camera(undefined).stream)).toBe(false);
    // An old browser without the question, and a camera that throws at it.
    expect(hasTorch({ getVideoTracks: () => [{}] } as unknown as MediaStream)).toBe(false);
    expect(hasTorch({ getVideoTracks: () => [{ getCapabilities: () => { throw new Error('gone'); } }] } as unknown as MediaStream)).toBe(false);
    expect(hasTorch({ getVideoTracks: () => [] } as unknown as MediaStream)).toBe(false);
  });

  it('is switched on and off on the track', async () => {
    const { stream, asked } = camera(true);
    await setTorch(stream, true);
    await setTorch(stream, false);
    expect(asked).toEqual([{ advanced: [{ torch: true }] }, { advanced: [{ torch: false }] }]);
  });

  it('goes out when the camera is closed with it on', async () => {
    const { stream, track, asked } = camera(true);
    await setTorch(stream, true);
    closeCamera(stream);
    expect(asked).toEqual([{ advanced: [{ torch: true }] }, { advanced: [{ torch: false }] }]);
    expect(track.stopped).toBe(true);
  });

  it('is left alone at closing when it was never on, or was switched off again', async () => {
    const never = camera(true);
    closeCamera(never.stream);
    expect(never.asked).toEqual([]);
    expect(never.track.stopped).toBe(true);
    const off = camera(true);
    await setTorch(off.stream, true);
    await setTorch(off.stream, false);
    closeCamera(off.stream);
    expect(off.asked).toHaveLength(2);
  });

  it('tells the caller when the camera refuses, and does not count the light as on', async () => {
    const { stream, track, asked } = camera(true, true);
    await expect(setTorch(stream, true)).rejects.toThrow();
    closeCamera(stream);
    expect(asked).toHaveLength(1); // nothing to put out
    expect(track.stopped).toBe(true);
  });
});

describe('the choice to shoot automatically', () => {
  const storage = () => {
    const kept = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
    return kept;
  };

  it('is on until it is switched off, and is remembered', () => {
    const kept = storage();
    expect(autoShotWanted()).toBe(true);
    rememberAutoShot(false);
    expect(autoShotWanted()).toBe(false);
    rememberAutoShot(true);
    expect(autoShotWanted()).toBe(true);
    kept.set('redline_scan_auto', 'nonsense');
    expect(autoShotWanted()).toBe(true);
  });

  it('falls back to on where nothing can be stored', () => {
    const blocked = () => {
      throw new Error('SecurityError');
    };
    vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked });
    expect(autoShotWanted()).toBe(true);
    expect(() => rememberAutoShot(false)).not.toThrow();
    vi.unstubAllGlobals(); // no storage at all
    expect(autoShotWanted()).toBe(true);
    expect(() => rememberAutoShot(false)).not.toThrow();
  });
});

describe('when the camera shoots by itself', () => {
  const [W, H] = [1920, 2560];
  const sheet = (dx = 0, dy = 0): Quad => [{ x: 0.2 + dx, y: 0.15 + dy }, { x: 0.8 + dx, y: 0.16 + dy }, { x: 0.82 + dx, y: 0.85 + dy }, { x: 0.18 + dx, y: 0.84 + dy }];
  // One look every 250 ms, as the camera does. Each entry is what that look saw.
  const watch = (looks: (Quad | null)[], auto = autoShot(), from = 0) => looks.map((q, i) => auto.see(q, W, H, from + i * 250).state);
  const still = (n: number, q = sheet()) => Array.from({ length: n }, () => q);

  it('measures how far the corners moved against the longer side of the picture', () => {
    expect(quadShift(sheet(), sheet(), W, H)).toBe(0);
    expect(quadShift(sheet(), sheet(0, 0.01), W, H)).toBeCloseTo(0.01, 5);
    expect(quadShift(sheet(), sheet(0.04, 0), W, H)).toBeCloseTo((0.04 * W) / H, 5);
  });

  it('shoots a sheet that holds still for the waiting time, once', () => {
    const auto = autoShot();
    const steps = watch(still(6), auto);
    // The first look only sees the sheet, the second finds it still, and the wait runs from there.
    expect(steps).toEqual(['moving', 'holding', 'holding', 'holding', 'holding', 'shoot']);
    expect((steps.length - 2) * 250).toBeGreaterThanOrEqual(HOLD_MS);
    auto.took();
    expect(watch(still(20), auto, 2000)).toEqual(Array(20).fill('shot'));
  });

  it('lets the page finder tremble a little without starting over', () => {
    const tremble = [0, 0.004, -0.003, 0.005, 0, 0.004, -0.004].map((d) => sheet(d, -d));
    expect(watch(tremble).at(-1)).toBe('shoot');
    expect(0.005 * 2).toBeLessThan(STILL);
  });

  it('does not shoot a sheet that keeps moving', () => {
    // Carried across the picture: every look finds it somewhere else.
    expect(watch(Array.from({ length: 40 }, (_, i) => sheet(i * 0.03 - 0.1, 0)))).toEqual(Array(40).fill('moving'));
    // Sliding slowly: no look is far from the one before, but the sheet leaves the place where the wait began.
    const slide = watch(Array.from({ length: 40 }, (_, i) => sheet(i * 0.012, 0)));
    expect(slide).not.toContain('shoot');
    expect(0.012 * (W / H)).toBeLessThan(STILL);
    expect(DRIFT).toBeGreaterThan(STILL);
  });

  it('starts the wait over the moment the sheet moves or the outline is lost', () => {
    const auto = autoShot();
    expect(watch([...still(4), sheet(0.1, 0)], auto)).toEqual(['moving', 'holding', 'holding', 'holding', 'moving']);
    expect(watch([...still(3, sheet(0.1, 0)), null], auto, 1250)).toEqual(['holding', 'holding', 'holding', 'search']);
    // After a look without a sheet the wait is a full one again.
    expect(watch(still(6), auto, 2250)).toEqual(['moving', 'holding', 'holding', 'holding', 'holding', 'shoot']);
  });

  it('shoots again only after the sheet clearly changed place or was taken away', () => {
    const auto = autoShot();
    watch(still(6), auto);
    auto.took();
    // A nudge is the same sheet.
    expect(watch(still(8, sheet(0.02, 0.02)), auto, 2000)).toEqual(Array(8).fill('shot'));
    expect(0.02 * Math.SQRT2).toBeLessThan(MOVED);
    // Put somewhere else: a full wait, then the next shot.
    expect(watch(still(6, sheet(0, 0.12)), auto, 4000)).toEqual(['moving', 'holding', 'holding', 'holding', 'holding', 'shoot']);
    auto.took();
    // Taken away and the next page laid in the very same place: one missed look is a flicker, two are a new page.
    expect(watch([null, ...still(3, sheet(0, 0.12))], auto, 6000)).toEqual(['shot', 'shot', 'shot', 'shot']);
    expect(LOST_AFTER).toBe(2);
    expect(watch([null, null, ...still(6, sheet(0, 0.12))], auto, 7000)).toEqual(['shot', 'search', 'moving', 'holding', 'holding', 'holding', 'holding', 'shoot']);
  });

  it('does not shoot the sheet in view again after a shot by hand', () => {
    const auto = autoShot();
    watch(still(3), auto);
    auto.took();
    expect(watch(still(10), auto, 750)).toEqual(Array(10).fill('shot'));
  });

  it('takes the page that was shot to be the one seen after the shot, not the one outlined before it', () => {
    // The camera shot a page by itself. The user lays down the next one somewhere else and presses the shutter
    // before the outline has caught up: that page is taken, and is not shot a second time.
    const auto = autoShot();
    watch(still(6), auto);
    auto.took();
    watch(still(2), auto, 1500);
    auto.took(); // by hand, the new page already under the camera
    expect(watch(still(12, sheet(-0.1, 0)), auto, 2000)).toEqual(Array(12).fill('shot'));
    // Shot by hand with no sheet in view: nothing to hold back, the next sheet gets its wait and its shot.
    const empty = autoShot();
    empty.took();
    expect(watch([null, null, ...still(6)], empty)).toEqual(['shot', 'search', 'moving', 'holding', 'holding', 'holding', 'holding', 'shoot']);
  });

  it('does not end the wait on an outline that arrived late', () => {
    const auto = autoShot();
    watch(still(5), auto);
    expect(auto.see(sheet(), W, H, 1250, false).state).toBe('holding');
    expect(auto.see(sheet(), W, H, 1300, true).state).toBe('shoot');
  });

  it('knows the page it shot even when nobody looked between the shot and a pause', () => {
    // Shot, and the page opened large before the next look: the sheet that was outlined at the shot is the one taken.
    const auto = autoShot();
    watch(still(6), auto);
    auto.took();
    auto.pause();
    expect(watch(still(8), auto, 10_000)).toEqual(Array(8).fill('shot'));
    // Another sheet was laid down meanwhile: it is shot.
    const other = autoShot();
    watch(still(6), other);
    other.took();
    other.pause();
    expect(watch(still(6, sheet(0, 0.12)), other, 10_000)).toEqual(['moving', 'holding', 'holding', 'holding', 'holding', 'shoot']);
  });

  it('knows a page shot by hand while the switch was off, and gives a sheet a full wait when it goes on', () => {
    // Off: the looks go on, their answers are not acted on. The page is shot by hand.
    const auto = autoShot();
    watch(still(12), auto);
    auto.took();
    watch(still(4), auto, 3000);
    auto.pause(); // switched on
    expect(watch(still(10), auto, 4000)).toEqual(Array(10).fill('shot'));
    // Off, nothing shot, a sheet lying there for a long time. Switched on: it waits its full time first.
    const idle = autoShot();
    watch(still(40), idle);
    idle.pause();
    expect(watch(still(6), idle, 10_000)).toEqual(['moving', 'holding', 'holding', 'holding', 'holding', 'shoot']);
  });

  it('starts a full wait after nobody looked for a while', () => {
    const auto = autoShot();
    watch(still(5), auto);
    auto.pause(); // a page was viewed large meanwhile
    expect(watch(still(6), auto, 60_000)).toEqual(['moving', 'holding', 'holding', 'holding', 'holding', 'shoot']);
  });
});
