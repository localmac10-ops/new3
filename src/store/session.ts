/** Document-level actions: open, merge, rebuild, export, recover. */
import type { DocContent, PageRef, Rect, SourceMeta } from '../types/pdf';
import {
  closeDocument, commit, docStore, NO_STAMPS, openContent, referencedBlobKeys, registerSource, requireContent, setPages,
} from './documentStore';
import { setTool, toast, uiStore } from './uiStore';
import { deleteBlob, deleteDraft, getBytes, listDrafts, pruneStorage, saveSession, type SavedSession } from '../core/storage';
import { importPdf, PasswordCancelled, releaseUnusedDocs, type AskPassword, type LoadedSource } from '../core/pdfLoader';
import { isAbort, runJob, type JobContext } from '../workers/jobQueue';
import type { ExportOptions } from '../core/pdfExporter';
import type { AuditReport } from '../core/redactionEngine';
import type { CompressionLevel, CompressionResult } from '../core/compressionEngine';
import type { OcrOptions, OcrOutcome } from '../core/ocrEngine';
import type { PaperSize } from '../core/cameraScanEngine';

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

function contentOf({ source, pages }: LoadedSource): DocContent {
  return { sources: { [source.id]: source }, primaryId: source.id, pages, objects: [], formValues: {}, stamps: NO_STAMPS };
}

const isPdf = (f: File) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
const isImage = (f: File) => f.type.startsWith('image/');
export const baseName = (name: string) => name.replace(/\.pdf$/i, '') || 'document';

async function tidy(): Promise<void> {
  await releaseUnusedDocs();
  await pruneStorage(referencedBlobKeys());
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

/** Opens files as a new document, or appends them to the open one. */
export async function openFiles(files: File[], mode: 'open' | 'append'): Promise<void> {
  const usable = files.filter((f) => isPdf(f) || isImage(f));
  if (usable.length < files.length) toast('Only PDF, JPEG, PNG and WebP files can be opened.', 'error');
  if (usable.length === 0) return;
  await attempt(() =>
    runJob(mode === 'open' ? 'Opening' : 'Adding pages', async (job) => {
      await job.each(usable, async (file, i) => {
        const loaded = await loadFile(file, job);
        if (mode === 'open' && i === 0) {
          await keepAsDraft();
          openContent(baseName(file.name.replace(/\.(jpe?g|png|webp)$/i, '')), contentOf(loaded));
          uiStore.set({ selectedId: null, currentPage: 0, zoom: 1 });
          await tidy();
        } else {
          registerSource(loaded.source);
          setPages('Add pages', [...requireContent().pages, ...loaded.pages]);
        }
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
    setTool('view');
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
  setTool('view');
  await forgetDraft(id);
}

/** Frees storage: drops undo copies and every draft except the open document. */
export async function clearOldCopies(): Promise<void> {
  const { id, content } = docStore.get();
  if (content) docStore.set({ undo: [], redo: [] });
  for (const d of await listDrafts()) if (d.id !== id) await deleteDraft(d.id);
  await tidy();
}

/* ---------- Rebuilding ---------- */

function isPristine(c: DocContent): boolean {
  const src = c.sources[c.primaryId];
  return (
    c.objects.length === 0 && Object.keys(c.formValues).length === 0 && !c.stamps.watermark && !c.stamps.numbering &&
    c.pages.length === src?.pageCount &&
    c.pages.every((p, i) => p.sourceId === c.primaryId && p.sourceIndex === i && p.rotation === 0)
  );
}

/** Current document as PDF bytes. An unedited file comes back byte for byte. */
async function currentBytes(content: DocContent, opts: ExportOptions = {}): Promise<Uint8Array<ArrayBuffer>> {
  if (isPristine(content) && !opts.flattenForms && !opts.stripMetadata) return readSource(content.sources[content.primaryId]);
  const { buildPdf } = await import('../core/pdfExporter');
  return buildPdf(content, readSource, opts);
}

/** Replaces the document by new bytes. Undoable changes keep the old file on disk, never in memory. */
async function replaceDocument(bytes: Uint8Array, label: string, undoable: boolean): Promise<void> {
  const { name, id } = docStore.get();
  const before = requireContent();
  const loaded = await importPdf(bytes, name);
  const after = contentOf(loaded);
  if (undoable) commit(label, [{ t: 'base', before, after }]);
  else {
    const old = referencedBlobKeys();
    openContent(name, after, true, id);
    // The autosave is debounced; overwrite the old recovery record right now.
    await saveSession(snapshot(after, true)).catch(() => undefined);
    for (const key of old) await deleteBlob(key);
  }
  await tidy();
}

/** Writes all pending edits into a temporary file that engines can render from. */
async function withBakedCopy<T>(content: DocContent, work: (bytes: Uint8Array<ArrayBuffer>, pages: PageRef[]) => Promise<T>): Promise<T> {
  const bytes = await currentBytes(content);
  const temp = await importPdf(bytes.slice(), 'working copy');
  try {
    return await work(bytes, temp.pages);
  } finally {
    await releaseUnusedDocs();
    await deleteBlob(temp.source.blobKey);
  }
}

/* ---------- Tools that rewrite the file ---------- */

export function countMarks(c: DocContent | null): number {
  return c ? c.objects.filter((o) => o.kind === 'redact').length : 0;
}

export async function redactDocument(dpi: number): Promise<AuditReport | undefined> {
  return attempt(() =>
    runJob('Redacting', async (job) => {
      const content = requireContent();
      const marks = new Map<number, Rect[]>();
      const terms: string[] = [];
      for (const o of content.objects) {
        if (o.kind !== 'redact') continue;
        const index = content.pages.findIndex((p) => p.id === o.pageId);
        if (index < 0) continue;
        marks.set(index, [...(marks.get(index) ?? []), o.rect]);
        terms.push(...o.terms);
      }
      if (marks.size === 0) throw new Error('Mark at least one area first.');
      const engine = await import('../core/redactionEngine');
      const plan = { marks, terms };
      job.detail('Preparing');
      const rest = { ...content, objects: content.objects.filter((o) => o.kind !== 'redact') };
      const output = await withBakedCopy(rest, async (bytes, pages) => {
        const burned = new Map<number, Uint8Array>();
        await job.each([...marks], async ([index, rects]) => {
          job.detail(`Burning in page ${index + 1}`);
          burned.set(index, await engine.burnPageImage(pages[index], rects, dpi));
        });
        return engine.applyRedactions(bytes, plan, burned);
      });
      job.detail('Auditing the result');
      const report = await engine.auditRedaction(output, plan, engine.brightestInside);
      if (!report.passed) {
        const why = report.checks.filter((c) => !c.ok).map((c) => c.detail).join('; ');
        throw new Error(`The audit found leftovers, so nothing was changed: ${why}`);
      }
      await replaceDocument(output, 'Redact', false);
      return report;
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
      if (out.pagesDone > 0) await replaceDocument(out.bytes.slice(), 'Add text layer', true);
      return out;
    }),
  );
}

export async function compressCurrent(level: CompressionLevel): Promise<{ result: CompressionResult; original: Uint8Array<ArrayBuffer> } | undefined> {
  return attempt(() =>
    runJob('Compressing', async (job) => {
      const content = requireContent();
      if (countMarks(content)) throw new Error('Apply or remove the redaction marks first.');
      const original = await currentBytes(content);
      const { compressPdf } = await import('../core/compressionEngine');
      return { result: await compressPdf(original, level, job), original };
    }),
  );
}

export const useCompressed = (bytes: Uint8Array) =>
  attempt(() => runJob('Applying', () => replaceDocument(bytes.slice(), 'Compress', true)));

export async function openImagesAsPdf(images: Blob[], paper: PaperSize, name: string, mode: 'open' | 'append'): Promise<boolean> {
  const ok = await attempt(() =>
    runJob('Building PDF', async (job) => {
      const { imagesToPdf } = await import('../core/cameraScanEngine');
      const loaded = await importPdf(await imagesToPdf(images, paper, job), `${name}.pdf`);
      if (mode === 'append') {
        registerSource(loaded.source);
        setPages('Add scan', [...requireContent().pages, ...loaded.pages]);
      } else {
        await keepAsDraft();
        openContent(name, contentOf(loaded), true);
        await tidy();
      }
      return true;
    }),
  );
  return ok ?? false;
}

/* ---------- Export ---------- */

export async function exportDocument(opts: ExportOptions): Promise<Blob | undefined> {
  return attempt(() =>
    runJob('Saving PDF', async () => new Blob([await currentBytes(requireContent(), opts)], { type: 'application/pdf' })),
  );
}

export function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function canShare(blob: Blob, name: string): boolean {
  return Boolean(navigator.canShare?.({ files: [new File([blob], name, { type: blob.type })] }));
}

export async function shareBlob(blob: Blob, name: string): Promise<void> {
  try {
    await navigator.share({ files: [new File([blob], name, { type: blob.type })], title: name });
  } catch (err) {
    if (!isAbort(err)) throw err; // closing the share sheet is not an error
  }
}

/* ---------- Crash recovery ---------- */

let timer: ReturnType<typeof setTimeout> | undefined;
let lastSaved: { content: DocContent; dirty: boolean } | null = null;

function snapshot(content: DocContent, open: boolean): SavedSession {
  const { id, name, dirty } = docStore.get();
  return { id, name, content, dirty, open, savedAt: Date.now() };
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
    const { content, dirty } = docStore.get();
    if (!content || (content === lastSaved?.content && dirty === lastSaved.dirty)) return;
    lastSaved = { content, dirty };
    saveSession(snapshot(content, true)).catch(() => {
      toast('Edits could not be saved for recovery. Device storage may be full.', 'error');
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
        pagesToImages(pages.filter((_, i) => selected.size === 0 || selected.has(content.pages[i].id)), format, 150, name, job),
      );
    }),
  );
}
