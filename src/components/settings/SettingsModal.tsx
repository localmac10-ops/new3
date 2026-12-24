import { useEffect, useState } from 'react';
import { CircleCheck, CircleX, Download, PlayCircle, Share, SquarePlus, Trash2 } from 'lucide-react';
import { setTierOverride } from '../../core/deviceTier';
import type { TierOverride } from '../../types/pdf';
import { clearModels, getBlob, getStorageEstimate, listDrafts, listModels, listSignatures } from '../../core/storage';
import { docStore, referencedBlobKeys } from '../../store/documentStore';
import { installApp, isStandalone, pwaLabel, usePwa } from '../../store/pwaStore';
import { setPrefs, usePrefs, type Theme } from '../../store/prefsStore';
import { toast, uiStore } from '../../store/uiStore';
import { runJob } from '../../workers/jobQueue';
import type { SelfCheck } from '../../core/selfTest';
import { useProfile } from '../hooks';
import { Button, formatBytes, Hint, Modal, Segmented, Toggle } from '../ui';

export default function SettingsModal() {
  return (
    <Modal title="Settings" onClose={() => uiStore.set({ modal: null })}>
      <Performance />
      <Appearance />
      <Offline />
      <Storage />
      <section className="border-t border-line/6 pt-4">
        <Hint>
          Redline has no server, account or analytics. The browser is told to block every other address, so files cannot be sent anywhere.
          Built on pdf.js, pdf-lib, Tesseract.js and the Noto fonts.
        </Hint>
      </section>
    </Modal>
  );
}

const Title = ({ children }: { children: string }) => <h3 className="mb-3 text-sm font-semibold">{children}</h3>;

const Row = ({ label, value }: { label: string; value: string }) => (
  <div className="flex items-baseline justify-between gap-4 py-1 text-[13px]"><dt className="text-fog-400">{label}</dt><dd className="text-right font-medium tabular-nums">{value}</dd></div>
);

function Performance() {
  const p = useProfile();
  const memory = p.deviceMemoryGb === null ? 'memory not reported' : `${p.deviceMemoryGb} GB memory`;
  return (
    <section>
      <Title>Performance</Title>
      <Segmented<TierOverride> label="Performance mode" value={p.override} onChange={setTierOverride}
        options={[{ value: 'auto', label: 'Automatic' }, { value: 'eco', label: 'Eco Mode' }, { value: 'standard', label: 'Full' }]} />
      <p className="mt-2 text-[13px] leading-relaxed text-fog-400">
        {p.tier === 'eco' ? 'Eco Mode is on: fewer live pages, lighter graphics.' : 'Full quality is on.'} This device has {p.cpuCores} cores, {memory}.
      </p>
    </section>
  );
}

const THEMES: { value: Theme; label: string }[] = [{ value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' }, { value: 'system', label: 'System' }];

function Appearance() {
  const theme = usePrefs((p) => p.theme);
  const hud = usePrefs((p) => p.hud);
  return (
    <section className="space-y-3">
      <Title>Appearance</Title>
      <Segmented<Theme> label="Theme" value={theme} onChange={(t) => setPrefs({ theme: t })} options={THEMES} />
      <Toggle label="Live memory strip" hint="Pages drawn, pixels, tier and storage, under the top bar" checked={hud} onChange={(on) => setPrefs({ hud: on })} />
    </section>
  );
}

function Offline() {
  const status = usePwa(pwaLabel);
  const canInstall = usePwa((s) => s.installPrompt !== null);
  const { isIOSSafari } = useProfile();
  const [checks, setChecks] = useState<SelfCheck[] | null>(null);
  const [busy, setBusy] = useState(false);
  const guard = async (run: () => Promise<void>) => {
    setBusy(true);
    try {
      await run();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const test = async () => setChecks(await (await import('../../core/selfTest')).runSelfTest());
  return (
    <section>
      <Title>Offline use</Title>
      <p className="mb-3 text-[13px] text-fog-300">Status: <b className="text-fog-100">{status}</b></p>
      {checks && (
        <ul className="mb-3 space-y-2 rounded-xl bg-ink-950 p-4 ring-1 ring-inset ring-line/6" data-testid="self-test">
          {checks.map((c) => (
            <li key={c.label} data-ok={c.ok} className="flex gap-2.5 text-[13px]">
              {c.ok ? <CircleCheck size={17} className="shrink-0 text-ok" aria-label="Passed" /> : <CircleX size={17} className="shrink-0 text-red-soft" aria-label="Failed" />}
              <span><span className="block font-medium">{c.label}</span><span className="text-fog-400">{c.detail}</span></span>
            </li>
          ))}
        </ul>
      )}
      <div className="grid gap-2 md:grid-cols-2">
        <Button icon={PlayCircle} disabled={busy} onClick={() => void guard(test)}>Verify offline readiness</Button>
        <Button icon={Download} disabled={busy} onClick={() => void guard(async () => {
          const { downloadOcrPack } = await import('../../core/selfTest');
          await runJob('Getting the OCR pack', (job) => downloadOcrPack(job.detail));
          toast('OCR now works offline.', 'success');
          if (checks) await test();
        })}>Get OCR pack (7 MB)</Button>
      </div>
      {canInstall && <Button tone="primary" className="mt-2" wide onClick={() => void installApp()}>Install App</Button>}
      {isIOSSafari && !isStandalone() && (
        <ol className="mt-3 space-y-2 rounded-xl bg-ink-950 p-4 text-sm ring-1 ring-inset ring-line/6">
          <li className="flex items-center gap-2.5"><Share size={18} className="text-red-soft" aria-hidden /> 1. Tap Share</li>
          <li className="flex items-center gap-2.5"><SquarePlus size={18} className="text-red-soft" aria-hidden /> 2. Add to Home Screen</li>
        </ol>
      )}
    </section>
  );
}

function Storage() {
  const [info, setInfo] = useState<{ usage: number; quota: number; doc: number; models: string[]; signatures: number; drafts: number } | null>(null);
  const [sure, setSure] = useState(false);
  const load = async () => {
    const e = await getStorageEstimate();
    let doc = 0;
    if (docStore.get().content) for (const key of referencedBlobKeys()) doc += await getBlob(key).then((b) => b.size, () => 0);
    setInfo({
      usage: e?.usage ?? 0, quota: e?.quota ?? 0, doc,
      models: await listModels(), signatures: (await listSignatures()).length,
      drafts: (await listDrafts()).filter((d) => d.id !== docStore.get().id).length,
    });
  };
  useEffect(() => void load(), []);
  if (!info) return null;
  return (
    <section>
      <Title>Storage</Title>
      <dl className="rounded-xl bg-ink-950 px-4 py-2 ring-1 ring-inset ring-line/6" data-testid="storage">
        <Row label="Used by Redline" value={info.quota ? `${formatBytes(info.usage)} of ${formatBytes(info.quota)}` : 'Not reported by this browser'} />
        <Row label="Open document and undo copies" value={formatBytes(info.doc)} />
        <Row label="Other drafts" value={String(info.drafts)} />
        <Row label="Hindi OCR" value={info.models.some((m) => m.includes('/hin.')) ? 'Stored' : 'Not stored'} />
        <Row label="English OCR" value={info.models.some((m) => m.includes('/eng.')) ? 'Stored' : 'Not stored'} />
        <Row label="Saved signatures" value={String(info.signatures)} />
      </dl>
      <div className="mt-3 grid gap-2 md:grid-cols-2">
        <Button icon={Trash2} disabled={info.models.length === 0} onClick={() => void clearModels().then(load)}>Clear OCR data</Button>
        <Button icon={Trash2} disabled={info.drafts === 0 && !docStore.get().content} onClick={() => {
          if (!sure) return setSure(true);
          setSure(false);
          void clearDrafts().then(load);
        }}>{sure ? 'Tap again to delete' : docStore.get().content ? 'Clear drafts and undo' : 'Clear drafts'}</Button>
      </div>
    </section>
  );
}

async function clearDrafts(): Promise<void> {
  try {
    await (await import('../../store/session')).clearOldCopies();
    toast(docStore.get().content ? 'Kept the open document. Its undo history and all other drafts are gone.' : 'All drafts are gone.', 'success');
  } catch (err) {
    toast((err as Error).message, 'error');
  }
}
