import JSZip from 'jszip';
import { randomBytes } from 'node:crypto';
import { test as unguarded, type Page } from '@playwright/test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { drawImage, expect, letterPdf, numbered, openApp, pdf, readPdf, test, tool, type Upload } from './fixtures';

/*
 * The Android app, without Android: a stand-in for the global that the app shell injects.
 * It follows the RedlineFiles contract in memory and keeps what was "saved" and "shared" for the test to read.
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
  discarded: string[];
  released: string[];
  /** What the page asked the status bar icons to be, in order. */
  bars: string[];
  /** How many layers the page said Back can close, after each change. */
  layers: number[];
  /** How often the page asked to delete the camera app's photos. */
  capturesCleared: number;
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
  /** False: Android refuses the camera. */
  camera?: boolean;
  /** Files another app handed over before the page started. */
  incoming?: IncomingFile[];
}

interface FakeApp {
  state: AppState;
  deliver(file: IncomingFile): void;
  /** The hardware Back button. False when the page holds nothing open, so the system would leave the app. */
  back(): boolean;
}

const incoming = (file: Upload): IncomingFile => ({ name: file.name, mime: file.mimeType, base64: file.buffer.toString('base64') });

async function installApp(page: Page, setup: AppSetup = {}): Promise<void> {
  await page.addInitScript((o: AppSetup) => {
    const state: AppState = { calls: [], saved: [], shared: [], discarded: [], released: [], bars: [], layers: [], capturesCleared: 0 };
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
    const plugin: Record<string, (p: { id: string; name: string; mime: string; data: string; path: string }) => unknown> = {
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
        return {};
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
    // Calls that are not about a file stay out of `calls`, which the save and share tests compare in full.
    const shell: Record<string, (p: { count: number }) => unknown> = {
      backLayers: ({ count }) => void state.layers.push(count),
      clearCaptures: () => void state.capturesCleared++,
      cameraAllowed: () => ({ allowed: o.camera !== false }),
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
    };
    Object.assign(window, {
      __app: fake,
      Capacitor: {
        isNativePlatform: () => true,
        convertFileSrc: (path: string) => urls.get(path) ?? `/_capacitor_file_${path}`,
        nativePromise: async (name: string, method: string, options: never) => {
          if (name === 'SystemBars' && method === 'setStyle') return void state.bars.push((options as { style: string }).style);
          if (name === 'RedlineFiles' && shell[method]) return shell[method](options) ?? {};
          if (name !== 'RedlineFiles' || !plugin[method]) throw new Error(`no such call: ${name}.${method}`);
          state.calls.push(method);
          return plugin[method](options);
        },
      },
    });
  }, setup);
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
  await expect(page.getByTestId('pwa-status')).toHaveText('Offline Ready');
  await expect(page.getByLabel('Privacy')).toContainText('This app is blocked from contacting any other address.');
  await expect(page.getByRole('button', { name: 'Install App' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Settings' }).click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await expect(settings.getByText('Status: Offline Ready')).toBeVisible();
  await expect(settings.getByRole('button', { name: /Get OCR pack/ })).toHaveCount(0);
  await expect(settings.getByRole('button', { name: 'Install App' })).toHaveCount(0);
  await settings.getByRole('button', { name: 'Verify offline readiness' }).click();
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
