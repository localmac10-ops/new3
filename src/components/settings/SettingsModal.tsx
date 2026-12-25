import { useEffect, useState } from 'react';
import { CircleCheck, CircleDashed, CircleX, Download, PlayCircle, Share, SquarePlus, Trash2 } from 'lucide-react';
import { setTierOverride } from '../../core/deviceTier';
import { isNative } from '../../core/native';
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
          Redline has no server, no account and no tracking. {isNative() ? 'The app' : 'The browser'} is told to block every other address, so files cannot be sent anywhere.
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
  const memory = p.deviceMemoryGb === null ? 'memory size not reported' : `${p.deviceMemoryGb} GB of memory`;
  return (
    <section>
      <Title>Performance</Title>
      <Segmented<TierOverride> label="Performance mode" value={p.override} onChange={setTierOverride}
        options={[{ value: 'auto', label: 'Automatic' }, { value: 'eco', label: 'Eco Mode' }, { value: 'standard', label: 'Full' }]} />
      <p className="mt-2 text-[13px] leading-relaxed text-fog-400">
        {p.tier === 'eco'
          ? 'Eco Mode is on: it draws fewer pages at a time and skips some effects, to save memory.'
          : 'Full is on: it draws more pages at a time, with every effect.'}
        {' '}This device: {p.cpuCores} processor core{p.cpuCores === 1 ? '' : 's'}, {memory}.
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
      <Toggle label="Show memory use" hint="Live numbers under the top bar: pages drawn, memory, storage" checked={hud} onChange={(on) => setPrefs({ hud: on })} />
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
  const native = isNative();
  const test = async () => {
    const { runSelfTest } = await import('../../core/selfTest');
    // The Android app reads every file and starts the OCR engine, which takes a few seconds: show that it is busy.
    setChecks(await (native ? runJob('Checking the app', runSelfTest) : runSelfTest()));
  };
  return (
    <section>
      <Title>Offline use</Title>
      {/* The Android app has every file in its package: there is no status that could be anything else, and nothing to wait for. */}
      {native ? (
        <p className="mb-3 text-[13px] leading-relaxed text-fog-300">Redline works without internet. Everything it needs is inside the app.</p>
      ) : (
        <p className="mb-3 text-[13px] leading-relaxed text-fog-300">
          Status: <b className="text-fog-100">{status}</b>
          {/* The status is about the app. OCR in a browser is an extra download, which the status does not count. */}
          <span className="block text-fog-400">Redline itself needs no connection. OCR needs one until its optional pack is on this device.</span>
        </p>
      )}
      {checks && (
        <ul className="mb-3 space-y-2 rounded-xl bg-ink-950 p-4 ring-1 ring-inset ring-line/6" data-testid="self-test">
          {checks.map((c) => (
            <li key={c.label} data-ok={c.ok} data-optional={c.optional || undefined} className="flex gap-2.5 text-[13px]">
              {c.ok ? <CircleCheck size={17} className="shrink-0 text-ok" aria-label="Passed" />
                : c.optional ? <CircleDashed size={17} className="shrink-0 text-fog-400" aria-label="Optional, not set up" />
                  : <CircleX size={17} className="shrink-0 text-red-soft" aria-label="Failed" />}
              <span><span className="block font-medium">{c.label}</span><span className="text-fog-400">{c.detail}</span></span>
            </li>
          ))}
        </ul>
      )}
      <div className="grid gap-2 md:grid-cols-2">
        <Button icon={PlayCircle} disabled={busy} onClick={() => void guard(test)}>{native ? 'Check the app' : 'Check offline use'}</Button>
        {/* The Android app has the OCR files in its package: there is nothing to get. */}
        {!native && <Button icon={Download} disabled={busy} onClick={() => void guard(async () => {
          // The engine files are kept by the offline helper. Without it, a download would be gone on the next visit.
          if (!navigator.serviceWorker?.controller) throw new Error('The offline helper is not active yet. Reload once while online.');
          const { downloadOcrPack, ocrPackReady } = await import('../../core/selfTest');
          await runJob('Getting the OCR pack', (job) => downloadOcrPack(job.detail));
          // Full or blocked storage drops the files without an error, so look before claiming success.
          if (!(await ocrPackReady())) throw new Error('The OCR pack could not be stored on this device. Free some space, reload and try again.');
          toast('OCR now works offline.', 'success');
          if (checks) await test();
        })}>Get OCR pack</Button>}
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
        <Row label="Used by Redline" value={info.quota ? `${formatBytes(info.usage)} of ${formatBytes(info.quota)}` : isNative() ? 'Not reported by this device' : 'Not reported by this browser'} />
        <Row label="Open document and undo copies" value={formatBytes(info.doc)} />
        <Row label="Other drafts" value={String(info.drafts)} />
        <Row label="Hindi OCR" value={ocrState(info.models, 'hin')} />
        <Row label="English OCR" value={ocrState(info.models, 'eng')} />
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

/** The Android app carries the models in its package and only copies them here on first use. */
const ocrState = (models: string[], lang: string) =>
  models.some((m) => m.includes(`/${lang}.`)) ? 'Stored' : isNative() ? 'In the app' : 'Not downloaded (optional)';

async function clearDrafts(): Promise<void> {
  try {
    await (await import('../../store/session')).clearOldCopies();
    toast(docStore.get().content ? 'Kept the open document. Its undo history and all other drafts are gone.' : 'All drafts are gone.', 'success');
  } catch (err) {
    toast((err as Error).message, 'error');
  }
}
