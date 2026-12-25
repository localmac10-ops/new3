import { useEffect, useState } from 'react';
import { getStorageEstimate } from '../../core/storage';
import { useProfile } from '../hooks';
import { formatBytes } from '../ui';
import { pagePool } from '../viewer/viewport';

/** Optional strip with live readings. Switched on in Settings. */
export default function MemoryHud() {
  const { tier, maxLiveCanvases } = useProfile();
  const [, tick] = useState(0);
  const [stored, setStored] = useState<number | null>(null);
  useEffect(() => {
    const read = () => void getStorageEstimate().then((e) => setStored(e?.usage ?? null));
    read();
    const fast = setInterval(() => tick((n) => n + 1), 500);
    const slow = setInterval(read, 3000);
    return () => {
      clearInterval(fast);
      clearInterval(slow);
    };
  }, []);
  const items = [
    ['Pages', `${pagePool.size}/${maxLiveCanvases}`],
    ['Pixels', formatBytes(pagePool.pixels * 4)],
    ['Tier', tier === 'eco' ? 'Eco' : 'Full'],
    ['Stored', stored === null ? 'unknown' : formatBytes(stored)],
  ];
  return (
    <dl data-testid="memory-hud" aria-label="Live memory" className="flex h-7 shrink-0 items-center justify-between gap-3 overflow-hidden border-b border-line/6 bg-ink-950 px-4 text-[11.5px] tabular-nums md:justify-start md:gap-7 md:px-5">
      {items.map(([k, v]) => <div key={k} className="flex gap-1.5 whitespace-nowrap"><dt className="text-fog-400">{k}</dt><dd className="font-semibold text-fog-200">{v}</dd></div>)}
    </dl>
  );
}
