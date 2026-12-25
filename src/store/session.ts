/** Document-level actions: open, merge, rebuild, export, recover. */
import type { CompressionPreset, DocContent, PageDescriptor, RedactionAuditResult, RedactionBox, SourceMeta } from '../types/pdf';
import {
  closeDocument, commit, commitRedactions, docStore, forgetHistory, openContent, referencedBlobKeys, registerSource, requireContent, withUsedSources,
} from './documentStore';
import { hasNumbers } from '../core/stampLayout';
import { liveMarks, livePages, untouched } from '../core/docContent';
import { setTool, toast, uiStore } from './uiStore';
import { deleteBlob, deleteDraft, getBytes, listDrafts, NotStoredError, pruneStorage, saveSession, type SavedSession } from '../core/storage';
import { importPdf, PasswordCancelled, releaseUnusedDocs, type AskPassword, type LoadedSource } from '../core/pdfLoader';
import { cancelJob, isAbort, runJob, type JobContext } from '../workers/jobQueue';
import type { ExportOptions } from '../core/pdfExporter';
import type { CompressionResult } from '../core/compressionEngine';
import type { OcrOptions, OcrOutcome } from '../core/ocrEngine';
import type { PageImage, PaperSize } from '../core/cameraScanEngine';
import { getProfile } from '../core/deviceTier';
import { CHUNK_BYTES, isNative, printPdf, saveNative, shareNative, type EachChunk } from '../core/native';

export const readSource = (s: SourceMeta) => getBytes(s.blobKey);

/** Runs a user action. Errors become a message; a cancel stays quiet. */
export async function attempt<T>(work: () => Promise<T>): Promise<T | undefined> {
  try {
    return await work();
  } catch (err) {
    if (isAbort(err) || err instanceof PasswordCancelled) toast('Cancelled.');
    else {
      console.warn(err);
      toast((err as Error).message || 'Something went wrong.', 'error');
    }
    return undefined;
  }
}

const askFor = (name: string): AskPassword => (retry) =>
  new Promise((resolve) => {
    uiStore.set({
      password: {
        retry, name,
        answer: (pw) => {
          uiStore.set({ password: null });
          resolve(pw);
        },
      },
    });
  });

const contentOf = (source: SourceMeta): DocContent => untouched({ [source.id]: source }, source.id);

/** Adds the pages of another file at the end. */
function appendSource(label: string, source: SourceMeta): void {
  registerSource(source);
  commit(label, [{ kind: 'APPEND_PAGES', pages: source.pages }]);
}

const isPdf = (f: File) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
const isImage = (f: File) => f.type.startsWith('image/');
export const baseName = (name: string) => name.replace(/\.pdf$/i, '') || 'document';

/** `asked`: the user wants storage freed, which counts where the browser cannot tell whether another tab is open. */
async function tidy(asked = false): Promise<void> {
  await releaseUnusedDocs();
  await pruneStorage(referencedBlobKeys(), asked);
}

async function loadFile(file: File, job: JobContext): Promise<LoadedSource> {
  job.detail(file.name);
  const { imagesToPdf } = isPdf(file) ? { imagesToPdf: null } : await import('../core/cameraScanEngine');
  const bytes = imagesToPdf
    ? await imagesToPdf([file], 'fit', { ...job, each: async (items, step) => Promise.all(items.map(step)) })
    : new Uint8Array(await file.arrayBuffer());
  const loaded = await importPdf(bytes, file.name, askFor(file.name));
  if (loaded.unlocked) toast(`${file.name} was unlocked. Saved copies will not ask for a password.`);
  return loaded;
}

const LARGE_BYTES = 50e6;
const LARGE_PAGES = 60;

/** Says how a weak device copes with a large document. */
function explainEcoMode(size: number, pages: number): void {
  const { tier, maxLiveCanvases, recommendedBatchSize } = getProfile();
  if (tier !== 'eco' || (size <= LARGE_BYTES && pages <= LARGE_PAGES)) return;
  toast(`Large document. Eco Mode saves memory: it draws ${maxLiveCanvases} pages at a time and reads text in batches of ${recommendedBatchSize}.`);
}

/** Opens files as a new document, or appends them to the open one. */
export async function openFiles(files: File[], mode: 'open' | 'append'): Promise<void> {
  const usable = files.filter((f) => isPdf(f) || isImage(f));
  const refused = files.filter((f) => !usable.includes(f));
  if (refused.length) {
    const which = refused.length === 1 ? `"${refused[0].name}"` : `"${refused[0].name}" and ${refused.length - 1} more`;
    toast(`${which} cannot be opened. Redline opens PDF, JPEG, PNG and WebP files.`, 'error');
  }
  if (usable.length === 0) return;
  await attempt(() =>
    runJob(mode === 'open' ? 'Opening' : 'Adding pages', async (job) => {
      await job.each(usable, async (file, i) => {
        const loaded = await loadFile(file, job);
        if (mode === 'open' && i === 0) {
          await keepAsDraft();
          openContent(baseName(file.name.replace(/\.(jpe?g|png|webp)$/i, '')), contentOf(loaded.source));
          uiStore.set({ selectedId: null, currentPage: 0, zoom: 1 });
          await tidy();
        } else {
          appendSource('Add pages', loaded.source);
        }
        explainEcoMode(file.size, loaded.source.pages.length);
      });
    }),
  );
}

export async function restoreSession(s: SavedSession): Promise<void> {
  openContent(s.name, s.content, s.dirty, s.id);
  uiStore.set({ selectedId: null, currentPage: 0, zoom: 1 });
}

/** Back to the start screen. The document stays on the device as a draft. */
export async function goHome(): Promise<void> {
  await attempt(async () => {
    await keepAsDraft();
    closeDocument();
    setTool('select');
    await tidy();
  });
}

export async function forgetDraft(id: string): Promise<void> {
  await deleteDraft(id);
  await tidy();
}

export async function closeAndForget(): Promise<void> {
  const { id } = docStore.get();
  clearTimeout(timer);
  closeDocument();
  setTool('select');
  await forgetDraft(id);
}

/** Frees storage: drops undo copies and every draft except the open document. */
export async function clearOldCopies(): Promise<void> {
  const { id, content } = docStore.get();
  if (content) forgetHistory();
  for (const d of await listDrafts()) if (d.id !== id) await deleteDraft(d.id);
  await tidy(true);
}

/* ---------- Rebuilding ---------- */

function isPristine(c: DocContent): boolean {
  const own = c.sources[c.primaryId]?.pages;
  const items = c.redactions.length + c.textEdits.length + c.annotations.length + c.formFields.length + c.signatures.length;
  return items === 0 && !c.stamps.watermarkText && !hasNumbers(c.stamps) && c.pages.length === own?.length && c.pages.every((p, i) => p === own[i]);
}

/** Current document as PDF bytes. An unedited file comes back byte for byte. */
async function currentBytes(content: DocContent, opts: ExportOptions = {}, job?: JobContext): Promise<Uint8Array<ArrayBuffer>> {
  if (isPristine(content) && !opts.flattenForms && !opts.stripMetadata) return readSource(content.sources[content.primaryId]);
  const { buildPdf } = await import('../core/pdfExporter');
  return buildPdf(content, readSource, opts, job);
}

/** Replaces the document by new bytes. Undoable: the old file stays on disk, never in memory. */
async function replaceDocument(bytes: Uint8Array, label: string): Promise<void> {
  const { source } = await importPdf(bytes, docStore.get().name);
  registerSource(source);
  commit(label, [{ kind: 'REPLACE_SOURCE', newSourceDocId: source.id }]);
  await tidy();
}

/** Writes all pending edits into a temporary file that engines can render from. */
async function withBakedCopy<T>(content: DocContent, work: (bytes: Uint8Array<ArrayBuffer>, pages: PageDescriptor[]) => Promise<T>): Promise<T> {
  const bytes = await currentBytes(content);
  const temp = await importPdf(bytes.slice(), 'working copy');
  try {
    return await work(bytes, temp.source.pages);
  } finally {
    await releaseUnusedDocs();
    await deleteBlob(temp.source.blobKey);
  }
}

/* ---------- Tools that rewrite the file ---------- */

export const countMarks = (c: DocContent | null): number => (c ? liveMarks(c).length : 0);

export async function redactDocument(dpi: number): Promise<RedactionAuditResult | undefined> {
  return attempt(() =>
    runJob('Redacting', async (job) => {
      const content = requireContent();
      const marks = new Map<number, RedactionBox[]>();
      livePages(content).forEach((p, i) => {
        const here = content.redactions.filter((r) => r.pageId === p.id);
        if (here.length) marks.set(i, here);
      });
      if (marks.size === 0) throw new Error('Mark at least one area first.');
      const engine = await import('../core/redactionEngine');
      const plan = { marks };
      job.detail('Preparing');
      let dpiUsed = dpi;
      const output = await withBakedCopy({ ...content, redactions: [] }, async (bytes, pages) => {
        const burned = new Map<number, Uint8Array>();
        await job.each([...marks], async ([index, boxes]) => {
          job.detail(`Burning in page ${index + 1}`);
          const done = await engine.burnPageImage(pages[index], boxes, dpi);
          burned.set(index, done.jpeg);
          dpiUsed = Math.min(dpiUsed, done.dpi);
        });
        return engine.applyRedactions(bytes, plan, burned);
      });
      job.detail('Auditing the result');
      const audit = await engine.auditRedaction(output, plan, dpiUsed, engine.extremesInside);
      if (!audit.passed) {
        const why = audit.checks.filter((c) => !c.ok).map((c) => c.detail).join('; ');
        throw new Error(`The audit found leftovers, so nothing was changed: ${why}`);
      }
      const { source } = await importPdf(output, docStore.get().name);
      const old = referencedBlobKeys();
      commitRedactions(source, [...marks.values()].flat().map((m) => m.id), audit);
      // The autosave is debounced; overwrite the old recovery record right now.
      await saveSession(snapshot(requireContent(), true)).catch(() => toast('The redacted file is open, but its recovery copy could not be stored yet. Save the PDF before you close Redline.', 'error'));
      for (const key of old) await deleteBlob(key);
      await tidy();
      return audit;
    }),
  );
}

export async function ocrCurrent(targets: number[], opts: OcrOptions): Promise<OcrOutcome | undefined> {
  return attempt(() =>
    runJob('Reading text', async (job) => {
      const content = requireContent();
      if (countMarks(content)) throw new Error('Apply or remove the redaction marks first.');
      const { ocrDocument } = await import('../core/ocrEngine');
      const out = await withBakedCopy(content, (bytes, pages) => ocrDocument(bytes, pages, targets, opts, job));
      if (out.pagesDone > 0) await replaceDocument(out.bytes.slice(), 'Add text layer');
      return out;
    }),
  );
}

export async function compressCurrent(level: CompressionPreset, grayscale: boolean): Promise<{ result: CompressionResult; original: Uint8Array<ArrayBuffer> } | undefined> {
  return attempt(() =>
    runJob('Compressing', async (job) => {
      const content = requireContent();
      if (countMarks(content)) throw new Error('Apply or remove the redaction marks first.');
      const original = await currentBytes(content);
      const { compressPdf } = await import('../core/compressionEngine');
      return { result: await compressPdf(original, level, job, grayscale), original };
    }),
  );
}

export const useCompressed = (bytes: Uint8Array) =>
  attempt(() => runJob('Applying', () => replaceDocument(bytes.slice(), 'Compress')));

export async function openImagesAsPdf(images: (Blob | PageImage)[], paper: PaperSize, name: string, mode: 'open' | 'append'): Promise<boolean> {
  const ok = await attempt(() =>
    runJob('Building PDF', async (job) => {
      const { imagesToPdf } = await import('../core/cameraScanEngine');
      const loaded = await importPdf(await imagesToPdf(images, paper, job), `${name}.pdf`);
      if (mode === 'append') {
        appendSource('Add scan', loaded.source);
      } else {
        await keepAsDraft();
        openContent(name, contentOf(loaded.source), true);
        await tidy();
      }
      return true;
    }),
  );
  return ok ?? false;
}

/* ---------- Export ---------- */

/** `stale` aborts when the caller no longer wants this file: the build stops without a word. */
export async function exportDocument(opts: ExportOptions, stale?: AbortSignal): Promise<Blob | undefined> {
  const build = runJob('Saving PDF', async (job) => {
    stale?.throwIfAborted();
    stale?.addEventListener('abort', cancelJob);
    try {
      return new Blob([await currentBytes(requireContent(), opts, job)], { type: 'application/pdf' });
    } finally {
      stale?.removeEventListener('abort', cancelJob);
    }
  });
  return stale ? build.catch((err: unknown) => (stale.aborted ? undefined : attempt(() => Promise.reject(err)))) : attempt(() => build);
}

/** Android app: one picker or share sheet at a time. A second tap while one is coming up is dropped. */
let handingOver = false;
async function handOver<T>(work: () => Promise<T>): Promise<T | undefined> {
  if (handingOver) return undefined;
  handingOver = true;
  try {
    return await attempt(work);
  } finally {
    handingOver = false;
  }
}

/** Android app: a file of several megabytes takes a moment to reach the app shell, so that part shows as a job with real steps. */
function copied<T>(blob: Blob, work: (each?: EachChunk) => Promise<T>): Promise<T> {
  return blob.size > CHUNK_BYTES * 4 ? runJob('Getting the file ready', (job) => work(job.each)) : work();
}

/** What the app shell gave as the reason. It knows what became of the file the user picked, which the page cannot see. */
const shellSaid = (err: unknown): string => String((err as { message?: unknown } | null)?.message ?? '').trim();

/** Android app: asks where to put the file. Gives the name it was saved under, or null when the user backed out. */
async function saveWithPicker(blob: Blob, name: string): Promise<string | null> {
  try {
    const out = await copied(blob, (each) => saveNative(blob, name, each));
    return out.saved ? out.name : null;
  } catch (err) {
    if (isAbort(err)) throw err;
    console.warn(err);
    throw new Error(`${name} could not be saved. ${shellSaid(err) || 'Try again, or choose another folder.'}`);
  }
}

/**
 * Gives a finished file to the user: a download in a browser, the system's save picker in the Android app.
 * False when nothing was saved. The user has been told why, unless they backed out of the picker themselves.
 * `confirm` adds a notice in a browser; the Android app always says under which name the file was saved.
 */
export async function downloadBlob(blob: Blob, name: string, confirm = false): Promise<boolean> {
  if (isNative()) {
    const savedAs = await handOver(() => saveWithPicker(blob, name));
    if (savedAs) toast(`Saved as ${savedAs}`, 'success');
    return Boolean(savedAs);
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  if (confirm) toast(`Saved ${name}`, 'success');
  return true;
}

export function canShare(blob: Blob, name: string): boolean {
  // The Android share sheet takes any file; whether an app wants it shows when it opens.
  return isNative() || Boolean(navigator.canShare?.({ files: [new File([blob], name, { type: blob.type })] }));
}

/** Android app: the system share sheet. Where no app can take the file, the save picker opens instead. */
async function shareFromApp(blob: Blob, name: string): Promise<boolean> {
  const shared = await copied(blob, (each) => shareNative(blob, name, each)).catch((err: unknown) => {
    if (isAbort(err)) throw err;
    console.warn(err);
    throw new Error(`${name} could not be shared. ${shellSaid(err) || 'Try again, or save it to the device instead.'}`);
  });
  if (shared) return true;
  toast('No app on this device can take the file. Choose where to save it instead.');
  const savedAs = await saveWithPicker(blob, name);
  if (savedAs) toast(`Saved as ${savedAs}`, 'success');
  return Boolean(savedAs);
}

/** Opens the share sheet. Where the system refuses the file, it is downloaded instead. False when the file went nowhere. */
export async function shareBlob(blob: Blob, name: string): Promise<boolean> {
  if (isNative()) return (await handOver(() => shareFromApp(blob, name))) ?? false;
  try {
    await navigator.share({ files: [new File([blob], name, { type: blob.type })], title: name });
    return true;
  } catch (err) {
    if (isAbort(err)) return false; // the user closed the share sheet
    console.warn(err);
    void downloadBlob(blob, name);
    toast('Sharing did not work here, so the file was downloaded instead.');
    return true;
  }
}

/**
 * Android app: opens the system print dialog for a PDF. True once the dialog is open; what the printer does then is not known here.
 * A phone that cannot print says so in its own sentence, which is shown as it is.
 */
export async function printBlob(blob: Blob, name: string, pages?: number): Promise<boolean> {
  const opened = await handOver(async () => {
    try {
      await copied(blob, (each) => printPdf(blob, name, each, pages));
      return true;
    } catch (err) {
      if (isAbort(err)) throw err;
      console.warn(err);
      throw new Error(shellSaid(err) || `${name} could not be printed. Try again, or share it to a printer app instead.`);
    }
  });
  return opened ?? false;
}

/* ---------- Crash recovery ---------- */

let timer: ReturnType<typeof setTimeout> | undefined;
let lastSaved: { content: DocContent; dirty: boolean } | null = null;
/** The document that the user was told cannot be kept. Once is enough. */
let notKept = '';

function snapshot(content: DocContent, open: boolean): SavedSession {
  const { id, name, dirty } = docStore.get();
  return { id, name, content: withUsedSources(content), dirty, open, savedAt: Date.now() };
}

/** Saves the open document before something else takes its place. Throws if the device cannot store it. */
async function keepAsDraft(): Promise<void> {
  const { content } = docStore.get();
  if (!content) return;
  clearTimeout(timer);
  await saveSession(snapshot(content, false)).catch(() => {
    throw new Error('This document could not be stored on the device. Save it as a PDF first.');
  });
}

export function startAutosave(): () => void {
  const save = () => {
    const { id, content, dirty } = docStore.get();
    if (!content || (content === lastSaved?.content && dirty === lastSaved.dirty)) return;
    lastSaved = { content, dirty };
    saveSession(snapshot(content, true)).catch((err: unknown) => {
      if (!(err instanceof NotStoredError)) return toast('Edits could not be saved for recovery. Device storage may be full.', 'error');
      if (notKept !== id) toast(err.message, 'error');
      notKept = id;
    });
  };
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(save, 800);
  };
  // Mobile browsers may kill a hidden tab without warning.
  const flush = () => document.visibilityState === 'hidden' && save();
  const off = docStore.subscribe(schedule);
  lastSaved = null;
  schedule(); // the document was opened before this started
  document.addEventListener('visibilitychange', flush);
  return () => {
    off();
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', flush);
  };
}

/** Pages as images, with pending edits drawn in. */
export async function exportPageImages(format: 'jpeg' | 'png', name: string, selected: Set<string>) {
  return attempt(() =>
    runJob('Exporting images', async (job) => {
      const content = requireContent();
      if (countMarks(content)) throw new Error('Apply or remove the redaction marks first.');
      const { pagesToImages } = await import('../core/organizerEngine');
      return withBakedCopy(content, (_bytes, pages) =>
        pagesToImages(pages.filter((_, i) => selected.size === 0 || selected.has(livePages(content)[i].id)), format, 150, name, job),
      );
    }),
  );
}
