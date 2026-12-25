import JSZip from 'jszip';
import { randomBytes } from 'node:crypto';
import { test as unguarded, type Page } from '@playwright/test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { drawImage, expect, letterPdf, numbered, openApp, pdf, readPdf, test, tool, type Upload } from './fixtures';

/*
 * The Android app, without Android: a stand-in for the global that the app shell injects.
 * It follows the RedlineFiles contract in memory and keeps what was "saved", "shared" and "printed" for the test to read.
 */

const CHUNK_BYTES = 768 * 1024;

interface HandedOver {
  name: string;
  mime: string;
  /** One base64 string per `write` call, in the order they arrived. */
  chunks: string[];
}

interface AppState {
  calls: string[];
  saved: HandedOver[];
  shared: HandedOver[];
  /** What Android's print dialog was opened for, with the page count the page gave. */
  printed: (HandedOver & { pages?: number })[];
  discarded: string[];
  released: string[];
  /** What the page asked the status bar icons to be, in order. */
  bars: string[];
  /** How many layers the page said Back can close, after each change. */
  layers: number[];
  /** How often the page asked to delete the camera app's photos. */
  capturesCleared: number;
  /** Calls about the PDFs on the phone, in order: filesAccess, askFilesAccess, listPdfs, openPdf:<id>. */
  device: string[];
}

/** A PDF "stored on the phone". Without bytes it can be listed but not read. */
interface PhonePdf {
  id: string;
  name: string;
  folder: string;
  size: number;
  modified: number;
  base64?: string;
}

interface IncomingFile {
  name: string;
  mime: string;
  base64: string;
  /** The copy is gone before the page asks for it. */
  lost?: boolean;
}

interface AppSetup {
  /** What the "save as" picker answers. Default: saved under the suggested name. */
  save?: { saved: boolean; name?: string };
  /** False: no app on the device takes the file. */
  share?: boolean;
  failWrite?: boolean;
  /** Each `write` takes this long, like a slow phone with a large file. */
  writeDelayMs?: number;
  /** `print` rejects with this sentence, until `phone({ printFails: null })`. */
  printFails?: string;
  /** False: Android refuses the camera. */
  camera?: boolean;
  /** Files another app handed over before the page started. */
  incoming?: IncomingFile[];
  /** True: Android already lets the app read the phone's files. Default: not allowed, and nobody was asked. */
  filesAllowed?: boolean;
  /** What the user answers on Android's file access screen. Default: allows it. */
  allowFiles?: boolean;
  /** How long the user stays on that screen. The page is hidden meanwhile and shown again when they are back. */
  askDelayMs?: number;
  /** The PDFs on the phone, newest first. */
  pdfs?: PhonePdf[];
  /** True: the phone holds more PDFs than the list carries. */
  morePdfs?: boolean;
  /** `listPdfs` takes this long. */
  listDelayMs?: number;
  /** `listPdfs` rejects with this sentence, until `phone({ listFails: null })`. */
  listFails?: string;
  /** `openPdf` takes this long, like the copy of a large file. */
  openDelayMs?: number;
  /** `openPdf` rejects with this sentence. */
  openFails?: string;
}

/*
 * The sentences RedlineFilesPlugin.java rejects with, word for word. The page shows them as they are,
 * so a stand-in with sentences of its own would prove nothing about what the user reads.
 */
const NO_ACCESS = 'Redline has not been allowed to see the files on this phone.';
const NOT_LISTED = 'This PDF is not in the list. Refresh the list and pick it again.';
const GONE = 'This file is no longer on the phone. Refresh the list to see what is there now.';
const TOO_SLOW = 'This file took too long to copy, so it was not opened. Try again.';
const NO_PRINTING = 'This phone has no print service. Share the file to a printer app instead.';
const NOT_A_PDF = 'Only PDF files can be printed.';
const NO_SUCH_FILE = 'There is no file in progress with this id.';
/** OPEN_ANSWERS_WITHIN_MS in the plugin: a copy that is not done by then is given up, and no file arrives later. */
const OPEN_ANSWERS_WITHIN_MS = 100_000;

interface FakeApp {
  state: AppState;
  deliver(file: IncomingFile): void;
  /** The hardware Back button. False when the page holds nothing open, so the system would leave the app. */
  back(): boolean;
  /** What the user does in Android's settings, or what lands in the phone's storage, while the app is in the background. */
  phone(change: { filesAllowed?: boolean; pdfs?: PhonePdf[]; listFails?: string | null; printFails?: string | null }): void;
}

const incoming = (file: Upload): IncomingFile => ({ name: file.name, mime: file.mimeType, base64: file.buffer.toString('base64') });

async function installApp(page: Page, setup: AppSetup = {}): Promise<void> {
  await page.addInitScript(({ o, says }: { o: AppSetup; says: { noAccess: string; notListed: string; gone: string; tooSlow: string; answersWithin: number; notAPdf: string; noSuchFile: string } }) => {
    const state: AppState = { calls: [], saved: [], shared: [], printed: [], discarded: [], released: [], bars: [], layers: [], capturesCleared: 0, device: [] };
    let printFails = o.printFails ?? null;
    const outgoing = new Map<string, HandedOver>();
    const urls = new Map<string, string>();
    let waiting: { name: string; mime: string; path: string; size: number }[] = [];
    let count = 0;
    const queue = (f: IncomingFile) => {
      const bytes = Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0));
      const path = `/data/user/0/app.redline.pdfstudio/cache/incoming/${++count}/${f.name}`;
      if (!f.lost) urls.set(path, URL.createObjectURL(new Blob([bytes], { type: f.mime })));
      waiting.push({ name: f.name, mime: f.mime, path, size: bytes.length });
    };
    (o.incoming ?? []).forEach(queue);
    const plugin: Record<string, (p: { id: string; name: string; mime: string; data: string; path: string; pages?: number }) => unknown> = {
      begin: ({ name, mime }) => {
        outgoing.clear(); // older outgoing files are deleted first
        const id = `out-${++count}`;
        outgoing.set(id, { name, mime, chunks: [] });
        return { id };
      },
      write: ({ id, data }) => {
        const file = outgoing.get(id);
        if (!file || o.failWrite) throw new Error('write failed: ENOSPC (No space left on device)');
        file.chunks.push(data);
        return o.writeDelayMs ? later(o.writeDelayMs).then(() => ({})) : {};
      },
      save: ({ id }) => {
        const file = outgoing.get(id);
        if (!file) throw new Error('unknown id');
        const answer = o.save ?? { saved: true, name: file.name };
        if (answer.saved) state.saved.push(file);
        outgoing.delete(id);
        return answer;
      },
      share: ({ id }) => {
        const file = outgoing.get(id);
        if (!file) throw new Error('unknown id');
        if (o.share === false) return { shared: false };
        state.shared.push(file);
        return { shared: true };
      },
      print: ({ id, pages }) => {
        const file = outgoing.get(id);
        if (!file) throw new Error(says.noSuchFile);
        // Only a file that was handed over as a PDF and starts like one reaches the print dialog.
        const head = atob((file.chunks[0] ?? '').slice(0, 1368));
        if (file.mime !== 'application/pdf' || !head.includes('%PDF-')) throw new Error(says.notAPdf);
        if (printFails) throw new Error(printFails);
        // The dialog is open. The file stays in the cache until the dialog is done with it.
        state.printed.push({ ...file, pages });
        return { opened: true };
      },
      discard: ({ id }) => {
        state.discarded.push(id);
        outgoing.delete(id);
        return {};
      },
      takeIncoming: () => {
        const files = waiting;
        waiting = [];
        return { files };
      },
      release: ({ path }) => {
        state.released.push(path);
        return {};
      },
    };
    let filesAllowed = o.filesAllowed === true;
    let pdfs = o.pdfs ?? [];
    let listFails = o.listFails ?? null;
    const everListed = new Set<string>();
    const later = (ms = 0) => new Promise((r) => setTimeout(r, ms));
    // Calls that are not about an outgoing or incoming file stay out of `calls`, which the save and share tests compare in full.
    const shell: Record<string, (p: { count: number; id: unknown }) => unknown> = {
      backLayers: ({ count }) => void state.layers.push(count),
      clearCaptures: () => void state.capturesCleared++,
      cameraAllowed: () => ({ allowed: o.camera !== false }),
      filesAccess: () => {
        state.device.push('filesAccess');
        return { granted: filesAllowed };
      },
      askFilesAccess: async () => {
        state.device.push('askFilesAccess');
        // Already allowed: Android shows no screen, and the page is never hidden.
        if (filesAllowed) return { granted: true };
        // Android's screen covers the app while the user decides.
        await later(o.askDelayMs);
        filesAllowed = o.allowFiles !== false;
        // Back in the app: the page is shown again at about the moment the answer arrives, and hears of both.
        document.dispatchEvent(new Event('visibilitychange'));
        return { granted: filesAllowed };
      },
      listPdfs: async () => {
        state.device.push('listPdfs');
        // Access is looked at before the search starts, not after it.
        if (!filesAllowed) throw new Error(says.noAccess);
        await later(o.listDelayMs);
        if (listFails) throw new Error(listFails);
        for (const f of pdfs) everListed.add(f.id);
        return { files: pdfs.map(({ base64: _, ...listed }) => listed), more: o.morePdfs === true };
      },
      openPdf: async ({ id }) => {
        state.device.push(`openPdf:${id}`);
        // An id opens a file only if a list handed it out, at any time since the app started.
        if (typeof id !== 'string' || !everListed.has(id)) throw new Error(says.notListed);
        if (!filesAllowed) throw new Error(says.noAccess);
        const slow = o.openDelayMs ?? 0;
        await later(Math.min(slow, says.answersWithin));
        // A copy that takes too long is given up and removed: nothing arrives after this answer.
        if (slow > says.answersWithin) throw new Error(says.tooSlow);
        if (o.openFails) throw new Error(o.openFails);
        const file = pdfs.find((f) => f.id === id);
        if (!file?.base64) throw new Error(says.gone);
        // Like a file another app sent: copied, queued, announced.
        queue({ name: file.name, mime: 'application/pdf', base64: file.base64 });
        window.dispatchEvent(new Event('redlineIncoming'));
        return {};
      },
    };
    const fake: FakeApp = {
      state,
      deliver(file) {
        queue(file);
        window.dispatchEvent(new Event('redlineIncoming'));
      },
      back() {
        // The app shell hands Back to the page only while the page reported something to close.
        if (!state.layers.at(-1)) return false;
        window.dispatchEvent(new Event('redlineBack'));
        return true;
      },
      phone(change) {
        if (change.filesAllowed !== undefined) filesAllowed = change.filesAllowed;
        if (change.pdfs) pdfs = change.pdfs;
        if (change.listFails !== undefined) listFails = change.listFails;
        if (change.printFails !== undefined) printFails = change.printFails;
      },
    };
    Object.assign(window, {
      __app: fake,
      Capacitor: {
        isNativePlatform: () => true,
        convertFileSrc: (path: string) => urls.get(path) ?? `/_capacitor_file_${path}`,
        nativePromise: async (name: string, method: string, options: never) => {
          if (name === 'SystemBars' && method === 'setStyle') return void state.bars.push((options as { style: string }).style);
          if (name === 'RedlineFiles' && shell[method]) return (await shell[method](options)) ?? {};
          if (name !== 'RedlineFiles' || !plugin[method]) throw new Error(`no such call: ${name}.${method}`);
          state.calls.push(method);
          return plugin[method](options);
        },
      },
    });
  }, { o: setup, says: { noAccess: NO_ACCESS, notListed: NOT_LISTED, gone: GONE, tooSlow: TOO_SLOW, answersWithin: OPEN_ANSWERS_WITHIN_MS, notAPdf: NOT_A_PDF, noSuchFile: NO_SUCH_FILE } });
}

const appState = (page: Page) => page.evaluate(() => (window as unknown as { __app: FakeApp }).__app.state);
const deliver = (page: Page, file: IncomingFile) => page.evaluate((f) => (window as unknown as { __app: FakeApp }).__app.deliver(f), file);
const bytesOf = (file: HandedOver) => Buffer.concat(file.chunks.map((c) => Buffer.from(c, 'base64')));

/** Two pages and an attachment of random bytes, which does not compress: the file is sure to need several chunks. */
async function heavyPdf(): Promise<Upload> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const label of ['One', 'Two']) doc.addPage([595, 842]).drawText(label, { x: 80, y: 500, size: 90, font });
  await doc.attach(randomBytes(1_700_000), 'noise.bin', { mimeType: 'application/octet-stream' });
  return pdf('heavy.pdf', await doc.save());
}

async function openSaveDialog(page: Page) {
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Save PDF' });
  const save = dialog.getByRole('button', { name: /^Save to device, / });
  await expect(save).toBeEnabled();
  return { dialog, save };
}

test('the app saves through the system picker, chunk by chunk, with no browser download', async ({ page }) => {
  await installApp(page, { save: { saved: true, name: 'heavy (1).pdf' } });
  let downloads = 0;
  page.on('download', () => downloads++);
  const file = await heavyPdf();
  await openApp(page, file);
  const { dialog, save } = await openSaveDialog(page);
  await expect(dialog.getByRole('button', { name: /Download/ })).toHaveCount(0);
  await save.click();
  // The picker may store the file under another name; that is the one to tell the user.
  await expect(page.getByText('Saved as heavy (1).pdf')).toBeVisible();
  await expect(dialog).toHaveCount(0);

  const state = await appState(page);
  const chunks = Math.ceil(file.buffer.length / CHUNK_BYTES);
  expect(chunks).toBeGreaterThan(2);
  expect(state.calls.filter((c) => c !== 'takeIncoming')).toEqual(['begin', ...Array<string>(chunks).fill('write'), 'save']);
  expect(state.discarded).toEqual([]);
  const [saved] = state.saved;
  expect([saved.name, saved.mime]).toEqual(['heavy.pdf', 'application/pdf']);
  for (const c of saved.chunks) expect(c).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
  expect(saved.chunks.map((c) => Buffer.from(c, 'base64').length)).toEqual([CHUNK_BYTES, CHUNK_BYTES, file.buffer.length - 2 * CHUNK_BYTES]);
  // An unedited document comes back byte for byte.
  expect(bytesOf(saved).equals(file.buffer)).toBe(true);
  expect((await readPdf(bytesOf(saved))).pages.map((p) => p.text.trim())).toEqual(['One', 'Two']);
  expect(downloads).toBe(0);
});

test('the app saves split files as one ZIP, edits once, and nothing twice', async ({ page }) => {
  await installApp(page);
  let downloads = 0;
  page.on('download', () => downloads++);
  await openApp(page, await numbered('book.pdf', ['P1', 'P2', 'P3']));

  // Several files travel as one ZIP: one picker, not one per file.
  await tool(page, 'Pages');
  await page.getByPlaceholder('1-3, 5, 8-').fill('1-2, 3');
  await expect(page.getByRole('button', { name: 'Split and download' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Split and save' }).click();
  await expect(page.getByText('Saved as book-split.zip')).toBeVisible();
  let state = await appState(page);
  expect(state.saved.map((f) => [f.name, f.mime])).toEqual([['book-split.zip', 'application/zip']]);
  const zip = await JSZip.loadAsync(bytesOf(state.saved[0]));
  expect(Object.keys(zip.files)).toEqual(['book-p1-2.pdf', 'book-p3.pdf']);
  expect((await readPdf(await zip.files['book-p1-2.pdf'].async('nodebuffer'))).pages).toHaveLength(2);

  await tool(page, 'Stamp');
  await page.getByText('Watermark', { exact: true }).click();
  const { save } = await openSaveDialog(page);
  // A second tap while the picker is coming up must not open another one.
  await save.evaluate((button: HTMLElement) => {
    button.click();
    button.click();
  });
  await expect(page.getByText('Saved as book.pdf')).toBeVisible();
  state = await appState(page);
  expect(state.saved.map((f) => f.name)).toEqual(['book-split.zip', 'book.pdf']);
  expect(state.calls.filter((c) => c === 'begin')).toHaveLength(2);
  const out = await readPdf(bytesOf(state.saved[1]));
  expect(out.pages).toHaveLength(3);
  expect(out.pages[2].text).toContain('CONFIDENTIAL');
  expect(downloads).toBe(0);
});

test('the app shares through the system share sheet', async ({ page }) => {
  await installApp(page);
  await openApp(page, await letterPdf());
  const { dialog } = await openSaveDialog(page);
  await dialog.getByRole('button', { name: 'Share' }).click();
  await expect.poll(async () => (await appState(page)).calls.at(-1)).toBe('share');
  const state = await appState(page);
  expect(state.calls.filter((c) => c !== 'takeIncoming')).toEqual(['begin', 'write', 'share']);
  expect(state.saved).toEqual([]);
  expect([state.shared[0].name, state.shared[0].mime]).toEqual(['agreement.pdf', 'application/pdf']);
  expect((await readPdf(bytesOf(state.shared[0]))).pages).toHaveLength(3);
  // Whether the other app took the file is not known here, so nothing claims it was saved.
  await expect(page.getByText(/^Saved/)).toHaveCount(0);
  await expect(dialog).toBeVisible();
});

test('with no app to share with, the app offers to save instead', async ({ page }) => {
  await installApp(page, { share: false });
  await openApp(page, await letterPdf());
  const { dialog } = await openSaveDialog(page);
  await dialog.getByRole('button', { name: 'Share' }).click();
  await expect(page.getByText('Saved as agreement.pdf')).toBeVisible();
  const state = await appState(page);
  expect(state.calls.filter((c) => c !== 'takeIncoming')).toEqual(['begin', 'write', 'share', 'begin', 'write', 'save']);
  expect(state.shared).toEqual([]);
  expect((await readPdf(bytesOf(state.saved[0]))).pages).toHaveLength(3);
});

test('backing out of the picker saves nothing and says nothing', async ({ page }) => {
  await installApp(page, { save: { saved: false } });
  await openApp(page, await letterPdf());
  const { dialog, save } = await openSaveDialog(page);
  await save.click();
  await expect.poll(async () => (await appState(page)).calls.at(-1)).toBe('save');
  await expect(save).toBeEnabled(); // ready for another try
  await expect(dialog).toBeVisible();
  await expect(page.getByText(/Saved|could not/)).toHaveCount(0);
  const state = await appState(page);
  expect(state.saved).toEqual([]);
  expect(state.discarded).toEqual([]);
});

test('a file that cannot be written is reported and thrown away', async ({ page }) => {
  await installApp(page, { failWrite: true });
  await openApp(page, await letterPdf());
  const { dialog, save } = await openSaveDialog(page);
  await save.click();
  await expect(page.getByRole('alert')).toHaveText('agreement.pdf could not be saved. write failed: ENOSPC (No space left on device)');
  await expect(page.getByText(/^Saved/)).toHaveCount(0);
  await expect(dialog).toBeVisible();
  const state = await appState(page);
  expect(state.calls.filter((c) => c !== 'takeIncoming')).toEqual(['begin', 'write', 'discard']);
  expect(state.discarded).toHaveLength(1);
  expect(state.saved).toEqual([]);
});

test('files from other apps open at start and join the open document later', async ({ page }) => {
  await installApp(page, { incoming: [incoming(await numbered('first.pdf', ['A1', 'A2']))] });
  await openApp(page);
  await expect(page.locator('[data-page-index="0"] canvas')).toBeVisible();
  await expect(page.getByRole('banner')).toContainText('first');
  await expect(page.getByLabel('Page 1 of 2')).toBeVisible();
  expect((await appState(page)).released).toEqual(['/data/user/0/app.redline.pdfstudio/cache/incoming/1/first.pdf']);

  // The app shell may announce files it has already given out: nothing opens twice.
  await page.evaluate(() => window.dispatchEvent(new Event('redlineIncoming')));
  await expect.poll(async () => (await appState(page)).calls.filter((c) => c === 'takeIncoming')).toHaveLength(2);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByLabel('Page 1 of 2')).toBeVisible();

  await deliver(page, incoming(await numbered('second.pdf', ['B1', 'B2', 'B3'])));
  const ask = page.getByRole('dialog', { name: 'A document is already open' });
  await expect(ask).toContainText('Add this file');
  await ask.getByRole('button', { name: 'Add to this one' }).click();
  await expect(page.getByLabel('Page 1 of 5')).toBeVisible();
  expect((await appState(page)).released).toHaveLength(2);

  const { save } = await openSaveDialog(page);
  await save.click();
  await expect(page.getByText('Saved as first.pdf')).toBeVisible();
  const [saved] = (await appState(page)).saved;
  expect((await readPdf(bytesOf(saved))).pages.map((p) => p.text.trim())).toEqual(['A1', 'A2', 'B1', 'B2', 'B3']);
});

test('a file that arrives while the app is on the start screen opens', async ({ page }) => {
  await installApp(page);
  await openApp(page);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await deliver(page, incoming(await letterPdf()));
  await expect(page.locator('[data-page-index="0"] canvas')).toBeVisible();
  await expect(page.getByLabel('Page 1 of 3')).toBeVisible();
});

// A file that is gone answers with an error status, which the browser also logs: this one test runs without the console guard.
unguarded('a handed-over file that cannot be read is named', async ({ page }) => {
  await page.route('**/_capacitor_file_/**', (route) => route.fulfill({ status: 404, body: '' }));
  await installApp(page, { incoming: [{ ...incoming(await letterPdf()), name: 'lost.pdf', lost: true }, incoming(await numbered('kept.pdf', ['K1']))] });
  await page.goto('/');
  await expect(page.getByRole('alert')).toHaveText('lost.pdf could not be read. Send it to Redline again.');
  await expect(page.locator('[data-page-index="0"] canvas')).toBeVisible();
  await expect(page.getByRole('banner')).toContainText('kept');
  expect((await appState(page)).released).toHaveLength(2);
});

test('the app needs no service worker and proves that its files are in place', async ({ page }) => {
  test.setTimeout(120_000);
  await installApp(page);
  const asked: string[] = [];
  page.on('request', (r) => asked.push(new URL(r.url()).pathname));
  await openApp(page);
  // Every file is in the app: there is no "ready" to wait for and no other mode, so the app says one thing.
  await expect(page.getByTestId('pwa-status')).toHaveText('Works offline');
  await expect(page.getByLabel('Privacy')).toContainText('This app is blocked from contacting any other address.');
  await expect(page.getByRole('button', { name: 'Install App' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Settings' }).click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await expect(settings.getByText('Redline works without internet. Everything it needs is inside the app.')).toBeVisible();
  await expect(settings.getByText(/Status:|Offline Ready/)).toHaveCount(0);
  await expect(settings.getByRole('button', { name: /Get OCR pack/ })).toHaveCount(0);
  await expect(settings.getByRole('button', { name: 'Install App' })).toHaveCount(0);
  await settings.getByRole('button', { name: 'Check the app' }).click();
  const results = page.getByTestId('self-test').locator('li');
  await expect(results).toHaveCount(4, { timeout: 90_000 });
  await expect(results).toHaveText([/App files in place.*Read all \d+ files from the app\./, /Documents can be saved/, /PDF engine works/, /OCR works.*Started the engine with Hindi and English\./]);
  for (let i = 0; i < 4; i++) await expect(results.nth(i)).toHaveAttribute('data-ok', 'true');

  // The checks did real work: every listed file, the fonts, both models and all engine variants were read.
  const manifest = await page.evaluate(() => fetch('/asset-manifest.json').then((r) => r.json() as Promise<{ assets: string[] }>));
  expect(manifest.assets.length).toBeGreaterThan(200);
  for (const path of ['/index.html', ...manifest.assets, '/fonts/NotoSans-Regular.ttf', '/tessdata/hin.traineddata.gz', '/tesseract/tesseract-core-lstm.wasm.js']) expect(asked).toContain(path);
  expect(asked).not.toContain('/sw.js');
  expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(0);
  expect(await page.evaluate(async () => (await caches.keys()).length)).toBe(0);

  // The models are part of the app: nothing claims a download.
  await page.keyboard.press('Escape');
  await page.getByTestId('file-input').setInputFiles(await letterPdf());
  await expect(page.locator('[data-page-index="0"] canvas')).toBeVisible();
  await tool(page, 'OCR');
  await expect(page.getByRole('list', { name: 'Language data' }).getByRole('listitem')).toHaveText(['Hindi: included in the app', 'English: included in the app']);
});

/** Whether a Back press would stay inside the page. At false, Android hands it to the system, which leaves the app. */
const pressBack = (page: Page) => page.evaluate(() => (window as unknown as { __app: FakeApp }).__app.back());
const openLayers = async (page: Page) => (await appState(page)).layers.at(-1) ?? 0;

test('Back closes panels first, then the document, and the start screen holds no one back', async ({ page, isMobile }) => {
  await installApp(page);
  await openApp(page);
  const start = page.getByRole('heading', { level: 1 });
  await expect(start).toBeVisible();
  expect(await pressBack(page)).toBe(false);
  const entries = await page.evaluate(() => history.length);
  await page.getByTestId('file-input').setInputFiles(await letterPdf());
  await expect(page.locator('[data-page-index="0"] canvas')).toBeVisible();
  await expect.poll(() => openLayers(page)).toBe(1);
  if (isMobile) {
    await tool(page, 'Redact');
    const sheet = page.getByRole('region', { name: 'Redact' });
    await expect(sheet).toBeVisible();
    await expect.poll(() => openLayers(page)).toBe(2);
    expect(await pressBack(page)).toBe(true);
    await expect(sheet).toHaveCount(0);
  }
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
  await expect.poll(() => openLayers(page)).toBe(2);
  // Twice in a row with no touch in between: the case a WebView's own history gets wrong.
  expect(await pressBack(page)).toBe(true);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('[data-page-index="0"] canvas')).toBeVisible();
  await expect.poll(() => openLayers(page)).toBe(1);
  expect(await pressBack(page)).toBe(true);
  await expect(start).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open draft agreement' })).toBeVisible();
  // Nothing is left to close: the next Back belongs to the system, and the page added no history entry on the way.
  await expect.poll(() => openLayers(page)).toBe(0);
  expect(await pressBack(page)).toBe(false);
  expect(await page.evaluate(() => history.length)).toBe(entries);
});

test('the question about a second file lies on top of an open dialog, and Back closes the question', async ({ page }) => {
  await installApp(page);
  await openApp(page, await letterPdf());
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
  await deliver(page, incoming(await numbered('second.pdf', ['S1'])));
  const question = page.getByRole('dialog', { name: 'A document is already open' });
  await expect(question).toBeVisible();
  // On top: its button takes the click.
  await expect(question.getByRole('button', { name: 'Add to this one' })).toBeEnabled();
  await question.getByRole('button', { name: 'Add to this one' }).click({ trial: true });
  expect(await pressBack(page)).toBe(true);
  await expect(question).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
});

test('files added while the save dialog is open are in the saved file', async ({ page }) => {
  await installApp(page);
  await openApp(page, await numbered('first.pdf', ['A1']));
  const { save } = await openSaveDialog(page);
  await deliver(page, incoming(await numbered('second.pdf', ['B1', 'B2'])));
  await page.getByRole('dialog', { name: 'A document is already open' }).getByRole('button', { name: 'Add to this one' }).click();
  await expect(page.locator('[data-page-index="2"]')).toHaveCount(1);
  await expect(save).toBeEnabled();
  await save.click();
  await expect.poll(async () => (await appState(page)).saved.length).toBe(1);
  const saved = await readPdf(bytesOf((await appState(page)).saved[0]));
  expect(saved.pages.map((p) => p.text.trim())).toEqual(['A1', 'B1', 'B2']);
});

test('a refused camera is explained when "Take photo" comes back empty, and camera photos are cleared after reading', async ({ page }) => {
  await installApp(page, { camera: false });
  await openApp(page);
  await page.getByRole('button', { name: /Scan/ }).first().click();
  const input = page.getByLabel('Take a photo');
  await input.dispatchEvent('cancel');
  await expect(page.getByText(/Redline may not use the camera/)).toBeVisible();
  await input.setInputFiles({ name: 'shot.jpg', mimeType: 'image/jpeg', buffer: await drawImage(page, '<h1 style="padding:40px">INVOICE 88</h1>', 600, 800) });
  await expect.poll(async () => (await appState(page)).capturesCleared).toBe(1);
});

test('the status bar icons follow the theme', async ({ page }) => {
  await installApp(page);
  await openApp(page);
  await expect.poll(async () => (await appState(page)).bars.at(-1)).toBe('DARK');
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('radio', { name: 'Light' }).click();
  await expect.poll(async () => (await appState(page)).bars.at(-1)).toBe('LIGHT');
  await page.getByRole('radio', { name: 'Dark' }).click();
  await expect.poll(async () => (await appState(page)).bars.at(-1)).toBe('DARK');
});

/*
 * The PDFs on this phone: a list on the start screen of the Android app, behind Android's file access.
 */

const DAY_MS = 86_400_000;
const phonePdfs = (page: Page) => page.getByRole('region', { name: 'PDFs on this phone' });
const showButton = (page: Page) => page.getByRole('button', { name: 'Show the PDFs on this phone' });
const fileRows = (page: Page) => phonePdfs(page).getByRole('listitem');
const deviceCalls = async (page: Page) => (await appState(page)).device;
const onPhone = (file: Upload, folder: string, daysOld: number): PhonePdf => ({
  id: `ms-${file.name}`, name: file.name, folder, size: file.buffer.length, modified: Date.now() - daysOld * DAY_MS, base64: file.buffer.toString('base64'),
});
/** Entries that can be listed and filtered, not opened. */
const listed = (count: number): PhonePdf[] => Array.from({ length: count }, (_, i) => ({
  id: `ms-${i}`, name: i % 5 === 4 ? `Statement ${i + 1}.pdf` : `Paper ${i + 1}.pdf`, folder: i % 2 ? 'Documents/Bank' : 'Download', size: 1000 * (i + 1), modified: Date.now() - (i + 2) * DAY_MS,
}));
/** The app comes back to the front: Android shows the page again. */
const comeBack = (page: Page) => page.evaluate(() => void document.dispatchEvent(new Event('visibilitychange')));
const phone = (page: Page, change: Parameters<FakeApp['phone']>[0]) => page.evaluate((c) => (window as unknown as { __app: FakeApp }).__app.phone(c), change);

test('a plain browser has no list of PDFs and asks no app shell for one', async ({ page }) => {
  await openApp(page);
  await expect(page.getByRole('button', { name: 'Open PDF' })).toBeVisible();
  await expect(phonePdfs(page)).toHaveCount(0);
  await expect(showButton(page)).toHaveCount(0);
});

test('nothing is asked at start; the button asks Android, and the list appears newest first', async ({ page }) => {
  const files = [
    onPhone(await numbered('bill.pdf', ['B1']), 'Download', 0),
    onPhone(await numbered('Statement of account 01-10-2026 to 31-12-2026 savings.pdf', ['S1']), 'Documents/Bank/Statements/2026', 1),
    onPhone(await numbered('old-ticket.pdf', ['T1']), '', 40),
  ];
  await installApp(page, { pdfs: files, askDelayMs: 300 });
  await openApp(page);
  const card = phonePdfs(page);
  // What the user is told before Android's screen says the same in its own words: this is access to all files, and what it is used for.
  await expect(card).toContainText('To show them, Android only offers access to all files.');
  await expect(card).toContainText('Redline only reads: it changes no file, and nothing leaves the phone.');
  await expect(showButton(page)).toBeVisible();
  // Looking is not asking: Android showed no screen and no file was listed.
  expect(await deviceCalls(page)).toEqual(['filesAccess']);
  await expect(fileRows(page)).toHaveCount(0);
  expect((await showButton(page).boundingBox())!.height).toBeGreaterThanOrEqual(44);

  await showButton(page).click();
  await expect(fileRows(page)).toHaveCount(3);
  await expect(showButton(page)).toHaveCount(0);
  // Coming back from Android's screen and its answer both ask for the list. The phone is searched once.
  expect((await deviceCalls(page)).filter((c) => c !== 'filesAccess')).toEqual(['askFilesAccess', 'listPdfs']);
  await expect(card).toContainText('3 files, newest first.');
  const rows = fileRows(page).getByRole('button');
  await expect(rows.nth(0)).toHaveAccessibleName(new RegExp(`^Open bill\\.pdf, Download, ${files[0].size} B, Today$`));
  await expect(rows.nth(1)).toHaveAccessibleName(/^Open Statement of account .* savings\.pdf, Documents\/Bank\/Statements\/2026, \d+ B, Yesterday$/);
  await expect(rows.nth(2)).toHaveAccessibleName(/^Open old-ticket\.pdf, Phone storage, \d+ B, \w+ \d+, \d{4}$/);
  // Three files need no filter field.
  await expect(card.getByRole('searchbox')).toHaveCount(0);

  // A long name and a deep folder stay inside their row, and every target is big enough for a thumb.
  const width = (await card.boundingBox())!.width;
  for (const row of await rows.all()) {
    const box = (await row.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.width).toBeLessThanOrEqual(width);
    expect(await row.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
  expect((await card.getByRole('button', { name: 'Refresh the list' }).boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('when Android does not allow file access, the app says so and keeps the button', async ({ page }) => {
  await installApp(page, { allowFiles: false, pdfs: listed(3) });
  await openApp(page);
  await showButton(page).click();
  await expect(phonePdfs(page).getByRole('status')).toHaveText(/^Android did not allow it, so there is no list\./);
  await expect(showButton(page)).toBeEnabled();
  await expect(fileRows(page)).toHaveCount(0);
  expect(await deviceCalls(page)).not.toContain('listPdfs');
  // Nothing went wrong: no error notice.
  await expect(page.getByRole('alert')).toHaveCount(0);

  // A second try, after the user changed their mind in Android's settings on the way.
  await phone(page, { filesAllowed: true });
  await comeBack(page);
  await expect(fileRows(page)).toHaveCount(3);
});

test('the filter narrows the list by name or folder, and Show more reveals the rest', async ({ page }) => {
  await installApp(page, { filesAllowed: true, pdfs: listed(70) });
  await openApp(page);
  const card = phonePdfs(page);
  // Granted before: the list is there without a tap, and without asking again.
  await expect(fileRows(page)).toHaveCount(8);
  expect(await deviceCalls(page)).toEqual(['filesAccess', 'listPdfs']);
  await expect(card).toContainText('70 files, newest first.');
  await expect(card).toContainText('8 of 70');
  await card.getByRole('button', { name: 'Show more' }).click();
  await expect(fileRows(page)).toHaveCount(58);
  await card.getByRole('button', { name: 'Show more' }).click();
  await expect(fileRows(page)).toHaveCount(70);
  await expect(card.getByRole('button', { name: 'Show more' })).toHaveCount(0);

  const filter = card.getByRole('searchbox', { name: 'Filter the list by name or folder' });
  await filter.fill('STATEMENT 4');
  // 70 files hold "Statement 40" and "Statement 45": every fifth file is a statement.
  await expect(fileRows(page)).toHaveCount(2);
  await expect(fileRows(page).getByRole('button').nth(0)).toHaveAccessibleName(/^Open Statement 40\.pdf/);
  await expect(fileRows(page).getByRole('button').nth(1)).toHaveAccessibleName(/^Open Statement 45\.pdf/);
  await filter.fill('bank');
  await expect(fileRows(page)).toHaveCount(35);
  // Someone who types gets a full page of matches at once, and the rest on demand.
  await filter.fill('p');
  await expect(fileRows(page)).toHaveCount(50);
  await expect(card).toContainText('50 of 70');
  await filter.fill('no such file');
  await expect(fileRows(page)).toHaveCount(0);
  await expect(card.getByRole('status')).toHaveText('No PDF matches “no such file”.');
  await filter.fill('');
  await expect(fileRows(page)).toHaveCount(8);
});

test('a tap opens that PDF through the same door as a file from another app, once', async ({ page }) => {
  const files = [onPhone(await numbered('first.pdf', ['F1']), 'Download', 0), onPhone(await numbered('wanted.pdf', ['W1', 'W2', 'W3']), 'Documents', 2)];
  await installApp(page, { filesAllowed: true, pdfs: files });
  await openApp(page);
  const row = fileRows(page).getByRole('button', { name: /^Open wanted\.pdf/ });
  // Two taps before the first one is answered.
  await row.evaluate((button: HTMLElement) => {
    button.click();
    button.click();
  });
  await expect(page.locator('[data-page-index="0"] canvas')).toBeVisible();
  await expect(page.getByRole('banner')).toContainText('wanted');
  await expect(page.getByLabel('Page 1 of 3')).toBeVisible();
  const state = await appState(page);
  expect(state.device.filter((c) => c.startsWith('openPdf'))).toEqual(['openPdf:ms-wanted.pdf']);
  expect(state.released).toEqual(['/data/user/0/app.redline.pdfstudio/cache/incoming/1/wanted.pdf']);
  await expect(page.getByRole('alert')).toHaveCount(0);

  // The right bytes: what gets saved is the file from the phone.
  const { save } = await openSaveDialog(page);
  await save.click();
  await expect(page.getByText('Saved as wanted.pdf')).toBeVisible();
  expect((await readPdf(bytesOf((await appState(page)).saved[0]))).pages.map((p) => p.text.trim())).toEqual(['W1', 'W2', 'W3']);
});

test('a large file shows progress on its row, and arriving after another document opened it asks what to do', async ({ page }) => {
  const files = [onPhone(await numbered('slow.pdf', ['S1', 'S2']), 'Download', 0), onPhone(await numbered('other.pdf', ['O1']), 'Download', 1)];
  await installApp(page, { filesAllowed: true, pdfs: files, openDelayMs: 2500 });
  await openApp(page);
  const row = fileRows(page).getByRole('button', { name: /^Open slow\.pdf/ });
  await row.click();
  await expect(row).toHaveAttribute('aria-busy', 'true');
  await expect(row).toContainText('Opening…');
  // While one file is on its way, no other can be started.
  await expect(fileRows(page).getByRole('button', { name: /^Open other\.pdf/ })).toBeDisabled();
  await expect(row).toBeDisabled();

  // The user does not wait and picks a file with the system picker.
  await page.getByTestId('file-input').setInputFiles(await numbered('picked.pdf', ['A1']));
  await expect(page.locator('[data-page-index="0"] canvas')).toBeVisible();
  const ask = page.getByRole('dialog', { name: 'A document is already open' });
  await expect(ask).toContainText('Add this file');
  await ask.getByRole('button', { name: 'Add to this one' }).click();
  await expect(page.getByLabel('Page 1 of 3')).toBeVisible();
  expect((await deviceCalls(page)).filter((c) => c.startsWith('openPdf'))).toEqual(['openPdf:ms-slow.pdf']);
});

test('a file that cannot be opened is reported in Android\'s own words, and the list is read again', async ({ page }) => {
  // Listed, and deleted before the tap: the entries of listed() have no bytes to read.
  await installApp(page, { filesAllowed: true, pdfs: listed(3) });
  await openApp(page);
  const row = fileRows(page).getByRole('button', { name: /^Open Paper 2\.pdf/ });
  await row.click();
  await expect(page.getByRole('alert')).toHaveText(GONE);
  await expect(row).toBeEnabled();
  await expect(row).toHaveAttribute('aria-busy', 'false');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.locator('[data-page-index="0"]')).toHaveCount(0);
  await expect.poll(async () => (await deviceCalls(page)).filter((c) => c === 'listPdfs')).toHaveLength(2);
});

test('the list says when it is empty, when it cannot be read, and follows what changes while the app is away', async ({ page }) => {
  await installApp(page, { filesAllowed: true, pdfs: [], listFails: 'The storage of this phone is not ready. Try again in a moment.' });
  await openApp(page);
  const card = phonePdfs(page);
  await expect(card.getByRole('alert')).toHaveText('The storage of this phone is not ready. Try again in a moment.');
  await phone(page, { listFails: null });
  await card.getByRole('button', { name: 'Try again' }).click();
  await expect(card).toContainText('No PDFs found on this phone.');
  await expect(card.getByRole('alert')).toHaveCount(0);

  // A download finishes while the user is in another app.
  await phone(page, { pdfs: listed(2) });
  await comeBack(page);
  await expect(fileRows(page)).toHaveCount(2);
  // The refresh button does the same without leaving.
  await phone(page, { pdfs: listed(5) });
  await card.getByRole('button', { name: 'Refresh the list' }).click();
  await expect(fileRows(page)).toHaveCount(5);

  // Access taken away in Android's settings: the list goes, the button is back, and nothing is asked.
  await phone(page, { filesAllowed: false });
  await comeBack(page);
  await expect(showButton(page)).toBeVisible();
  await expect(fileRows(page)).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(await deviceCalls(page)).not.toContain('askFilesAccess');
});

test('a slow phone shows that it is looking, and the rest of the start screen works meanwhile', async ({ page }) => {
  await installApp(page, { filesAllowed: true, pdfs: listed(2), listDelayMs: 1500 });
  await openApp(page);
  const card = phonePdfs(page);
  await expect(card.getByRole('status')).toHaveText('Looking for PDFs on this phone…');
  await expect(card.getByRole('button', { name: 'Refresh the list' })).toBeDisabled();
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(fileRows(page)).toHaveCount(2);
  await expect(card.getByRole('status')).toHaveCount(0);
});

test('500 files and more on the phone: the list says so and stays quick', async ({ page }) => {
  await installApp(page, { filesAllowed: true, pdfs: listed(500), morePdfs: true });
  // Four times slower than this machine, as a stand-in for a low-end phone.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await openApp(page);
  const card = phonePdfs(page);
  await expect(fileRows(page)).toHaveCount(8);
  await expect(card).toContainText('500 files, newest first.');
  await expect(card).toContainText('Only the newest 500 PDFs are listed. For an older one, use Open PDF above.');

  /** From an input event to the frame after React has drawn. */
  const timed = (act: 'more' | 'filter', text = '') => page.evaluate(async ({ act, text }) => {
    const region = document.querySelector('section[aria-label="PDFs on this phone"]')!;
    const started = performance.now();
    if (act === 'more') [...region.querySelectorAll('button')].find((b) => b.textContent === 'Show more')!.click();
    else {
      const input = region.querySelector('input')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return Math.round(performance.now() - started);
  }, { act, text });

  const steps: number[] = [];
  while (await card.getByRole('button', { name: 'Show more' }).count()) steps.push(await timed('more'));
  await expect(fileRows(page)).toHaveCount(500);
  // With all 500 rows in the page: a keystroke that matches 250 of them, one that matches 2, and back to no filter.
  const typing = [await timed('filter', 'bank'), await timed('filter', 'statement 49'), await timed('filter', '')];
  await expect(fileRows(page)).toHaveCount(8);
  test.info().annotations.push({ type: 'list timing at 4x CPU slowdown', description: `show more, ms per step: ${steps.join(' ')}; filter keystrokes, ms: ${typing.join(' ')}` });
  console.log(`[500 rows, 4x slowdown] show more: ${steps.join(' ')} ms; filter keystrokes: ${typing.join(' ')} ms`);
  // Generous: this machine is shared. A list that needed virtualization would be far above it.
  expect(Math.max(...steps, ...typing)).toBeLessThan(1500);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
});

test('a list that is not full but may miss files says so in other words than a full one', async ({ page }) => {
  // The app shell also says "more" when its search stopped at a bound, however few PDFs it had found by then.
  await installApp(page, { filesAllowed: true, pdfs: listed(3), morePdfs: true });
  await openApp(page);
  const card = phonePdfs(page);
  await expect(fileRows(page)).toHaveCount(3);
  await expect(card).toContainText('This phone has more folders than Redline searches, so a PDF may be missing here. For one that is, use Open PDF above.');
  await expect(card).not.toContainText('Only the newest');
});

test('a copy that takes too long is given up by the app shell before the page stops waiting, and no file opens afterwards', async ({ page }) => {
  await page.clock.install();
  await installApp(page, { filesAllowed: true, pdfs: [onPhone(await numbered('huge.pdf', ['H1']), 'Download', 0)], openDelayMs: 150_000 });
  await openApp(page);
  const row = fileRows(page).getByRole('button', { name: /^Open huge\.pdf/ });
  await row.click();
  await expect(row).toContainText('Opening…');
  await page.clock.fastForward(OPEN_ANSWERS_WITHIN_MS + 1000);
  await expect(page.getByRole('alert')).toHaveText(TOO_SLOW);
  await expect(row).toBeEnabled();
  // Past the two minutes the page itself would have waited: no second failure is reported, and the file does not turn up after all.
  await page.clock.fastForward(60_000);
  await expect(page.getByText(/Android did not answer/)).toHaveCount(0);
  await expect(page.locator('[data-page-index="0"]')).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  expect((await appState(page)).calls.filter((c) => c === 'release')).toEqual([]);
});

test('a long name written right to left keeps its beginning and its ending, like any other', async ({ page }) => {
  const arabic: PhonePdf = { id: 'ms-rtl', name: 'تقرير الحساب المصرفي السنوي لشهر يناير من عام ٢٠٢٦ النسخة النهائية.pdf', folder: 'مستندات/البنك/٢٠٢٦/كشوف الحسابات السنوية', size: 48_213, modified: Date.now() - DAY_MS };
  await installApp(page, { filesAllowed: true, pdfs: [arabic, ...listed(2)] });
  await openApp(page);
  const rows = fileRows(page).getByRole('button');
  await expect(rows).toHaveCount(3);
  const directions = (row: number) => rows.nth(row).locator('span[dir="auto"]').evaluateAll((spans) => spans.map((el) => getComputedStyle(el).direction));
  // Name and folder each follow their own script, so the ellipsis takes the end of the text and not its start.
  expect(await directions(0)).toEqual(['rtl', 'rtl']);
  expect(await directions(1)).toEqual(['ltr', 'ltr']);
  await expect(rows.nth(0)).toContainText('.pdf');
  for (const row of await rows.all()) expect(await row.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

/* ---------- Printing ---------- */

/** Larger than the size from which a hand-over shows its progress: an attachment of random bytes, which does not compress. */
async function bulkyPdf(): Promise<Upload> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage([595, 842]).drawText('Bulky', { x: 80, y: 500, size: 90, font });
  await doc.attach(randomBytes(4_200_000), 'noise.bin', { mimeType: 'application/octet-stream' });
  return pdf('bulky.pdf', await doc.save());
}

const withoutIncoming = (state: AppState) => state.calls.filter((c) => c !== 'takeIncoming');

test('the app prints through Android\'s print dialog, with the very bytes that Save writes', async ({ page }) => {
  await installApp(page);
  let downloads = 0;
  page.on('download', () => downloads++);
  await openApp(page, await numbered('book.pdf', ['P1', 'P2', 'P3']));
  // An edit, so the file is one that Redline built and not the one that was opened.
  await tool(page, 'Stamp');
  await page.getByText('Watermark', { exact: true }).click();
  const { dialog, save } = await openSaveDialog(page);
  await dialog.getByRole('button', { name: 'Print', exact: true }).click();
  await expect.poll(async () => (await appState(page)).calls.at(-1)).toBe('print');

  let state = await appState(page);
  expect(withoutIncoming(state)).toEqual(['begin', 'write', 'print']);
  expect(state.printed).toHaveLength(1);
  expect([state.printed[0].name, state.printed[0].mime, state.printed[0].pages]).toEqual(['book.pdf', 'application/pdf', 3]);
  const printed = bytesOf(state.printed[0]);
  const out = await readPdf(printed);
  expect(out.pages).toHaveLength(3);
  expect(out.pages[2].text).toContain('CONFIDENTIAL');
  // The dialog only opened. Whether paper came out is not known here, so nothing claims the file was saved, and nothing is thrown away.
  await expect(page.getByText(/^Saved/)).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(dialog).toBeVisible();
  expect(state.discarded).toEqual([]);
  expect(state.saved).toEqual([]);

  await save.click();
  await expect(page.getByText('Saved as book.pdf')).toBeVisible();
  state = await appState(page);
  expect(bytesOf(state.saved[0]).equals(printed)).toBe(true);
  expect(downloads).toBe(0);
});

test('a phone that cannot print says so in Android\'s own words, and the dialog stays usable', async ({ page }) => {
  await installApp(page, { printFails: NO_PRINTING });
  await openApp(page, await letterPdf());
  const { dialog, save } = await openSaveDialog(page);
  const print = dialog.getByRole('button', { name: 'Print', exact: true });
  await print.click();
  await expect(page.getByRole('alert')).toHaveText(NO_PRINTING);
  let state = await appState(page);
  // The file that was handed over for nothing is thrown away.
  expect(withoutIncoming(state)).toEqual(['begin', 'write', 'print', 'discard']);
  expect(state.printed).toEqual([]);
  await expect(dialog).toBeVisible();
  await expect(print).toBeEnabled();
  await expect(save).toBeEnabled();
  await expect(dialog.getByRole('button', { name: 'Share' })).toBeEnabled();

  // The other ways out still work, and so does Print once the phone can.
  await page.evaluate(() => (window as unknown as { __app: FakeApp }).__app.phone({ printFails: null }));
  await print.click();
  await expect.poll(async () => (await appState(page)).printed).toHaveLength(1);
  await save.click();
  await expect(page.getByText('Saved as agreement.pdf')).toBeVisible();
  state = await appState(page);
  expect(bytesOf(state.saved[0]).equals(bytesOf(state.printed[0]))).toBe(true);
});

test('Cancel while a large file is on its way to the print dialog prints nothing', async ({ page }) => {
  await installApp(page, { writeDelayMs: 400 });
  const file = await bulkyPdf();
  const chunks = Math.ceil(file.buffer.length / CHUNK_BYTES);
  expect(chunks).toBeGreaterThan(4);
  await openApp(page, file);
  const { dialog } = await openSaveDialog(page);
  const print = dialog.getByRole('button', { name: 'Print', exact: true });
  await print.click();
  // The same progress as for Save and Share, counted in the pieces that really went over.
  const job = page.getByTestId('job');
  await expect(job).toContainText('Getting the file ready');
  await expect(job.getByRole('progressbar')).toHaveAttribute('aria-valuemax', String(chunks));
  await job.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByText('Cancelled.')).toBeVisible();
  await expect(job).toHaveCount(0);
  await expect.poll(async () => (await appState(page)).discarded).toHaveLength(1);
  let state = await appState(page);
  expect(state.calls).not.toContain('print');
  expect(state.calls.filter((c) => c === 'write').length).toBeLessThan(chunks);
  expect(state.printed).toEqual([]);
  await expect(page.getByRole('alert')).toHaveCount(0);

  // Nothing is left half done: the next tap starts over and goes through.
  await expect(dialog).toBeVisible();
  await expect(print).toBeEnabled();
  await print.click();
  await expect.poll(async () => (await appState(page)).printed, { timeout: 20_000 }).toHaveLength(1);
  state = await appState(page);
  expect(state.calls.filter((c) => c === 'begin')).toHaveLength(2);
  expect(state.printed[0].chunks).toHaveLength(chunks);
  expect(bytesOf(state.printed[0]).equals(file.buffer)).toBe(true);
});

test('a second print works after the first, and a double tap opens one print dialog', async ({ page }) => {
  await installApp(page);
  await openApp(page, await letterPdf());
  const { dialog } = await openSaveDialog(page);
  const print = dialog.getByRole('button', { name: 'Print', exact: true });
  await print.evaluate((button: HTMLElement) => {
    button.click();
    button.click();
  });
  await expect.poll(async () => (await appState(page)).printed).toHaveLength(1);
  await expect(print).toBeEnabled();
  expect(withoutIncoming(await appState(page))).toEqual(['begin', 'write', 'print']);

  await print.click();
  await expect.poll(async () => (await appState(page)).printed).toHaveLength(2);
  const state = await appState(page);
  // Each print is a hand-over of its own, and both carry the whole document.
  expect(withoutIncoming(state)).toEqual(['begin', 'write', 'print', 'begin', 'write', 'print']);
  expect(state.discarded).toEqual([]);
  expect(bytesOf(state.printed[1]).equals(bytesOf(state.printed[0]))).toBe(true);
  expect(state.printed.map((f) => f.pages)).toEqual([3, 3]);
  expect((await readPdf(bytesOf(state.printed[1]))).pages).toHaveLength(3);
});

test('a plain browser offers no Print button', async ({ page }) => {
  await openApp(page, await letterPdf());
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Save PDF' });
  await expect(dialog.getByRole('button', { name: /^Download, / })).toBeEnabled();
  await expect(dialog.getByRole('button', { name: 'Print' })).toHaveCount(0);
});

/* ---------- The start screen, the list and the save dialog on a small phone ---------- */

type Spot = ReturnType<Page['locator']>;
/** On how many lines the words of an element stand. Icons do not count. */
const textLines = (spot: Spot) => spot.evaluate((el) => {
  const tops = new Set<number>();
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    // Words kept for screen readers only take no line.
    if (node.parentElement?.closest('.sr-only')) continue;
    range.selectNodeContents(node);
    for (const r of range.getClientRects()) if (r.width > 1) tops.add(Math.round(r.top));
  }
  return tops.size;
});
const noSidewaysScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const TILES = ['Open PDF', 'Scan', 'Images to PDF', 'Merge files'];

test('on a 360x780 phone the first screen holds the four actions and the start of the PDFs, or the button that asks for them', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await installApp(page, { filesAllowed: true, pdfs: listed(12) });
  await openApp(page);
  await expect(fileRows(page)).toHaveCount(8);
  for (const name of TILES) await expect(page.getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 });
  // Not a sliver of the list: the filter, the choice of order and whole rows, without a swipe.
  await expect(phonePdfs(page).getByRole('searchbox')).toBeInViewport({ ratio: 1 });
  for (const row of [0, 1, 2]) await expect(fileRows(page).nth(row)).toBeInViewport({ ratio: 1 });
  expect(await noSidewaysScroll(page)).toBe(true);

  // Access taken away: the short explanation and its button take the place of the list, still on the first screen.
  await phone(page, { filesAllowed: false });
  await comeBack(page);
  await expect(showButton(page)).toBeInViewport({ ratio: 1 });
  expect(await textLines(showButton(page))).toBe(1);
  const words = phonePdfs(page).locator('p').first();
  await expect(words).toHaveText('To show them, Android only offers access to all files. Redline only reads: it changes no file, and nothing leaves the phone.');
  expect(await textLines(words)).toBeLessThanOrEqual(3);

  // The same at 320 px: one line on the button, nothing sticks out.
  await page.setViewportSize({ width: 320, height: 640 });
  expect(await textLines(showButton(page))).toBe(1);
  expect((await showButton(page).boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await noSidewaysScroll(page)).toBe(true);
});

test('in a browser on a 360x780 phone a returning user sees the four actions and the drafts without a swipe', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await openApp(page, await letterPdf());
  await page.getByRole('button', { name: 'Home' }).click();
  const drafts = page.getByRole('region', { name: 'Recent drafts' });
  await expect(drafts.getByRole('listitem')).toHaveCount(1);
  for (const name of TILES) await expect(page.getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 });
  await expect(drafts.getByRole('listitem').first()).toBeInViewport({ ratio: 1 });
});

test('each start card has one line for its name and one for its hint, at 360 and at 320 px', async ({ page }) => {
  await installApp(page, { filesAllowed: true, pdfs: listed(3) });
  await openApp(page);
  for (const width of [360, 320]) {
    await page.setViewportSize({ width, height: 700 });
    const heights: number[] = [];
    for (const name of TILES) {
      const card = page.getByRole('button', { name, exact: true });
      const lines = card.locator('[data-tile-line]');
      await expect(lines).toHaveCount(2);
      // Two lines in all: no word alone on a third.
      expect(await textLines(lines.nth(0)), `${name} at ${width}`).toBe(1);
      expect(await textLines(lines.nth(1)), `hint of ${name} at ${width}`).toBe(1);
      expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      heights.push(Math.round((await card.boundingBox())!.height));
    }
    // No card is taller than what stands in it needs: all four are alike.
    expect(new Set(heights).size).toBe(1);
    expect(heights[0]).toBeGreaterThanOrEqual(44);
    expect(await noSidewaysScroll(page)).toBe(true);
  }
});

test('a row shows the folder the file is in, and a long name keeps its beginning and its ending with no gap between', async ({ page }) => {
  const deep = 'WhatsApp/Media/WhatsApp Documents';
  const long = 'Class 10 Mathematics Sample Question Paper 2026-27.pdf';
  const files: PhonePdf[] = [
    { id: 'ms-a', name: 'Aadhaar_card_scan_final_v2 (1).pdf', folder: deep, size: 1_870_000, modified: Date.now() },
    { id: 'ms-b', name: long, folder: 'Download', size: 3_690_000, modified: Date.now() - DAY_MS },
    { id: 'ms-c', name: 'ticket.pdf', folder: '', size: 2_780_000, modified: Date.now() - 2 * DAY_MS },
  ];
  await installApp(page, { filesAllowed: true, pdfs: files });
  await openApp(page);
  const rows = fileRows(page).getByRole('button');
  await expect(rows).toHaveCount(3);
  for (const width of [360, 320]) {
    await page.setViewportSize({ width, height: 700 });
    // The folder itself is what is shown; the whole way to it is kept for a screen reader and as the tooltip.
    await expect(rows.nth(0)).toContainText('WhatsApp Documents');
    await expect(rows.nth(0)).not.toContainText('WhatsApp/Media');
    await expect(rows.nth(0)).toHaveAccessibleName(new RegExp(`^Open Aadhaar_card_scan_final_v2 \\(1\\)\\.pdf, ${deep}, 1\\.87 MB, Today$`));
    await expect(rows.nth(0)).toHaveAttribute('title', `${deep}/Aadhaar_card_scan_final_v2 (1).pdf`);
    await expect(rows.nth(2)).toContainText('Phone storage');
    // Size, day, folder: one line, read from the left without a hole in it.
    await expect(rows.nth(1)).toContainText('3.69 MB · Yesterday · Download');

    // The long name: its beginning, three dots, its ending from a whole word on. Fitted by measuring, so nothing is clipped and no room is left over in the middle.
    await expect.poll(() => rows.nth(1).locator('span[dir="auto"]').first().textContent()).toMatch(/^Class 10 .*…$/);
    const name = await rows.nth(1).locator('span[dir="auto"]').first().evaluate((start) => {
      const end = start.nextElementSibling as HTMLElement;
      const range = document.createRange();
      range.selectNodeContents(start);
      return {
        end: end.textContent,
        clipped: start.scrollWidth > start.clientWidth,
        gap: end.getBoundingClientRect().left - range.getBoundingClientRect().right,
        spare: start.parentElement!.getBoundingClientRect().right - end.getBoundingClientRect().right,
      };
    });
    expect(name.end).toBe('2026-27.pdf');
    expect(name.clipped).toBe(false);
    expect(Math.abs(name.gap)).toBeLessThanOrEqual(1);
    expect(name.spare).toBeGreaterThanOrEqual(-0.5);
    // A short name is left whole.
    await expect(rows.nth(2).locator('span[dir="auto"]').first()).toHaveText('ticket.pdf');
    for (const row of await rows.all()) expect(await row.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(await noSidewaysScroll(page)).toBe(true);
  }
});

test('a long list can be put in order by name or by size, with the choice on one row with the filter', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await installApp(page, { filesAllowed: true, pdfs: listed(12) });
  await openApp(page);
  const card = phonePdfs(page);
  const order = card.getByRole('combobox', { name: 'Sort the list' });
  const names = () => fileRows(page).getByRole('button').evaluateAll((rows) => rows.map((r) => r.getAttribute('aria-label')!.replace(/^Open (.*?\.pdf),.*$/, '$1')));
  await expect(order).toHaveValue('newest');
  await expect(card).toContainText('12 files, newest first.');
  expect((await names()).slice(0, 3)).toEqual(['Paper 1.pdf', 'Paper 2.pdf', 'Paper 3.pdf']);

  // Largest first: listed() makes each file bigger than the one before.
  await order.selectOption('size');
  await expect(card).toContainText('12 files, largest first.');
  expect((await names()).slice(0, 3)).toEqual(['Paper 12.pdf', 'Paper 11.pdf', 'Statement 10.pdf']);
  // By name, with numbers in their order: 2 before 11.
  await order.selectOption('name');
  await expect(card).toContainText('12 files, by name.');
  expect(await names()).toEqual(['Paper 1.pdf', 'Paper 2.pdf', 'Paper 3.pdf', 'Paper 4.pdf', 'Paper 6.pdf', 'Paper 7.pdf', 'Paper 8.pdf', 'Paper 9.pdf']);
  // The filter keeps the chosen order.
  await card.getByRole('searchbox').fill('statement');
  expect(await names()).toEqual(['Statement 5.pdf', 'Statement 10.pdf']);
  await card.getByRole('searchbox').fill('');

  // One row, at 360 and at 320 px, each part big enough for a thumb.
  for (const width of [360, 320]) {
    await page.setViewportSize({ width, height: 780 });
    const [field, choice] = [(await card.getByRole('searchbox').boundingBox())!, (await order.boundingBox())!];
    expect(Math.abs(field.y - choice.y)).toBeLessThanOrEqual(1);
    expect(field.x + field.width).toBeLessThan(choice.x);
    expect(choice.height).toBeGreaterThanOrEqual(44);
    expect(field.width).toBeGreaterThanOrEqual(150);
    expect(await noSidewaysScroll(page)).toBe(true);
  }

  // The choice is kept over a trip into a document and back. A short list has no field and stays as it came.
  await phone(page, { pdfs: listed(3) });
  await comeBack(page);
  await expect(fileRows(page)).toHaveCount(3);
  await expect(order).toHaveCount(0);
  await expect(card).toContainText('3 files, newest first.');
});

test('the save dialog keeps the words of every button on one line at 360 and 320 px, in the app and in a browser', async ({ page, browser, baseURL }) => {
  await installApp(page);
  await openApp(page, await letterPdf());
  const { dialog, save } = await openSaveDialog(page);
  for (const width of [360, 320]) {
    await page.setViewportSize({ width, height: 700 });
    const share = dialog.getByRole('button', { name: 'Share', exact: true });
    const print = dialog.getByRole('button', { name: 'Print', exact: true });
    for (const button of [share, print, save]) {
      expect(await textLines(button)).toBe(1);
      expect(await button.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    // Share and Print side by side, Save on a row of its own below them, as wide as the two together.
    const [a, b, c] = [(await share.boundingBox())!, (await print.boundingBox())!, (await save.boundingBox())!];
    expect(Math.abs(a.y - b.y)).toBeLessThanOrEqual(1);
    expect(c.y).toBeGreaterThanOrEqual(a.y + a.height);
    expect(Math.abs(c.width - (b.x + b.width - a.x))).toBeLessThanOrEqual(1);
    expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  }

  // A browser has no app shell: its one button says "Download".
  const context = await browser.newContext({ baseURL, viewport: { width: 360, height: 700 } });
  const plain = await context.newPage();
  await openApp(plain, await letterPdf());
  await plain.getByRole('button', { name: 'Save', exact: true }).click();
  const download = plain.getByRole('dialog', { name: 'Save PDF' }).getByRole('button', { name: /^Download, / });
  await expect(download).toBeEnabled();
  for (const width of [360, 320]) {
    await plain.setViewportSize({ width, height: 700 });
    expect(await textLines(download)).toBe(1);
    expect(await download.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
  await context.close();
});

test('settings in the app speak to a phone owner and claim nothing a browser would', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await installApp(page);
  await openApp(page, await letterPdf());
  await page.getByRole('button', { name: 'Settings' }).click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  // What the mode does, in plain words, and what the phone has.
  await expect(settings).toContainText(/(Eco Mode is on: it draws fewer pages at a time and skips some effects, to save memory\.|Full is on: it draws more pages at a time, with every effect\.) This device: \d+ processor cores?, (\d+(\.\d+)? GB of memory|memory size not reported)\./);
  await expect(settings).not.toContainText(/live pages|lighter graphics|tier|readiness|Status:/i);
  // Nothing to download, install or wait for in the app.
  await expect(settings.getByRole('button', { name: /Get OCR pack|Install App|Check offline use/ })).toHaveCount(0);
  await expect(settings.getByRole('button', { name: 'Check the app' })).toBeVisible();
  // Every function is still there: the mode, the theme, and the strip of live numbers.
  await settings.getByRole('radio', { name: 'Full' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-hardware-tier', 'standard');
  await expect(settings).toContainText('Full is on: it draws more pages at a time, with every effect.');
  await settings.getByRole('radio', { name: 'Eco Mode' }).click();
  await expect(settings).toContainText('Eco Mode is on: it draws fewer pages at a time and skips some effects, to save memory.');
  await settings.getByRole('radio', { name: 'Automatic' }).click();
  await expect(page.getByTestId('memory-hud')).toHaveCount(0);
  await settings.getByText('Show memory use', { exact: true }).click();
  await expect(page.getByTestId('memory-hud')).toBeVisible();
  await settings.getByText('Show memory use', { exact: true }).click();
  await expect(page.getByTestId('memory-hud')).toHaveCount(0);
  // Each segment and switch keeps its words on one line at this width.
  for (const radio of await settings.getByRole('radio').all()) expect(await textLines(radio)).toBe(1);
  for (const button of await settings.getByRole('button').all()) expect(await textLines(button)).toBeLessThanOrEqual(1);
});
