export type Tier = 'eco' | 'standard';
export type TierOverride = 'auto' | Tier;

export interface DeviceSignals {
  deviceMemoryGb: number | null;
  cpuCores: number;
  saveData: boolean;
  isIOSSafari: boolean;
  supportsOffscreenCanvas: boolean;
  prefersReducedMotion: boolean;
}

export interface HardwareProfile extends DeviceSignals {
  tier: Tier;
  override: TierOverride;
  maxLiveCanvases: number;
  maxViewportDpr: number;
  maxCanvasPixels: number;
  defaultRedactionDpi: number;
  defaultOcrDpi: number;
  thumbnailWidthPx: number;
  recommendedBatchSize: number;
  disableHeavyVisualEffects: boolean;
}

const OVERRIDE_KEY = 'redline_tier_override';

export function probeDevice(): DeviceSignals {
  const nav = navigator as Navigator & { deviceMemory?: number; connection?: { saveData?: boolean } };
  return {
    deviceMemoryGb: typeof nav.deviceMemory === 'number' ? nav.deviceMemory : null,
    cpuCores: typeof nav.hardwareConcurrency === 'number' ? nav.hardwareConcurrency : 2,
    saveData: Boolean(nav.connection?.saveData),
    isIOSSafari:
      /iPad|iPhone|iPod/.test(nav.userAgent) || (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1),
    supportsOffscreenCanvas: typeof OffscreenCanvas !== 'undefined',
    prefersReducedMotion: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
  };
}

export function pickTier(s: DeviceSignals): Tier {
  const lowMemory = s.deviceMemoryGb !== null && s.deviceMemoryGb <= 4;
  return lowMemory || s.cpuCores <= 4 || s.isIOSSafari || s.saveData ? 'eco' : 'standard';
}

export function buildProfile(signals: DeviceSignals, override: TierOverride, dpr: number): HardwareProfile {
  const tier = override === 'auto' ? pickTier(signals) : override;
  const eco = tier === 'eco';
  return {
    ...signals,
    tier,
    override,
    maxLiveCanvases: eco ? 2 : 5,
    maxViewportDpr: Math.min(dpr || 1, eco ? 1.5 : 2.5),
    maxCanvasPixels: eco ? 4_200_000 : 12_000_000,
    defaultRedactionDpi: eco ? 200 : 300,
    defaultOcrDpi: eco ? 190 : 260,
    thumbnailWidthPx: eco ? 104 : 160,
    recommendedBatchSize: eco ? 10 : 30,
    disableHeavyVisualEffects: eco,
  };
}

function readOverride(): TierOverride {
  try {
    const v = localStorage.getItem(OVERRIDE_KEY);
    return v === 'eco' || v === 'standard' ? v : 'auto';
  } catch {
    return 'auto'; // storage blocked: detection still works
  }
}

let current: HardwareProfile | null = null;
const listeners = new Set<() => void>();

function refresh(override: TierOverride): HardwareProfile {
  current = buildProfile(probeDevice(), override, window.devicePixelRatio);
  document.documentElement.dataset.hardwareTier = current.tier;
  return current;
}

export function getProfile(): HardwareProfile {
  return current ?? refresh(readOverride());
}

export function setTierOverride(override: TierOverride): void {
  try {
    localStorage.setItem(OVERRIDE_KEY, override);
  } catch {
    // storage blocked: the choice lasts for this session only
  }
  refresh(override);
  listeners.forEach((l) => l());
}

export function subscribeProfile(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Shrinks a canvas size, keeping its aspect ratio, until it fits the pixel budget. */
export function clampCanvasSize(w: number, h: number, maxPixels: number): { w: number; h: number; k: number } {
  if (w * h <= maxPixels) return { w: Math.max(1, Math.floor(w)), h: Math.max(1, Math.floor(h)), k: 1 };
  const k = Math.sqrt(maxPixels / (w * h));
  return { w: Math.max(1, Math.floor(w * k)), h: Math.max(1, Math.floor(h * k)), k };
}
