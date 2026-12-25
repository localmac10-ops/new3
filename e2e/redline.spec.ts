import JSZip from 'jszip';
import { readFile } from 'node:fs/promises';
import type { BrowserContext, Page, Route } from '@playwright/test';
import { PDFDocument, PDFHexString, PDFName, rgb, StandardFonts } from 'pdf-lib';
import { at, drag, drawImage, expect, imagePdf, letterPdf, numbered, openApp, readPdf, savePdf, test, tool } from './fixtures';

/* ---------- Shell: offline, storage, settings, navigation ---------- */

test('start screen shows what the app does and becomes offline ready', async ({ page }) => {
  await openApp(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Every PDF job. Nothing leaves this device.');
  await expect(page.getByTestId('pwa-status')).toContainText('Offline Ready', { timeout: 20_000 });
  // The PDF engines wait for the first document.
  const loaded = await page.evaluate(() => performance.getEntriesByType('resource').map((r) => r.name));
  expect(loaded.some((n) => n.includes('/assets/react-'))).toBe(true);
  expect(loaded.filter((n) => /pdf-render|pdf-edit|fontkit|ocr|tesseract|zip-chunk/.test(n))).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('works in airplane mode: start, open, edit, save, self-test', async ({ page, context }) => {
  await openApp(page);
  await expect(page.getByTestId('pwa-status')).toContainText('Offline Ready', { timeout: 20_000 });
  await page.reload(); // the service worker controls the page from here on
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByTestId('pwa-status')).toContainText('Offline Mode');
  await page.getByTestId('file-input').setInputFiles(await letterPdf());
  await expect(page.locator('[data-page-index="0"] canvas')).toBeVisible();
  await tool(page, 'Stamp');
  await page.getByText('Watermark', { exact: true }).click();
  const out = await readPdf(await savePdf(page));
  expect(out.pages[2].text).toContain('CONFIDENTIAL');
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Verify offline readiness' }).click();
  const results = page.getByTestId('self-test').locator('li');
  await expect(results).toHaveCount(4);
  await expect(results.nth(0)).toHaveAttribute('data-ok', 'true');
  await expect(results.nth(1)).toHaveAttribute('data-ok', 'true');
  await expect(results.nth(2)).toHaveAttribute('data-ok', 'true');
  await expect(results.nth(3)).toHaveAttribute('data-ok', 'false'); // OCR pack not downloaded: say so
  // The pack is an extra in a browser: its absence is a note under "Offline Ready", not a failed check.
  await expect(results.nth(3)).toHaveAttribute('data-optional', 'true');
  await expect(results.nth(3)).toContainText('OCR pack (optional)');
  await expect(results.nth(3)).toContainText('Everything else works offline');
  await expect(page.getByTestId('self-test').getByLabel('Failed')).toHaveCount(0);
});

test('Tab and Shift+Tab stay inside an open dialog', async ({ page }) => {
  await openApp(page);
  await page.getByRole('button', { name: 'Settings' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeFocused();
  const inside = () => dialog.evaluate((d) => d.contains(document.activeElement));
  // Backwards from the freshly opened dialog, then a full round forwards.
  await page.keyboard.press('Shift+Tab');
  expect(await inside()).toBe(true);
  const stops = await dialog.locator('button:not(:disabled),input,textarea,select,a[href]').count();
  for (let i = 0; i <= stops; i++) {
    await page.keyboard.press('Tab');
    expect(await inside()).toBe(true);
  }
});

test('settings switch the hardware tier and show live memory', async ({ page }) => {
  await openApp(page, await letterPdf());
  await page.getByRole('button', { name: 'Settings' }).click();
  const hud = page.getByTestId('memory-hud');
  await expect(hud).toHaveCount(0);
  await page.getByText('Live memory strip', { exact: true }).click();
  await page.getByRole('radio', { name: 'Full' }).click();
  await expect(hud).toContainText(/Pages[1-5]\/5/);
  await page.getByRole('radio', { name: 'Eco Mode' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-hardware-tier', 'eco');
  await expect(hud).toContainText(/Pages[12]\/2/);
  await expect(hud).toContainText('TierEco');
  await expect(hud).toContainText(/Pixels[\d.]+ MB/);
  await expect(page.getByTestId('storage')).toContainText('MB');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-hardware-tier', 'eco');
  await expect(hud).toBeVisible();
});

test('light, dark and system theme', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await openApp(page, await letterPdf());
  const html = page.locator('html');
  const bar = () => page.locator('header').first().evaluate((e) => getComputedStyle(e).backgroundColor);
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('radio', { name: 'Light' }).click();
  await expect.poll(bar).toBe('rgb(255, 255, 255)');
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#FFFFFF');
  await page.getByRole('radio', { name: 'Dark' }).click();
  await expect.poll(bar).toBe('rgb(16, 22, 35)');
  await page.getByRole('radio', { name: 'System' }).click();
  await expect(html).toHaveAttribute('data-theme', 'light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await page.reload();
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(html).toHaveAttribute('data-theme', 'light');
});

test('Home keeps documents as drafts, Settings clears them', async ({ page }) => {
  await openApp(page, await letterPdf());
  await tool(page, 'Stamp');
  await page.getByText('Watermark', { exact: true }).click();
  await page.getByRole('button', { name: 'Home' }).click();
  await expect(page.getByRole('region', { name: 'Unfinished document' })).toHaveCount(0);
  await page.getByTestId('file-input').setInputFiles(await numbered('second.pdf', ['S1']));
  await expect(page.locator('[data-page-index]')).toHaveCount(1);
  await page.getByRole('button', { name: 'Home' }).click();
  const drafts = page.getByRole('region', { name: 'Recent drafts' });
  await expect(drafts.getByRole('listitem')).toHaveCount(2);
  await page.reload();
  await drafts.getByRole('button', { name: 'Open draft agreement' }).click();
  await expect(page.locator('[data-page-index="0"] canvas')).toBeVisible();
  expect((await readPdf(await savePdf(page))).pages[0].text).toContain('CONFIDENTIAL');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Home' }).click();
  // Deleting a draft asks first, by name. It can hold hours of work.
  await drafts.getByRole('button', { name: 'Delete draft second' }).click();
  const sure = page.getByRole('dialog', { name: 'Delete this draft?' });
  await expect(sure).toContainText('second');
  await sure.getByRole('button', { name: 'Keep it' }).click();
  await expect(sure).toHaveCount(0);
  await expect(drafts.getByRole('listitem')).toHaveCount(2);
  await drafts.getByRole('button', { name: 'Delete draft second' }).click();
  await sure.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByText('Deleted the draft second.')).toBeVisible();
  await expect(drafts.getByRole('listitem')).toHaveCount(1);
  await expect(drafts.getByRole('button', { name: 'Open draft agreement' })).toBeVisible();
  await page.reload();
  await expect(drafts.getByRole('listitem')).toHaveCount(1);
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Clear drafts' }).click();
  await page.getByRole('button', { name: 'Tap again to delete' }).click();
  await expect(page.getByText('All drafts are gone.')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(drafts).toHaveCount(0);
  const left = await page.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('redline');
    const names: string[] = [];
    for await (const n of (dir as unknown as { keys(): AsyncIterable<string> }).keys()) names.push(n);
    return names;
  });
  expect(left).toEqual([]);
});

test('page thumbnails jump, follow and fold away', async ({ page, isMobile }) => {
  await openApp(page, await letterPdf());
  const rail = page.getByRole('complementary', { name: 'Page thumbnails' });
  if (isMobile) return expect(rail).toHaveCount(0);
  await expect(rail.locator('img').first()).toBeVisible();
  await rail.getByRole('button', { name: 'Go to page 3' }).click();
  await expect(page.locator('header').first()).toContainText('3 / 3');
  await expect(rail.getByRole('button', { name: 'Go to page 3' })).toHaveAttribute('aria-current', 'page');
  await rail.getByRole('button', { name: 'Hide thumbnails' }).click();
  await expect(rail.locator('img')).toHaveCount(0);
  await page.setViewportSize({ width: 1000, height: 800 });
  await expect(rail).toBeHidden();
});

test('long documents never hold more live canvases than the tier allows', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('redline_tier_override', 'eco'));
  const { PDFDocument, StandardFonts } = await import('pdf-lib');
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= 61; i++) doc.addPage([595, 842]).drawText(`Page number ${i}`, { x: 60, y: 700, size: 24, font });
  await openApp(page, { name: 'long.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await doc.save()) });
  await expect(page.getByText('Eco Mode saves memory: it draws 2 pages at a time and reads text in batches of 10.')).toBeVisible();
  let most = 0;
  for (let i = 0; i < 25; i++) {
    await page.getByTestId('viewport').evaluate((el) => el.scrollBy(0, 900));
    await page.waitForTimeout(60);
    most = Math.max(most, await page.locator('[data-page-index] canvas').count());
  }
  expect(most).toBeLessThanOrEqual(3); // two in the pool, and a third only while three pages are really in view
  await page.waitForTimeout(400);
  const seen = await page.locator('[data-page-index]').evaluateAll((els) => els.filter((e) => {
    const r = e.getBoundingClientRect();
    return r.top < innerHeight - 200 && r.bottom > 200;
  }).every((e) => e.querySelector('canvas')));
  expect(seen).toBe(true);
});

test('recovers the document after the tab is killed', async ({ page }) => {
  await openApp(page, await letterPdf());
  await tool(page, 'Stamp');
  await page.getByText('Watermark', { exact: true }).click();
  await page.waitForTimeout(1200);
  await page.reload();
  await expect(page.getByRole('region', { name: 'Unfinished document' })).toContainText('agreement');
  await page.getByRole('button', { name: 'Resume' }).click();
  await expect(page.locator('[data-page-index="0"] canvas')).toBeVisible();
  expect((await readPdf(await savePdf(page))).pages[0].text).toContain('CONFIDENTIAL');
});

test('a second tab leaves the undo copies of the first alone', async ({ page, context }) => {
  const source = await imagePdf('photo.pdf', await noisyPhoto(page));
  await openApp(page, source);
  await tool(page, 'Compress');
  await page.getByRole('region', { name: 'Compress' }).getByRole('button', { name: 'Compress', exact: true }).click();
  const result = page.getByTestId('compress-result');
  await expect(result).toContainText('% smaller', { timeout: 30_000 });
  await result.getByRole('button', { name: /^(Keep editing it|Replace the open document with it)$/ }).click();
  await expect(page.getByRole('button', { name: 'Undo' })).toBeEnabled();
  await page.waitForTimeout(1200); // the draft now names the compressed file only: the original is just an undo step
  const stored = () => page.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('redline');
    const names: string[] = [];
    for await (const n of (dir as unknown as { keys(): AsyncIterable<string> }).keys()) names.push(n);
    return names.length;
  });
  expect(await stored()).toBe(2);

  const other = await context.newPage();
  await other.goto('/');
  await other.getByTestId('file-input').setInputFiles(await numbered('second.pdf', ['S1']));
  await expect(other.locator('[data-page-index]')).toHaveCount(1);
  await other.getByRole('button', { name: 'Home' }).click();
  const drafts = other.getByRole('region', { name: 'Recent drafts' });
  // The document of the first tab is not listed here: it shows as unfinished, because that tab has it open.
  await expect(drafts.getByRole('listitem')).toHaveCount(1);
  await drafts.getByRole('button', { name: 'Delete draft second' }).click();
  await other.getByRole('dialog', { name: 'Delete this draft?' }).getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(drafts).toHaveCount(0);

  await page.bringToFront();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('button', { name: 'Redo' })).toBeEnabled();
  // Undone, the document is the file that was opened, byte for byte.
  expect(Buffer.compare(await savePdf(page), source.buffer)).toBe(0);
  await page.keyboard.press('Escape');

  // Alone again, the first tab clears up what both left behind: only its draft stays.
  await other.close();
  await expect.poll(() => page.evaluate(async () => (await navigator.locks.query()).held!.filter((l) => l.name!.startsWith('redline-tab-')).length)).toBe(1);
  await page.getByRole('button', { name: 'Home' }).click();
  await expect(page.getByRole('region', { name: 'Recent drafts' }).getByRole('listitem')).toHaveCount(1);
  await expect.poll(stored).toBe(1);
});

/** Stands in for the next release: a start page with a mark of its own, and one more file that it needs. */
async function nextRelease(context: BrowserContext) {
  const net = { offline: false, deliver: true, asked: 0 };
  const gone = (route: Route) => route.abort('internetdisconnected');
  await context.route((url) => url.pathname === '/' || url.pathname === '/index.html', async (route) => {
    if (net.offline) return gone(route);
    const res = await route.fetch();
    await route.fulfill({ response: res, body: (await res.text()).replace('<head>', '<head><meta name="release" content="next">') });
  });
  await context.route('**/asset-manifest.json', async (route) => {
    if (net.offline) return gone(route);
    const res = await route.fetch();
    const list = (await res.json()) as { assets: string[] };
    await route.fulfill({ response: res, json: { ...list, assets: [...list.assets, '/assets/next-part.js'] } });
  });
  await context.route('**/assets/next-part.js', async (route) => {
    net.asked++;
    if (!net.deliver) {
      // The connection drops in the middle of the download.
      net.offline = true;
      await context.setOffline(true);
    }
    await (net.offline ? gone(route) : route.fulfill({ contentType: 'text/javascript', body: 'export {};' }));
  });
  return net;
}

test('an update cut short leaves the stored version whole, and takes over once it is complete', async ({ page, context }) => {
  await openApp(page);
  const status = page.getByTestId('pwa-status');
  const mark = page.locator('meta[name="release"]');
  await expect(status).toContainText('Offline Ready', { timeout: 20_000 });
  await page.reload(); // the service worker controls the page from here on

  const net = await nextRelease(context);
  net.deliver = false;
  await page.reload();
  await expect(mark).toHaveCount(1); // online, the new release shows at once
  await expect.poll(() => net.asked).toBeGreaterThan(0);
  await expect.poll(() => net.offline).toBe(true);

  // Offline start: the release that is stored in full, not the one whose download broke off.
  await page.reload();
  await expect(status).toContainText('Offline Mode');
  await expect(mark).toHaveCount(0);
  await page.getByTestId('file-input').setInputFiles(await letterPdf());
  await expect(page.locator('[data-page-index="0"] canvas')).toBeVisible();
  await tool(page, 'Stamp');
  await page.getByText('Watermark', { exact: true }).click();
  expect((await readPdf(await savePdf(page))).pages[2].text).toContain('CONFIDENTIAL');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Verify offline readiness' }).click();
  await expect(page.getByTestId('self-test').locator('li').first()).toHaveAttribute('data-ok', 'true');

  // Back online the download finishes, and only then the new release is the stored one.
  net.deliver = true;
  net.offline = false;
  await context.setOffline(false);
  await page.reload();
  await expect(mark).toHaveCount(1);
  await expect(status).toContainText('Offline Ready', { timeout: 20_000 });
  net.offline = true;
  await context.setOffline(true);
  await page.reload();
  await expect(status).toContainText('Offline Mode');
  await expect(mark).toHaveCount(1);
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Verify offline readiness' }).click();
  await expect(page.getByTestId('self-test').locator('li').first()).toHaveAttribute('data-ok', 'true');
  await context.unrouteAll({ behavior: 'ignoreErrors' });
});

test('a stalled connection falls back to the stored start page within seconds', async ({ page, context }) => {
  await openApp(page);
  await expect(page.getByTestId('pwa-status')).toContainText('Offline Ready', { timeout: 20_000 });
  await page.reload();
  // The server takes the request for the start page and never answers.
  let stalled = 0;
  await context.route((url) => url.pathname === '/' || url.pathname === '/index.html', () => void stalled++);
  const before = Date.now();
  await page.reload({ timeout: 15_000 });
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Every PDF job. Nothing leaves this device.');
  expect(stalled).toBeGreaterThan(0);
  expect(Date.now() - before).toBeLessThan(8000);
  await page.getByTestId('file-input').setInputFiles(await letterPdf());
  await expect(page.locator('[data-page-index="0"] canvas')).toBeVisible();
  await context.unrouteAll({ behavior: 'ignoreErrors' });
});

test('password-protected files ask, retry and open', async ({ page }) => {
  await openApp(page);
  await page.getByTestId('file-input').setInputFiles('e2e/locked.pdf');
  const dialog = page.getByRole('dialog', { name: 'Password needed' });
  await dialog.getByLabel('Password').fill('wrong');
  await dialog.getByRole('button', { name: 'Unlock' }).click();
  await expect(dialog.getByRole('alert')).toContainText('did not work');
  await dialog.getByLabel('Password').fill('open sesame');
  await dialog.getByRole('button', { name: 'Unlock' }).click();
  await expect(page.locator('[data-page-index="0"] canvas')).toBeVisible();
  await tool(page, 'Stamp');
  await page.getByText('Page numbers', { exact: true }).click();
  expect((await readPdf(await savePdf(page))).pages[0].text).toContain('Locked statement');
});

test('Hindi text works in airplane mode before any font was used', async ({ page, context }) => {
  await openApp(page);
  await expect(page.getByTestId('pwa-status')).toContainText('Offline Ready', { timeout: 20_000 });
  await page.reload();
  await context.setOffline(true);
  await page.reload();
  await page.getByTestId('file-input').setInputFiles(await letterPdf());
  await expect(page.locator('[data-page-index="0"] canvas')).toBeVisible();
  await tool(page, 'Edit text');
  await page.getByRole('radio', { name: 'Add text' }).click();
  const p = await at(page, 0, 400, 200);
  await page.mouse.click(p.x, p.y);
  await page.getByRole('textbox', { name: 'Text' }).fill('भुगतान ₹ 500');
  await expect(page.locator('[data-object="text"]')).toContainText('भुगतान');
  const out = await readPdf(await savePdf(page));
  expect(out.pages[0].text.replace(/\s/g, '')).toMatch(/₹500/);
});

test('a phone photo with a rotation tag opens upright', async ({ page }) => {
  const wide = await drawImage(page, '<div style="padding:40px;font-size:40px">RECEIPT 4471</div>', 600, 300);
  // "Turn 90 degrees clockwise to view": what a phone held upright writes.
  const exif = [0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0];
  const tagged = Buffer.concat([wide.subarray(0, 2), Buffer.from([0xff, 0xe1, 0, exif.length + 2, ...exif]), wide.subarray(2)]);
  await openApp(page, { name: 'photo.jpg', mimeType: 'image/jpeg', buffer: tagged });
  const [, , w, h] = (await readPdf(await savePdf(page))).pages[0].view;
  expect(h).toBeGreaterThan(w * 1.9);
});

test('a picture without a rotation tag keeps its shape', async ({ page }) => {
  const wide = await drawImage(page, '<div style="padding:40px;font-size:40px">RECEIPT 4471</div>', 600, 300);
  await openApp(page, { name: 'plain.jpg', mimeType: 'image/jpeg', buffer: wide });
  const [, , w, h] = (await readPdf(await savePdf(page))).pages[0].view;
  expect(w).toBeGreaterThan(h * 1.9);
});

test('files shared from another app open', async ({ page }) => {
  await openApp(page);
  await expect(page.getByTestId('pwa-status')).toContainText('Offline Ready', { timeout: 20_000 });
  await page.reload();
  const bytes = [...(await letterPdf()).buffer];
  await page.evaluate((data) => {
    const form = Object.assign(document.createElement('form'), { method: 'POST', enctype: 'multipart/form-data', action: '/share-target' });
    const input = Object.assign(document.createElement('input'), { type: 'file', name: 'shared_files' });
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array(data)], 'shared.pdf', { type: 'application/pdf' }));
    input.files = dt.files;
    form.append(input);
    document.body.append(form);
    form.submit();
  }, bytes);
  await expect(page.locator('[data-page-index="0"] canvas')).toBeVisible();
  await expect(page).toHaveURL('/');
});

test('damaged and unsupported files get a clear message', async ({ page }) => {
  await openApp(page);
  await page.getByTestId('file-input').setInputFiles({ name: 'broken.pdf', mimeType: 'application/pdf', buffer: Buffer.from('not a pdf') });
  await expect(page.getByRole('alert')).toContainText('"broken.pdf" is not a valid PDF');
  await page.getByTestId('file-input').setInputFiles({ name: 'x.docx', mimeType: 'application/msword', buffer: Buffer.from('x') });
  await expect(page.getByText('"x.docx" cannot be opened. Redline opens PDF, JPEG, PNG and WebP files.')).toBeVisible();
});

test('the Back button closes panels instead of leaving', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'bottom sheets are mobile only');
  await openApp(page, await letterPdf());
  await tool(page, 'Redact');
  const sheet = page.getByRole('region', { name: 'Redact' });
  await expect(sheet).toHaveAttribute('data-snap', 'half');
  await sheet.getByRole('button', { name: 'Make panel bigger' }).click();
  await expect(sheet).toHaveAttribute('data-snap', 'full');
  await page.goBack();
  await expect(sheet).toHaveCount(0);
  await tool(page, 'Edit text');
  await expect(page.getByRole('region', { name: 'Edit text' })).toHaveAttribute('data-snap', 'peek');
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Edit text' })).toBeVisible();
  await expect(page.locator('[data-page-index="0"] canvas')).toBeVisible();
});

test('the tallest sheet stops under the top bar, and notices keep off its header', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'bottom sheets are mobile only');
  await openApp(page, await letterPdf());
  await tool(page, 'Redact');
  const sheet = page.getByRole('region', { name: 'Redact' });
  await sheet.getByRole('button', { name: 'Make panel bigger' }).click();
  await expect(sheet).toHaveAttribute('data-snap', 'full');
  const bar = page.locator('header').first();
  const bottomOf = async (l: typeof bar) => (await l.boundingBox())!.y + (await l.boundingBox())!.height;
  await expect.poll(async () => (await sheet.boundingBox())!.y - (await bottomOf(bar))).toBeGreaterThanOrEqual(0);
  // Every button of the top bar is the topmost thing at its own centre: nothing lies over it.
  const reachable = await bar.getByRole('button').evaluateAll((buttons) => buttons.map((b) => {
    const r = b.getBoundingClientRect();
    return `${b.getAttribute('aria-label')}: ${b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))}`;
  }));
  expect(reachable).toEqual(['Home: true', 'Undo: true', 'Redo: true', 'Settings: true', 'Save: true']);
  await page.getByRole('button', { name: 'Save', exact: true }).tap();
  await expect(page.getByRole('dialog', { name: 'Save PDF' })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // With the sheet up to the top bar, a notice goes above the dock: the sheet's title, tabs and close button stay free.
  await page.getByTestId('file-input').setInputFiles({ name: 'broken.pdf', mimeType: 'application/pdf', buffer: Buffer.from('not a pdf') });
  await page.getByRole('button', { name: 'Add to this one' }).click();
  const notice = page.getByTestId('toast');
  await expect(notice).toContainText('"broken.pdf" is not a valid PDF');
  expect((await notice.boundingBox())!.y).toBeGreaterThan(await bottomOf(sheet.getByRole('button', { name: 'Close panel' })));
  expect(await bottomOf(notice)).toBeLessThanOrEqual((await page.getByRole('navigation', { name: 'Tools' }).boundingBox())!.y);
  // A tap anywhere on it puts it away.
  await notice.tap();
  await expect(notice).toHaveCount(0);
});

test('notices never pile up: two at most, and a repeat is counted instead of shown again', async ({ page }) => {
  await openApp(page);
  const broken = (name: string) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from('not a pdf') });
  const notices = page.getByTestId('toast');
  for (const name of ['one.pdf', 'two.pdf', 'three.pdf']) {
    await page.getByTestId('file-input').setInputFiles(broken(name));
    await expect(notices.last()).toContainText(`"${name}" is not a valid PDF`);
  }
  await expect(notices).toHaveCount(2);
  await expect(notices.first()).toContainText('"two.pdf"');
  await page.getByTestId('file-input').setInputFiles(broken('three.pdf'));
  await expect(notices.last().getByTestId('toast-count')).toHaveText('×2');
  await expect(notices).toHaveCount(2);
  // Several files at once: the message says which one is bad.
  await page.getByTestId('file-input').setInputFiles([await letterPdf(), broken('fourth.pdf')]);
  await expect(notices.last()).toContainText('"fourth.pdf" is not a valid PDF');
  await expect(notices).toHaveCount(2);
  await notices.last().getByRole('button', { name: 'Dismiss' }).click();
  await notices.last().getByRole('button', { name: 'Dismiss' }).click();
  await expect(notices).toHaveCount(0);
});

test('the page counter names the page seen above the sheet', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'bottom sheets are mobile only');
  await openApp(page, await letterPdf());
  await tool(page, 'Redact');
  const sheet = page.locator('[data-snap="half"]');
  await expect(sheet).toBeVisible();
  const view = page.getByTestId('viewport');
  const seen = (index: number) => page.evaluate(([i]) => {
    const band = { top: document.querySelector('[data-testid="viewport"]')!.getBoundingClientRect().top, bottom: document.querySelector('[data-snap]')!.getBoundingClientRect().top };
    const r = document.querySelector(`[data-page-index="${i}"]`)!.getBoundingClientRect();
    return Math.max(0, Math.min(r.bottom, band.bottom) - Math.max(r.top, band.top)) / (band.bottom - band.top);
  }, [index]);
  // Page 1 fills everything above the sheet, though its lower edge is already above the middle of the screen.
  await view.evaluate((el) => el.scrollTo(0, 190));
  expect(await seen(0)).toBeGreaterThan(0.95);
  expect((await page.locator('[data-page-index="0"]').boundingBox())!.y + (await page.locator('[data-page-index="0"]').boundingBox())!.height).toBeLessThan(812 / 2);
  await expect(page.getByLabel('Page 1 of 3')).toBeVisible();
  await page.waitForTimeout(300);
  await expect(page.getByLabel('Page 1 of 3')).toBeVisible();
  // Further down page 2 takes over.
  await view.evaluate((el) => el.scrollTo(0, 420));
  expect(await seen(1)).toBeGreaterThan(await seen(0));
  await expect(page.getByLabel('Page 2 of 3')).toBeVisible();
  // Closing the sheet shows more of page 1 again than of page 2, without any scrolling.
  await view.evaluate((el) => el.scrollTo(0, 300));
  await expect(page.getByLabel('Page 1 of 3')).toBeVisible();
  await sheet.getByRole('button', { name: 'Close panel' }).click();
  await expect(page.getByLabel('Page 2 of 3')).toBeVisible();
});

test('a phone held sideways keeps the page beside every tool panel', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phones only');
  await page.setViewportSize({ width: 812, height: 375 });
  await openApp(page, await letterPdf());
  const nav = page.getByRole('navigation', { name: 'Tools' });
  const panel = page.locator('[data-sheet]');
  const inside = async (l: ReturnType<typeof page.locator>) => {
    const b = (await l.boundingBox())!;
    return b.x >= 0 && b.y >= 0 && b.x + b.width <= 812 && b.y + b.height <= 375;
  };
  const tabs: Record<string, string[]> = { Pages: ['Pages', 'Stamp'], Edit: ['Edit text', 'Mark up'], Sign: ['Sign', 'Forms'], Redact: ['Redact'], OCR: ['OCR'], Compress: ['Compress'] };
  for (const [slot, names] of Object.entries(tabs)) {
    await nav.getByRole('button', { name: slot, exact: true }).tap();
    for (const name of names) {
      if (names.length > 1) await panel.getByRole('button', { name, exact: true }).tap();
      await expect(page.getByRole('region', { name, exact: true })).toHaveAttribute('data-sheet', 'side');
      // The page (or the page grid) keeps at least 40% of the screen's width, at the full height under the top bar.
      const stage = (await page.locator('[data-testid="viewport"], [data-testid="organize-grid"]').boundingBox())!;
      expect(stage.width, name).toBeGreaterThanOrEqual(812 * 0.4);
      expect(stage.height, name).toBeGreaterThanOrEqual(375 * 0.8);
      expect(await inside(panel), name).toBe(true);
      // The panel is wide enough for its controls: nothing sticks out sideways.
      expect(await panel.evaluate((el) => el.lastElementChild!.scrollWidth <= el.lastElementChild!.clientWidth), name).toBe(true);
      if (name !== 'Pages') await expect(page.locator('[data-page-index="0"] canvas')).toBeVisible();
    }
  }
  // The signature pad and its buttons fit without scrolling.
  await nav.getByRole('button', { name: 'Sign', exact: true }).tap();
  await panel.getByRole('button', { name: 'Sign', exact: true }).tap();
  const pad = page.getByTestId('signature-pad');
  expect(await inside(pad)).toBe(true);
  const box = (await pad.boundingBox())!;
  await drag(page, { x: box.x + 30, y: box.y + 90 }, { x: box.x + 200, y: box.y + 60 });
  const use = page.getByRole('button', { name: 'Use signature' });
  expect(await inside(use)).toBe(true);
  await use.tap();
  await expect(page.getByRole('button', { name: 'Use Signature 1' })).toBeVisible();
  // The page beside the panel takes the signature.
  const spot = await at(page, 0, 300, 180);
  await page.mouse.click(spot.x, spot.y);
  await expect(page.locator('[data-object="signature"]')).toHaveCount(1);
  // The dock is a rail at the side, with buttons big enough for a thumb.
  for (const b of await nav.getByRole('button').all()) {
    const r = (await b.boundingBox())!;
    expect(Math.min(r.width, r.height)).toBeGreaterThanOrEqual(44);
    expect(r.x + r.width).toBeLessThanOrEqual(80);
  }
  // Back closes the panel here too, and turning the phone upright brings the sheet back with what was open.
  await page.goBack();
  await expect(panel).toHaveCount(0);
  await nav.getByRole('button', { name: 'Redact', exact: true }).tap();
  await page.getByPlaceholder('Name, number, phrase').fill('Asha');
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(page.getByRole('region', { name: 'Redact' })).toHaveAttribute('data-snap', 'half');
  await expect(page.getByPlaceholder('Name, number, phrase')).toHaveValue('Asha');
});

test('the sheet makes room when the keyboard shrinks the screen', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'on-screen keyboards only');
  await openApp(page, await letterPdf());
  await tool(page, 'Edit text');
  const p = await at(page, 0, 150, 75);
  await expect(page.locator('[data-page-index="0"] [data-line]').first()).toBeAttached();
  await page.touchscreen.tap(p.x, p.y);
  const box = page.getByRole('textbox', { name: 'Text' });
  await expect(box).toHaveValue('Rental agreement');
  const sheet = page.locator('[data-snap]');
  await sheet.getByRole('button', { name: 'Make panel bigger' }).click();
  await box.focus();
  // What the Android app does: the whole page shrinks to what the keyboard leaves.
  await page.setViewportSize({ width: 375, height: 480 });
  const line = page.locator('[data-object-id]');
  const free = async () => {
    const [l, s, bar] = [(await line.boundingBox())!, (await sheet.boundingBox())!, (await page.locator('header').first().boundingBox())!];
    return l.y >= bar.y + bar.height && l.y + l.height <= s.y;
  };
  await expect.poll(free).toBe(true);
  // The field being typed in is in view as well, and typing shows on the page above the sheet.
  const field = (await box.boundingBox())!;
  expect(field.y).toBeGreaterThan((await sheet.boundingBox())!.y);
  expect(field.y + 40).toBeLessThan((await page.getByRole('navigation', { name: 'Tools' }).boundingBox())!.y);
  await box.fill('Rental agreement 2027');
  await expect(line).toContainText('2027');
  expect(await free()).toBe(true);
  // The keyboard goes away: the sheet gets its height back.
  await box.blur();
  await page.setViewportSize({ width: 375, height: 812 });
  await expect.poll(async () => (await sheet.boundingBox())!.height).toBeGreaterThan(500);
});

test('the zoom buttons are big enough for a finger', async ({ page }) => {
  await openApp(page, await letterPdf());
  const buttons = page.getByRole('group', { name: 'Zoom' }).getByRole('button');
  await expect(buttons).toHaveCount(3);
  for (const b of await buttons.all()) {
    const box = (await b.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
});

test('unlocking keeps form answers, title and author', async ({ page }) => {
  await openApp(page);
  await page.getByTestId('file-input').setInputFiles('e2e/locked-form.pdf');
  const dialog = page.getByRole('dialog', { name: 'Password needed' });
  await dialog.getByLabel('Password').fill('open sesame');
  await dialog.getByRole('button', { name: 'Unlock' }).click();
  await expect(page.locator('[data-page-index="0"] canvas')).toBeVisible();
  const { PDFDocument } = await import('pdf-lib');
  const out = await PDFDocument.load(await savePdf(page));
  expect([out.getPageCount(), out.getTitle(), out.getAuthor()]).toEqual([1, 'Lease', 'Asha']);
  expect(out.getForm().getTextField('tenant').getText()).toBe('Rohan');
  expect(out.getForm().getCheckBox('agree').isChecked()).toBe(true);
});

/* ---------- Editing on the page ---------- */

test('rewrites a line in Hindi, then undo and redo', async ({ page }) => {
  await openApp(page, await letterPdf());
  await tool(page, 'Edit text');
  const p = await at(page, 0, 150, 142);
  await expect(page.locator('[data-page-index="0"] [data-line]').first()).toBeAttached();
  await page.mouse.click(p.x, p.y);
  const box = page.getByRole('textbox', { name: 'Text' });
  await expect(box).toHaveValue(/^Between Asha Verma/);
  // The font shaper is large, so it waits for text that needs it.
  const shaper = () => page.evaluate(() => performance.getEntriesByType('resource').some((r) => r.name.includes('fontkit-chunk')));
  expect(await shaper()).toBe(false);
  await box.fill('किरायेदार आशा वर्मा, पुणे');
  await expect.poll(shaper).toBe(true);
  await expect(page.locator('[data-object="text"]')).toContainText('किरायेदार');
  await page.getByRole('button', { name: 'Undo' }).click();
  await page.getByRole('button', { name: 'Redo' }).click();
  const out = await readPdf(await savePdf(page));
  expect(out.pages[0].text.replace(/\s/g, '')).toMatch(/आशा/);
});

/** The real name of the font a piece of text is set in, read from a saved file with pdf.js. */
async function fontOf(bytes: Uint8Array, text: string): Promise<string> {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0, fontExtraProperties: true });
  const first = await (await task.promise).getPage(1);
  await first.getOperatorList(); // fonts are only loaded for drawing
  const item = (await first.getTextContent()).items.find((t) => 'str' in t && t.str.includes(text));
  const name = item && 'fontName' in item ? (first.commonObjs.get(item.fontName) as { name?: string }).name : undefined;
  await task.destroy();
  return name ?? 'not found';
}

test('editing a bold heading starts bold, saves a bold face and says what its button removes', async ({ page }) => {
  await openApp(page, await letterPdf());
  await tool(page, 'Edit text');
  await expect(page.locator('[data-page-index="0"] [data-line]').first()).toBeAttached();
  const heading = await at(page, 0, 150, 72);
  await page.mouse.click(heading.x, heading.y);
  const box = page.getByRole('textbox', { name: 'Text' });
  await expect(box).toHaveValue('Rental agreement');
  // The editor starts from the style the line has in the file, not from regular.
  await expect(page.getByRole('button', { name: 'Bold' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Italic' })).toHaveAttribute('aria-pressed', 'false');
  await box.fill('Lease agreement');
  await expect(page.locator('[data-object="text"]')).toContainText('Lease agreement');
  // Under an edited line the button takes the edit away, not the line, and says so.
  const discard = page.getByRole('button', { name: 'Discard this edit, keep the original line' });
  await expect(discard).toBeVisible();
  await expect(page.getByRole('button', { name: 'Delete', exact: true })).toHaveCount(0);
  expect(await fontOf(await savePdf(page), 'Lease agreement')).toMatch(/Bold/);
  await discard.click();
  await expect(page.locator('[data-object="text"]')).toHaveCount(0);

  // A regular line still starts regular, and is saved regular.
  const body = await at(page, 0, 150, 142);
  await page.mouse.click(body.x, body.y);
  await expect(box).toHaveValue(/^Between Asha Verma/);
  await expect(page.getByRole('button', { name: 'Bold' })).toHaveAttribute('aria-pressed', 'false');
  await box.fill('Between two people, signed in Pune.');
  await expect(page.locator('[data-object="text"]')).toContainText('Between two people');
  expect(await fontOf(await savePdf(page), 'Between two people')).not.toMatch(/Bold|Oblique|Italic/);
});

test('adds new text that wraps', async ({ page }) => {
  await openApp(page, await letterPdf());
  await tool(page, 'Edit text');
  await page.getByRole('radio', { name: 'Add text' }).click();
  const p = await at(page, 0, 400, 200);
  await page.mouse.click(p.x, p.y);
  await page.getByRole('textbox', { name: 'Text' }).fill('Received with thanks on Monday morning by the front desk');
  await expect(page.locator('[data-object="text"]')).toContainText('front desk');
  const block = page.locator('[data-object="text"] rect').first(); // without the selection handles
  const tall = (await block.boundingBox())!.height;
  await page.getByRole('slider', { name: /^Line spacing/ }).fill('2');
  await expect.poll(async () => (await block.boundingBox())!.height).toBeGreaterThan(tall * 1.4);
  await page.getByLabel('Font').selectOption('Noto Sans');
  await expect(page.getByRole('button', { name: 'Bold' })).toBeDisabled();
  expect((await readPdf(await savePdf(page))).pages[0].text.replace(/\s+/g, ' ')).toContain('Received with thanks');
});

test('highlights, draws and leaves a note as standard annotations', async ({ page }) => {
  await openApp(page, await letterPdf());
  await tool(page, 'Mark up');
  await page.getByRole('slider', { name: /^Opacity/ }).fill('0.5');
  await drag(page, await at(page, 0, 65, 140), await at(page, 0, 250, 166));
  await expect(page.locator('[data-object="highlight"]')).toHaveCount(1);
  await page.getByRole('radio', { name: 'Pen' }).click();
  await drag(page, await at(page, 0, 300, 60), await at(page, 0, 420, 110));
  await expect(page.locator('[data-object="ink"]')).toHaveCount(1);
  await page.getByRole('radio', { name: 'Move' }).click();
  const ink = page.locator('[data-object="ink"] path').first(); // without the selection handles
  const from = (await ink.boundingBox())!;
  await drag(page, await at(page, 0, 360, 85), await at(page, 0, 360, 115));
  expect((await ink.boundingBox())!.y).toBeGreaterThan(from.y + 10);
  await page.getByRole('radio', { name: 'Note' }).click();
  const n = await at(page, 0, 500, 100);
  await page.mouse.click(n.x, n.y);
  await page.getByRole('textbox', { name: 'Note' }).fill('Check this clause');
  const out = await readPdf(await savePdf(page));
  const kinds = out.pages[0].annotations.filter((a) => a.subtype !== 'Widget');
  expect(kinds.map((a) => a.subtype).sort()).toEqual(['Highlight', 'Ink', 'Text']);
  expect(kinds.find((a) => a.subtype === 'Text')?.contentsObj.str).toBe('Check this clause');
});

test('a placed note and the bin of a saved signature are big enough for a finger', async ({ page }) => {
  await openApp(page, await letterPdf());
  await tool(page, 'Mark up');
  await page.getByRole('radio', { name: 'Note' }).click();
  const spot = await at(page, 0, 300, 180);
  await page.mouse.click(spot.x, spot.y);
  await page.getByRole('textbox', { name: 'Note' }).fill('Check the PAN number.');
  const hit = (await page.locator('[data-object="note"] [data-hit="note"]').boundingBox())!;
  expect(Math.min(hit.width, hit.height)).toBeGreaterThanOrEqual(44);
  // A tap that misses the small icon but lands in that area picks the note up again.
  await page.getByRole('radio', { name: 'Move' }).click();
  const off = await at(page, 0, 440, 400);
  await page.mouse.click(off.x, off.y);
  await expect(page.getByRole('textbox', { name: 'Note' })).toHaveCount(0);
  await page.mouse.click(spot.x + 17, spot.y - 17);
  await expect(page.getByRole('textbox', { name: 'Note' })).toHaveValue('Check the PAN number.');

  await tool(page, 'Sign');
  const pad = (await page.getByTestId('signature-pad').boundingBox())!;
  await drag(page, { x: pad.x + pad.width * 0.2, y: pad.y + 110 }, { x: pad.x + pad.width * 0.6, y: pad.y + 40 });
  await page.getByRole('button', { name: 'Use signature' }).click();
  const bin = page.getByRole('button', { name: /^Delete Signature/ });
  await bin.scrollIntoViewIfNeeded();
  const size = (await bin.boundingBox())!;
  expect(size.width).toBeGreaterThanOrEqual(44);
  expect(size.height).toBeGreaterThanOrEqual(44);
  await bin.click();
  await expect(bin).toHaveCount(0);
});

test('signs by drawing, moves the signature and keeps it for next time', async ({ page }) => {
  await openApp(page, await letterPdf());
  await tool(page, 'Sign');
  const pad = await page.getByTestId('signature-pad').boundingBox();
  if (!pad) throw new Error('no pad');
  for (const [a, b] of [[0.2, 0.4], [0.45, 0.7]]) await drag(page, { x: pad.x + pad.width * a, y: pad.y + 110 }, { x: pad.x + pad.width * b, y: pad.y + 40 });
  await page.getByRole('button', { name: 'Use signature' }).click();
  const p = await at(page, 0, 300, 180);
  await page.mouse.click(p.x, p.y);
  const sig = page.locator('[data-object="signature"]');
  await expect(sig).toHaveCount(1);
  const before = await sig.boundingBox();
  await drag(page, p, { x: p.x - 60, y: p.y + 20 });
  const after = await sig.boundingBox();
  expect((after?.x ?? 0) - (before?.x ?? 0)).toBeLessThan(-40);

  // The placed copy changes on its own, the saved one keeps its look and gets a name.
  await page.getByRole('slider', { name: /^Bolder strokes/ }).fill('2');
  await expect(sig.locator('path').first()).toHaveAttribute('stroke', '#111827');
  await page.getByRole('textbox', { name: 'Signature name' }).fill('Work');
  await expect(page.getByRole('button', { name: 'Use Work' })).toHaveCount(1);
  expect((await savePdf(page)).length).toBeGreaterThan(1000);
  // Closing the dialog goes back one history entry. A reload before that ends would be cancelled by the browser.
  await expect.poll(() => page.evaluate(() => Boolean(history.state?.redlineLayer) === Boolean(document.querySelector('[data-snap]')))).toBe(true);
  await page.reload();
  await page.getByTestId('file-input').setInputFiles(await letterPdf());
  await expect(page.locator('[data-page-index="0"] canvas')).toBeVisible();
  await tool(page, 'Sign');
  await expect(page.getByRole('button', { name: 'Use Work' })).toHaveCount(1);
});

test('keeps up to five signatures and never drops a saved one', async ({ page }) => {
  await openApp(page, await letterPdf());
  await tool(page, 'Sign');
  const saved = page.getByRole('button', { name: /^Use Signature \d$/ });
  const sign = async () => {
    const pad = (await page.getByTestId('signature-pad').boundingBox())!;
    await drag(page, { x: pad.x + 60, y: pad.y + 100 }, { x: pad.x + 200, y: pad.y + 40 });
    await page.getByRole('button', { name: 'Use signature', exact: true }).click();
  };
  for (let n = 1; n <= 5; n++) {
    await sign();
    await expect(saved).toHaveCount(n);
  }
  await sign();
  await expect(page.getByText('It is not kept for next time, because 5 signatures are saved already.')).toBeVisible();
  await expect(saved).toHaveCount(5);
  // It can still be placed once.
  const p = await at(page, 0, 300, 180);
  await page.mouse.click(p.x, p.y);
  await expect(page.locator('[data-object="signature"]')).toHaveCount(1);
});

test('cuts a signature out of a photo', async ({ page }) => {
  const photo = await drawImage(page, '<body style="background:#cfcac0"><svg width="600" height="300"><path d="M80 200C140 40 180 60 190 200S260 60 300 180 420 90 520 140" fill="none" stroke="#1c2a5a" stroke-width="7"/></svg>', 600, 300);
  await openApp(page, await letterPdf());
  await tool(page, 'Sign');
  await page.getByLabel('Signature photo').setInputFiles({ name: 'sig.jpg', mimeType: 'image/jpeg', buffer: photo });
  await expect(page.getByRole('button', { name: 'Use Signature 1' })).toHaveCount(1);
  const p = await at(page, 0, 300, 180);
  await page.mouse.click(p.x, p.y);
  await expect(page.locator('[data-object="image"]')).toHaveCount(1);
});

test('fills existing fields, adds a new one and flattens', async ({ page }) => {
  await openApp(page, await letterPdf());
  const form = page.locator('[data-page-index="0"]').getByTestId('form-layer');
  await form.locator('input[type="text"], textarea').fill('Asha Verma');
  await form.locator('input[type="checkbox"]').check();
  await form.locator('select').selectOption('Mumbai');
  await tool(page, 'Forms');
  await page.getByRole('radio', { name: 'Text' }).click();
  await drag(page, await at(page, 0, 330, 130), await at(page, 0, 520, 155));
  await page.getByRole('textbox', { name: 'Field name' }).fill('landlord');
  await page.getByRole('textbox', { name: 'Value' }).fill('Rohan Mehta');
  await page.getByText('Required', { exact: true }).click();
  await page.getByRole('radio', { name: 'Date' }).click();
  await drag(page, await at(page, 0, 330, 170), await at(page, 0, 450, 195));
  await page.getByRole('textbox', { name: 'Field name' }).fill('start');
  await page.getByLabel('Value').fill('2026-02-07');
  const saved = await savePdf(page);
  const live = (await readPdf(saved)).pages[0].annotations.filter((a) => a.subtype === 'Widget');
  expect(Object.fromEntries(live.map((a) => [a.fieldName, String(a.fieldValue)]))).toEqual({ tenant: 'Asha Verma', agree: 'Yes', city: 'Mumbai', landlord: 'Rohan Mehta', start: '07/02/2026' });
  expect(live.filter((a) => a.required).map((a) => a.fieldName)).toEqual(['landlord']);
  const flat = (await readPdf(await savePdf(page, ['Flatten']))).pages[0];
  expect(flat.annotations.filter((a) => a.subtype === 'Widget')).toHaveLength(0);
  for (const t of ['Mumbai', 'Rohan Mehta', '07/02/2026']) expect(flat.text).toContain(t);

  // Opened again, the new date field takes a date.
  await page.getByTestId('file-input').setInputFiles({ name: 'filled.pdf', mimeType: 'application/pdf', buffer: saved });
  await page.getByRole('button', { name: 'Open instead' }).click();
  await expect(form.locator('input[type="date"]')).toHaveValue('2026-02-07');
});

test('the save dialog asks about form fields only when the document has some', async ({ page }) => {
  await openApp(page, await numbered('plain.pdf', ['P1']));
  const dialog = page.getByRole('dialog', { name: 'Save PDF' });
  const choice = dialog.getByRole('radiogroup', { name: 'Form fields' });
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog.getByRole('button', { name: /^Download, / })).toBeEnabled();
  await expect(dialog.getByText('Remove metadata')).toBeVisible();
  await expect(choice).toHaveCount(0);
  await expect(dialog.getByText(/Flatten|Keep fillable|Form fields/)).toHaveCount(0);
  await page.keyboard.press('Escape');

  // A field added here counts as much as one the file came with.
  await tool(page, 'Forms');
  await page.getByRole('radio', { name: 'Text' }).click();
  await drag(page, await at(page, 0, 100, 100), await at(page, 0, 300, 125));
  await page.getByRole('textbox', { name: 'Field name' }).fill('landlord');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(choice.getByRole('radio')).toHaveText(['Keep fillable', 'Flatten']);
  await page.keyboard.press('Escape');

  await page.getByTestId('file-input').setInputFiles(await letterPdf());
  await page.getByRole('button', { name: 'Open instead' }).click();
  await expect(page.locator('[data-page-index="0"]').getByTestId('form-layer').locator('select')).toBeVisible();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(choice.getByRole('radio')).toHaveText(['Keep fillable', 'Flatten']);
});

test('stamps watermark and page numbers', async ({ page }) => {
  await openApp(page, await letterPdf());
  await tool(page, 'Stamp');
  await page.getByText('Watermark', { exact: true }).click();
  await page.getByRole('textbox', { name: 'Watermark text' }).fill('DRAFT ₹');
  await page.getByLabel('Page numbers').selectOption('Bottom right');
  await page.getByRole('radio', { name: 'Page 1 of 9' }).click();
  await page.getByText('Skip the first page').click();
  const { pages, info } = await readPdf(await savePdf(page, ['Remove metadata']));
  expect(pages[0].text).toContain('DRAFT ₹');
  expect(pages[0].text).not.toContain('Page 1');
  expect(pages[2].text).toContain('Page 2 of 2');
  expect(info.Author).toBeUndefined();
});

test('edits land where they are seen on a rotated page', async ({ page }) => {
  await openApp(page, await letterPdf());
  await tool(page, 'Pages');
  await page.getByRole('button', { name: 'Select page 1', exact: true }).click();
  await page.getByRole('button', { name: 'Rotate' }).click();
  await tool(page, 'Edit text');
  await expect(page.locator('[data-page-index="0"] [data-line]').first()).toBeAttached();
  // The page now lies on its side: a line 142 pt from the top is 142 pt from the right edge.
  const p = await at(page, 0, 842 - 138, 150, 842);
  await page.mouse.click(p.x, p.y);
  const box = page.getByRole('textbox', { name: 'Text' });
  await expect(box).toHaveValue(/^Between Asha Verma/);
  await box.fill('Signed in Mumbai');
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await getDocument({ data: new Uint8Array(await savePdf(page)), verbosity: 0 }).promise;
  const first = await doc.getPage(1);
  expect(first.rotate).toBe(90);
  const item = (await first.getTextContent()).items.find((t) => 'str' in t && t.str.includes('Mumbai'));
  if (!item || !('str' in item)) throw new Error('replacement text missing');
  expect(Math.abs(item.transform[4] - 60)).toBeLessThan(3);
  expect(Math.abs(item.transform[5] - 700)).toBeLessThan(3);
  await doc.loadingTask.destroy();
});

test('double tap zooms to the spot and back, only while reading', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'touch only');
  await openApp(page, await letterPdf());
  const frame = page.locator('[data-page-index="0"]');
  const width = async () => (await frame.boundingBox())?.width ?? 0;
  const before = await width();
  const twice = async () => {
    await page.touchscreen.tap(120, 220);
    await page.touchscreen.tap(120, 220);
  };
  await twice();
  await expect.poll(async () => (await width()) / before).toBeCloseTo(2.5, 1);
  await page.waitForTimeout(400);
  await twice();
  await expect.poll(async () => (await width()) / before).toBeCloseTo(1, 1);
  await page.getByRole('button', { name: 'Zoom in' }).tap();
  await expect.poll(async () => (await width()) / before).toBeCloseTo(1.25, 1);
  await tool(page, 'Mark up');
  const zoomed = await width();
  await twice();
  await page.waitForTimeout(200);
  expect(await width()).toBeCloseTo(zoomed, 0);
});

test('pinch zooms the page and keeps it sharp', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'touch only');
  await openApp(page, await letterPdf());
  const frame = page.locator('[data-page-index="0"]');
  const before = (await frame.boundingBox())?.width ?? 0;
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', gap: number) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: gap ? [{ x: 187 - gap, y: 300, id: 0 }, { x: 187 + gap, y: 300, id: 1 }] : [] });
  await touch('touchStart', 40);
  for (let g = 45; g <= 80; g += 5) await touch('touchMove', g);
  await touch('touchEnd', 0);
  await expect.poll(async () => ((await frame.boundingBox())?.width ?? 0) / before).toBeGreaterThan(1.6);
  await expect.poll(() => frame.locator('canvas').evaluate((c: HTMLCanvasElement) => c.width / c.getBoundingClientRect().width)).toBeGreaterThan(1.2);
});

test('a second finger drops the stroke or drag and moves the page instead', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'touch only');
  await openApp(page, await letterPdf());
  await tool(page, 'Redact');
  const view = page.getByTestId('viewport');
  const top = () => view.evaluate((el) => el.scrollTop);
  const marks = page.locator('[data-object="redact"]');
  const draft = page.getByTestId('overlay-0').locator('rect.stroke-red-line');
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', ...fingers: [number, number][]) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: fingers.map(([x, y], id) => ({ x, y, id })) });
  /** One finger draws from `from`, a second one joins, both move up by 150, then lift one after the other. */
  const slip = async ([x, y]: [number, number]) => {
    await touch('touchStart', [x, y]);
    await touch('touchMove', [x + 30, y + 20]);
    await touch('touchMove', [x + 60, y + 30]);
    return async () => {
      const a: [number, number] = [x + 60, y + 30];
      await touch('touchStart', a, [x + 160, y + 30]);
      for (let d = 30; d <= 150; d += 30) await touch('touchMove', [a[0], a[1] - d], [x + 160, y + 30 - d]);
      await touch('touchEnd', [a[0], a[1] - 150]);
      await touch('touchMove', [a[0] + 40, a[1] - 100]);
      await touch('touchEnd');
    };
  };
  const join = await slip([100, 250]);
  await expect(draft).toHaveCount(1);
  await join();
  await expect(draft).toHaveCount(0);
  await expect.poll(top).toBeGreaterThan(130);
  expect(await top()).toBeLessThan(170);
  await expect(marks).toHaveCount(0);
  await expect(page.getByText('100%')).toBeVisible();

  // The same for a mark that is being moved.
  await view.evaluate((el) => el.scrollTo(0, 0));
  await drag(page, await at(page, 0, 150, 260), await at(page, 0, 300, 300));
  await expect(marks).toHaveCount(1);
  const place = () => marks.first().getAttribute('transform');
  const before = await place();
  const { x, y } = await at(page, 0, 200, 280);
  const joinDrag = await slip([x, y]);
  await expect.poll(place).not.toBe(before);
  await joinDrag();
  await expect.poll(place).toBe(before);
  await expect.poll(top).toBeGreaterThan(130);
  // One finger draws again afterwards.
  await view.evaluate((el) => el.scrollTo(0, 0));
  await (async () => {
    await touch('touchStart', [100, 150]);
    await touch('touchMove', [160, 170]);
    await touch('touchMove', [200, 180]);
    await touch('touchEnd');
  })();
  await expect(marks).toHaveCount(2);
});

test('the field being filled stays visible above the keyboard', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'on-screen keyboards only');
  await openApp(page, await letterPdf());
  await tool(page, 'Forms');
  const field = page.locator('[data-page-index="0"]').getByRole('textbox', { name: 'tenant' });
  const sheet = page.locator('[data-snap]');
  const gap = async () => (await sheet.boundingBox())!.y - ((await field.boundingBox())!.y + (await field.boundingBox())!.height);
  await page.waitForTimeout(350); // the sheet slides in
  await field.focus();
  // What iOS does: the page keeps its size, only the visual viewport shrinks.
  await page.evaluate(() => {
    Object.defineProperty(visualViewport!, 'height', { value: innerHeight - 320, configurable: true });
    visualViewport!.dispatchEvent(new Event('resize'));
  });
  await expect.poll(async () => Math.round((await sheet.boundingBox())!.y + (await sheet.boundingBox())!.height)).toBe(812 - 320);
  await expect.poll(gap).toBeGreaterThanOrEqual(10);
  expect((await field.boundingBox())!.y).toBeGreaterThan((await page.getByTestId('viewport').boundingBox())!.y);
  await field.fill('Asha Verma');
  await expect(field).toHaveValue('Asha Verma');
  await page.evaluate(() => {
    delete (visualViewport as unknown as Record<string, unknown>).height;
    visualViewport!.dispatchEvent(new Event('resize'));
  });
  await expect.poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue('--kb'))).toBe('0px');
});

test('leads from a page without text to OCR', async ({ page }) => {
  const scan = await drawImage(page, '<h1 style="padding:60px">Scanned letter</h1>', 500, 700);
  await openApp(page, await letterPdf());
  const banner = page.getByTestId('scan-banner');
  await tool(page, 'Redact');
  await expect(page.getByRole('button', { name: 'PAN (India)' })).toBeVisible();
  await expect(banner).toHaveCount(0);
  await page.getByTestId('file-input').setInputFiles(await imagePdf('scan.pdf', scan));
  await page.getByRole('button', { name: 'Open instead' }).click();
  await expect(banner).toContainText('no readable text');
  await tool(page, 'Edit text');
  await expect(banner).toBeVisible();
  await page.getByRole('radio', { name: 'Add text' }).click();
  await expect(banner).toHaveCount(0);
  await page.getByRole('radio', { name: 'Edit a line' }).click();
  await banner.getByRole('button', { name: 'Run OCR' }).click();
  await expect(page.getByRole('button', { name: 'Recognise text' })).toBeVisible();
  await expect(banner).toHaveCount(0);
});

test('downloads the file when the system refuses to share it', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'canShare', { value: () => true });
    Object.defineProperty(navigator, 'share', { value: async () => { throw new DOMException('Permission denied', 'NotAllowedError'); } });
  });
  await openApp(page, await letterPdf());
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Share' }).click()]);
  expect(dl.suggestedFilename()).toBe('agreement.pdf');
  expect((await readPdf(await readFile(await dl.path()))).pages).toHaveLength(3);
  await expect(page.getByText('Sharing did not work here, so the file was downloaded instead.')).toBeVisible();
});

/* ---------- Pages ---------- */

const labels = async (bytes: Buffer) => (await readPdf(bytes)).pages.map((p) => p.text.trim());

test('merges, selects, rotates, copies, deletes and reorders pages', async ({ page }) => {
  await openApp(page, await numbered('a.pdf', ['A1', 'A2', 'A3']));
  await tool(page, 'Pages');
  await page.getByLabel('Files to add').setInputFiles(await numbered('b.pdf', ['B1', 'B2']));
  const cells = page.getByTestId('organize-grid').locator('li');
  await expect(cells).toHaveCount(5);
  await expect(cells.first().locator('img')).toBeVisible();
  const select = (n: number) => page.getByRole('button', { name: `Select page ${n}`, exact: true }).click();
  await select(2);
  await page.getByRole('button', { name: 'Rotate' }).click();
  await page.getByRole('button', { name: 'Copy' }).click();
  await expect(cells).toHaveCount(6);
  await page.getByRole('button', { name: 'Earlier' }).click();
  await page.getByRole('button', { name: 'None' }).click();
  await select(6);
  await page.getByRole('button', { name: 'Delete' }).click();
  // Order is now A2(rotated) A1 A2(rotated copy) A3 B1. Drag the first page behind the second.
  const grip = await page.getByRole('button', { name: 'Drag page 1' }).boundingBox();
  const target = await cells.nth(1).boundingBox();
  if (!grip || !target) throw new Error('not laid out');
  await drag(page, { x: grip.x + 10, y: grip.y + 10 }, { x: target.x + target.width * 0.8, y: target.y + target.height / 2 });
  const out = await readPdf(await savePdf(page));
  expect(out.pages.map((p) => `${p.text.trim()}@${p.rotate}`)).toEqual(['A1@0', 'A2@90', 'A2@90', 'A3@0', 'B1@0']);
});

test('a page is dragged across more rows than fit, and moved without dragging', async ({ page, isMobile }) => {
  const names = Array.from({ length: 40 }, (_, i) => `P${i + 1}`);
  await openApp(page, await numbered('forty.pdf', names));
  await tool(page, 'Pages');
  const grid = page.getByTestId('organize-grid');
  const cells = grid.locator('li');
  await expect(cells).toHaveCount(40);
  await expect(cells.first().locator('img')).toBeVisible();
  // What can be seen of the grid: on a phone the tool panel lies over its lower part.
  const frame = (await grid.boundingBox())!;
  const sheet = isMobile ? (await page.locator('[data-snap]').boundingBox())! : null;
  const bottom = sheet ? sheet.y : frame.y + frame.height;
  const rowHeight = (await cells.first().boundingBox())!.height;
  expect((await cells.last().boundingBox())!.y, 'the last page starts out of sight').toBeGreaterThan(bottom + rowHeight);

  // The grip is a full touch target and, like the page number, in view without scrolling.
  const grip = page.getByRole('button', { name: 'Drag page 2', exact: true });
  const g = (await grip.boundingBox())!;
  expect(Math.min(g.width, g.height)).toBeGreaterThanOrEqual(44);
  expect(g.y + g.height).toBeLessThanOrEqual(bottom);

  // Pick page 2 up and hold it at the lower edge: the grid scrolls by itself, to its end.
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + g.width / 2, bottom - 8, { steps: 6 });
  const ghost = page.getByTestId('drag-ghost');
  await expect(ghost).toBeVisible();
  await expect(ghost).toContainText('Page 2');
  await expect(page.getByTestId('drop-line')).toBeVisible();
  const held = (await ghost.boundingBox())!;
  expect(Math.abs(held.y + held.height / 2 - (bottom - 8)), 'the picture follows the pointer').toBeLessThan(held.height);
  await expect.poll(() => grid.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop), { timeout: 20_000 }).toBeLessThan(2);
  expect(await grid.evaluate((el) => el.scrollTop)).toBeGreaterThan(rowHeight * 3);
  // Drop it behind the last page.
  const last = (await cells.last().boundingBox())!;
  await page.mouse.move(last.x + last.width * 0.8, Math.min(last.y + last.height / 2, bottom - 8), { steps: 4 });
  await page.mouse.up();
  await expect(ghost).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Undo' })).toBeEnabled();
  const moved = ['P1', ...names.slice(2), 'P2'];
  expect(await labels(await savePdf(page))).toEqual(moved);

  // Without dragging: the buttons, in reach on a phone without moving the panel.
  await grid.evaluate((el) => el.scrollTo(0, 0));
  const earlier = page.getByRole('button', { name: 'Move earlier' });
  const later = page.getByRole('button', { name: 'Move later' });
  await expect(earlier).toBeDisabled();
  await expect(later).toBeDisabled();
  await page.getByRole('button', { name: 'Select page 1', exact: true }).click();
  await expect(earlier).toBeDisabled(); // the first page cannot go further forward
  await expect(later).toBeInViewport({ ratio: 1 });
  const dock = (await page.getByRole('navigation', { name: 'Tools' }).boundingBox())!;
  const reach = (await later.boundingBox())!;
  expect(reach.height).toBeGreaterThanOrEqual(44);
  if (isMobile) expect(reach.y + reach.height).toBeLessThanOrEqual(dock.y);
  await later.click();
  await expect(earlier).toBeEnabled();
  await page.getByRole('button', { name: 'Select none' }).click();

  // Without a pointer at all: the grip takes the arrow keys, Home and End, and keeps the focus.
  const lastGrip = page.getByRole('button', { name: 'Drag page 40', exact: true });
  await lastGrip.focus();
  await page.keyboard.press('Home');
  await expect(page.getByRole('button', { name: 'Drag page 1', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('button', { name: 'Drag page 2', exact: true })).toBeFocused();
  expect(await labels(await savePdf(page))).toEqual(['P3', 'P2', 'P1', ...names.slice(3)]);
});

test('splits into a ZIP and exports images', async ({ page }) => {
  await openApp(page, await numbered('book.pdf', ['P1', 'P2', 'P3']));
  await tool(page, 'Pages');
  await page.getByPlaceholder('1-3, 5, 8-').fill('1-2, 3');
  let [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Split and download' }).click()]);
  expect(dl.suggestedFilename()).toBe('book-split.zip');
  let zip = await JSZip.loadAsync(await readFile(await dl.path()));
  expect(Object.keys(zip.files)).toEqual(['book-p1-2.pdf', 'book-p3.pdf']);
  expect(await labels(await zip.files['book-p1-2.pdf'].async('nodebuffer'))).toEqual(['P1', 'P2']);
  [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export all pages' }).click()]);
  zip = await JSZip.loadAsync(await readFile(await dl.path()));
  expect(Object.keys(zip.files)).toEqual(['book-1.jpg', 'book-2.jpg', 'book-3.jpg']);
  expect([...(await zip.files['book-1.jpg'].async('uint8array')).slice(0, 2)]).toEqual([0xff, 0xd8]);
  await page.getByPlaceholder('1-3, 5, 8-').fill('2-9');
  await page.getByRole('button', { name: 'Split and download' }).click();
  await expect(page.getByRole('alert')).toContainText('outside pages 1-3');
});

test('turns images into a PDF', async ({ page }) => {
  const image = await drawImage(page, '<h1>Receipt</h1>', 400, 300, 'png');
  await openApp(page, { name: 'receipt.png', mimeType: 'image/png', buffer: image });
  const [p] = (await readPdf(await savePdf(page))).pages;
  expect((p.view[2] - p.view[0]) / (p.view[3] - p.view[1])).toBeCloseTo(400 / 300, 1);
});

test('asks before a second file replaces the open one', async ({ page }) => {
  await openApp(page, await numbered('a.pdf', ['A1']));
  await page.getByTestId('file-input').setInputFiles(await letterPdf());
  await page.getByRole('button', { name: 'Add to this one' }).click();
  await expect(page.locator('[data-page-index]')).toHaveCount(4);
});

/* ---------- Redact, OCR, compress, scan ---------- */

test('redacts for good, audits the file and forgets the original', async ({ page }) => {
  await openApp(page, await letterPdf());
  await tool(page, 'Redact');
  await page.getByRole('button', { name: 'PAN (India)' }).click();
  await expect(page.locator('[data-object="redact"]')).toHaveCount(1);
  await page.getByRole('textbox', { name: 'Text to redact' }).fill('asha verma');
  await page.getByRole('button', { name: 'Mark', exact: true }).click();
  await expect(page.getByText(/^\d+ marks on 3 pages$/)).toBeVisible();

  // Marks alone must never be saved as if they removed something.
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('not applied yet');
  await page.getByRole('button', { name: 'Go to Redact' }).click();

  await page.getByRole('button', { name: 'Apply redaction' }).click();
  await page.getByRole('button', { name: 'Redact now' }).click();
  const report = page.getByTestId('audit-report');
  await expect(report).toContainText('Verified Audit Shield', { timeout: 30_000 });
  await expect(report).toContainText('Marked areas are solid');
  await expect(report).toContainText('3 pages checked');
  await expect(page.getByRole('button', { name: 'Undo' })).toBeDisabled();

  const bytes = await savePdf(page);
  const out = await readPdf(bytes);
  expect(out.pages.map((p) => p.text)).toEqual(['', '', '']);
  expect(out.info.Author).toBeUndefined();
  expect(bytes.toString('latin1')).not.toContain('Asha');
  const kept = await page.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('redline');
    const names = [];
    for await (const n of (dir as unknown as { keys(): AsyncIterable<string> }).keys()) names.push(n);
    return names.length;
  });
  expect(kept).toBe(1); // only the redacted file is left on the device
});

test('a drawn mark covers a page region and warns about copies elsewhere', async ({ page }) => {
  await openApp(page, await letterPdf());
  await tool(page, 'Redact');
  await drag(page, await at(page, 0, 50, 132), await at(page, 0, 480, 150));
  await expect(page.locator('[data-object="redact"]')).toHaveCount(1);
  await page.getByRole('button', { name: 'Apply redaction' }).click();
  await page.getByRole('button', { name: 'Redact now' }).click();
  await expect(page.getByTestId('audit-report')).toBeVisible({ timeout: 30_000 });
  // The burned area is 1.5 pt larger than the mark on every side: black 1 pt outside, paper 4 pt outside.
  const greenAt = (x: number, y: number) => page.locator('[data-page-index="0"] canvas').evaluate((c: HTMLCanvasElement, [px, py]) => {
    const k = c.width / 595;
    return c.getContext('2d')!.getImageData(Math.round(px * k), Math.round(py * k), 1, 1).data[1];
  }, [x, y]);
  await expect.poll(() => greenAt(49, 141)).toBeLessThan(90);
  expect(await greenAt(46, 141)).toBeGreaterThan(200);
  const out = await readPdf(await savePdf(page));
  expect(out.pages[0].text).toBe('');
  expect(out.pages[1].text).toContain('good repair');
});

test('redaction takes bookmarks along that name what was covered, says so, and keeps a cropped page in place', async ({ page }) => {
  // Page 1: a "scan" without text, whose crop box is larger than the page. Pages 2 and 3: text.
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const scan = doc.addPage([600, 800]);
  scan.drawRectangle({ x: 100, y: 600, width: 100, height: 100, color: rgb(1, 0, 0) });
  scan.setCropBox(-100, -100, 900, 1100);
  doc.addPage([600, 800]).drawText('The tenant is Asha Verma of Pune.', { x: 60, y: 700, size: 14, font });
  doc.addPage([600, 800]).drawText('Notice period is two months.', { x: 60, y: 700, size: 14, font });
  const refs = [doc.context.nextRef(), doc.context.nextRef(), doc.context.nextRef()];
  const root = doc.context.nextRef();
  [['Passport scan', 0], ['File of Asha Verma', 2], ['Terms', 2]].forEach(([title, to], i) => {
    const item = doc.context.obj({ Parent: root, Dest: [doc.getPage(to as number).ref, 'Fit'], ...(i > 0 && { Prev: refs[i - 1] }), ...(i < 2 && { Next: refs[i + 1] }) });
    item.set(PDFName.of('Title'), PDFHexString.fromText(title as string));
    doc.context.assign(refs[i], item);
  });
  doc.context.assign(root, doc.context.obj({ Type: 'Outlines', First: refs[0], Last: refs[2], Count: 3 }));
  doc.catalog.set(PDFName.of('Outlines'), root);
  await openApp(page, { name: 'file.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await doc.save()) });

  // Red, green and blue at a point given in points from the top left of page 1.
  const colourAt = (x: number, y: number) => page.locator('[data-page-index="0"] canvas').evaluate((c: HTMLCanvasElement, [px, py]) => {
    const k = c.width / 600;
    return [...c.getContext('2d')!.getImageData(Math.round(px * k), Math.round(py * k), 1, 1).data].slice(0, 3);
  }, [x, y]);
  const isRed = ([r, g, b]: number[]) => r > 180 && g < 90 && b < 90;
  await expect.poll(async () => isRed(await colourAt(150, 150))).toBe(true);
  const sizeBefore = await page.locator('[data-page-index="0"]').boundingBox();

  await tool(page, 'Redact');
  // High on the page, clear of the red square, where a phone's half-open panel does not cover it.
  await drag(page, await at(page, 0, 300, 230, 600), await at(page, 0, 420, 290, 600));
  await expect(page.locator('[data-object="redact"]')).toHaveCount(1);
  await page.getByRole('textbox', { name: 'Text to redact' }).fill('asha verma');
  await page.getByRole('button', { name: 'Mark', exact: true }).click();
  await expect(page.getByText('2 marks on 2 pages')).toBeVisible();
  await page.getByRole('button', { name: 'Apply redaction' }).click();
  await page.getByRole('button', { name: 'Redact now' }).click();
  const report = page.getByTestId('audit-report');
  await expect(report).toContainText('Verified Audit Shield', { timeout: 30_000 });
  await expect(report).toContainText('Removed with the redaction');
  await expect(report).toContainText('2 bookmarks, because they repeated redacted text or pointed at a page marked where no text could be read');
  await expect(report).toContainText('No bookmark, link target or page label points at page 1 any more');

  // The picture of page 1 sits where the page was: the red square has not moved and the page has not changed shape.
  await expect.poll(async () => isRed(await colourAt(150, 150))).toBe(true);
  expect((await colourAt(96, 150))[1]).toBeGreaterThan(200);
  expect((await colourAt(150, 204))[1]).toBeGreaterThan(200);
  expect(isRed(await colourAt(104, 196))).toBe(true);
  const sizeAfter = await page.locator('[data-page-index="0"]').boundingBox();
  expect(Math.abs(sizeAfter!.width / sizeAfter!.height - sizeBefore!.width / sizeBefore!.height)).toBeLessThan(0.005);

  const bytes = await savePdf(page);
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
  const saved = await task.promise;
  expect(((await saved.getOutline()) ?? []).map((o) => o.title)).toEqual(['Terms']);
  expect((await saved.getPage(1)).view).toEqual([0, 0, 600, 800]);
  await task.destroy();
});

test('a search says plainly what it found, finds amounts in words and never marks a place twice', async ({ page }) => {
  await openApp(page, await letterPdf());
  await tool(page, 'Redact');
  const search = async (text: string) => {
    await page.getByRole('textbox', { name: 'Text to redact' }).fill(text);
    await page.getByRole('button', { name: 'Mark', exact: true }).click();
  };
  const toasts = page.getByTestId('toasts');
  // Every page has text, so a miss is no reason to send the user to OCR.
  await search('zebra crossing');
  await expect(toasts).toContainText('No matches.');
  await expect(toasts).not.toContainText('OCR');
  await search('asha verma');
  await expect(toasts).toContainText('Marked 3 matches.');
  await expect(page.getByText('3 marks on 3 pages')).toBeVisible();
  await search('Asha Verma');
  await expect(toasts).toContainText('Already marked.');
  await expect(page.getByText('3 marks on 3 pages')).toBeVisible();
  // "18,500 rupees" has no currency sign in front of it.
  await page.getByRole('button', { name: 'Amounts of money' }).click();
  await expect(page.getByRole('list', { name: 'Marks' }).getByRole('listitem').filter({ hasText: '18,500 rupees' })).toHaveCount(1);
  await expect(page.getByText('4 marks on 3 pages')).toBeVisible();
});

test('covers with white when asked, lists the marks and drops the unwanted ones', async ({ page }) => {
  await openApp(page, await letterPdf());
  await tool(page, 'Redact');
  await page.getByRole('button', { name: 'PAN (India)' }).click();
  await page.getByRole('button', { name: 'Email addresses' }).click();
  const marks = page.getByRole('list', { name: 'Marks' }).getByRole('listitem');
  await expect(marks).toHaveText([/ABCDE1234F.*Page 1, PAN/, /asha\.verma@example\.in.*Page 1, Email/]);
  await marks.nth(1).getByRole('button', { name: 'Remove mark on page 1' }).click();
  await expect(marks).toHaveCount(1);
  await page.getByRole('radio', { name: 'White' }).click();
  await page.getByRole('button', { name: 'Apply redaction' }).click();
  await page.getByRole('button', { name: 'Redact now' }).click();
  await expect(page.getByTestId('audit-report')).toContainText('Verified Audit Shield', { timeout: 30_000 });
  // "Tenant PAN " ends near x 130, and the number runs to about x 215 on the line 168 pt from the top.
  const darkest = (x0: number, x1: number) => page.locator('[data-page-index="0"] canvas').evaluate((c: HTMLCanvasElement, [a, b]) => {
    const k = c.width / 595;
    const { data } = c.getContext('2d')!.getImageData(Math.round(a * k), Math.round(156 * k), Math.round((b - a) * k), Math.round(14 * k));
    return data.reduce((low, v, i) => (i % 4 === 1 ? Math.min(low, v) : low), 255);
  }, [x0, x1]);
  await expect.poll(() => darkest(140, 205)).toBeGreaterThan(230);
  expect(await darkest(60, 125)).toBeLessThan(150);
});

test('OCR makes a Hindi and English scan searchable, offline after the first use', async ({ page, context }) => {
  test.setTimeout(120_000);
  const scan = await drawImage(page, `<div style="padding:110px 90px;font-size:40px;line-height:1.9;transform:rotate(1.6deg)">
    <b>Electricity bill</b><br>Customer number 48213<br>भारत सरकार<br>बिजली का बिल<br>Amount due 1250 rupees</div>`, 1000, 1414);
  await openApp(page, await imagePdf('scan.pdf', scan));
  await tool(page, 'OCR');
  const languages = page.getByRole('list', { name: 'Language data' }).getByRole('listitem');
  await expect(languages).toHaveText([/Hindi: downloads once/, /English: downloads once/]);
  await page.getByRole('radio', { name: 'Range' }).click();
  await page.getByLabel('Pages to read, out of 1').fill('2');
  await page.getByRole('button', { name: 'Recognise text' }).click();
  await expect(page.getByRole('alert')).toContainText('outside pages 1-1');
  await page.getByLabel('Pages to read, out of 1').fill('1');
  // Cancelling in the middle of a page stops the engine, and the next run starts a new one.
  // A page can be read faster than a test polls, so the page itself notes the progress and presses Cancel.
  const progress = await page.evaluateHandle(() => {
    const seen: number[] = [];
    new MutationObserver(() => {
      const job = document.querySelector('[data-testid="job"]');
      const percent = job?.textContent?.match(/Page 1, (\d+)% read/)?.[1];
      if (!percent || seen.at(-1) === Number(percent)) return;
      seen.push(Number(percent));
      if (seen.length === 1) job?.querySelector('button')?.click();
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
    return seen;
  });
  await page.getByRole('button', { name: 'Recognise text' }).click();
  await expect(page.getByText('Cancelled.')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('textbox', { name: 'Recognised text' })).toHaveCount(0);
  expect(await progress.jsonValue()).toHaveLength(1);
  await page.getByRole('button', { name: 'Recognise text' }).click();
  const text = page.getByRole('textbox', { name: 'Recognised text' });
  await expect(text).toHaveValue(/Electricity bill/, { timeout: 90_000 });
  await expect(text).toHaveValue(/48213/);
  expect((await progress.jsonValue()).at(-1)).toBeGreaterThan(50);
  await expect(languages).toHaveText([/Hindi: stored/, /English: stored/]);
  await expect(text).toHaveValue(/भारत सरकार/);
  await expect(page.getByRole('button', { name: 'Copy all' })).toBeVisible();
  const [txt] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download .txt' }).click()]);
  expect(await readFile(await txt.path(), 'utf8')).toContain('भारत सरकार');
  const out = await readPdf(await savePdf(page));
  expect(out.pages[0].text).toContain('Customer number 48213');
  expect(out.pages[0].text.replace(/ +/g, ' ')).toContain('भारत सरकार');

  await context.setOffline(true);
  await page.getByText('Skip pages with text').click();
  await page.getByRole('button', { name: 'Recognise text' }).click();
  await expect(text).toHaveValue(/Amount due 1250/, { timeout: 60_000 });
});

const noisyPhoto = (page: Page) => drawImage(page, `<canvas id=c width=1600 height=2200></canvas><script>
    const x=c.getContext('2d'),g=x.createLinearGradient(0,0,1600,2200);g.addColorStop(0,'#2b5876');g.addColorStop(1,'#e8b86d');x.fillStyle=g;x.fillRect(0,0,1600,2200);
    const d=x.getImageData(0,0,1600,2200);let s=7;for(let i=0;i<d.data.length;i++){s=(s*16807)%2147483647;if(i%4<3)d.data[i]+=(s%40)-20}x.putImageData(d,0,0);
    x.fillStyle='#fff';x.font='120px Liberation Sans';x.fillText('Quarterly report',200,400)</script>`, 1600, 2200);

test('the smallest preset can drop colour, and the comparison line follows the finger', async ({ page }) => {
  await openApp(page, await imagePdf('photo.pdf', await noisyPhoto(page)));
  /** What the page canvas shows. JPEG rounding may leave a step or two between the channels of a gray pixel. */
  const colour = () => page.locator('[data-page-index="0"] canvas').evaluate((c: HTMLCanvasElement) => {
    if (!c.width) return 'nothing yet';
    const { data } = c.getContext('2d')!.getImageData(0, 0, c.width, c.height);
    let worst = 0;
    let dark = 0;
    for (let i = 0; i < data.length; i += 4) {
      worst = Math.max(worst, Math.abs(data[i] - data[i + 2]), Math.abs(data[i] - data[i + 1]));
      if (data[i + 3] && data[i] < 200) dark++;
    }
    if (dark < 1000) return 'nothing yet';
    return worst < 6 ? 'gray' : 'colour';
  });
  await expect.poll(colour).toBe('colour');
  await tool(page, 'Compress');
  const panel = page.getByRole('region', { name: 'Compress' });
  await expect(panel.getByText('Grayscale images')).toHaveCount(0);
  await page.getByRole('radio', { name: /^Screen 110 DPI/ }).click();
  await panel.getByText('Grayscale images').click();
  await panel.getByRole('button', { name: 'Compress', exact: true }).click();
  const result = page.getByTestId('compress-result');
  await expect(result).toContainText('% smaller', { timeout: 30_000 });
  await expect(result.getByRole('listitem').filter({ hasText: '< 5 MB' })).toContainText('fits');
  await expect(result.getByRole('listitem').filter({ hasText: '< 200 KB' })).toBeVisible();

  const loupe = page.getByTestId('loupe');
  await expect(loupe.locator('img')).toHaveCount(2);
  await loupe.scrollIntoViewIfNeeded();
  const box = (await loupe.boundingBox())!;
  const line = page.getByTestId('loupe-split');
  const middle = async () => ((await line.boundingBox())!.x + 22 - box.x) / box.width;
  expect(await middle()).toBeCloseTo(0.5, 1);
  await drag(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, { x: box.x + box.width * 0.8, y: box.y + box.height / 2 });
  await expect.poll(middle).toBeCloseTo(0.8, 1);
  await expect(page.getByRole('slider', { name: 'Before and after split' })).toHaveValue('80');

  await result.getByRole('button', { name: 'Replace the open document with it' }).click();
  await expect.poll(colour).toBe('gray');
});

test('compresses photos with real numbers, a comparison and never a bigger file', async ({ page }) => {
  const source = await imagePdf('photo.pdf', await noisyPhoto(page));
  await openApp(page, source);
  await tool(page, 'Compress');
  await page.getByRole('region', { name: 'Compress' }).getByRole('button', { name: 'Compress', exact: true }).click();
  const result = page.getByTestId('compress-result');
  await expect(result).toContainText('% smaller', { timeout: 30_000 });
  await expect(page.getByTestId('loupe').locator('img')).toHaveCount(2);
  const [dl] = await Promise.all([page.waitForEvent('download'), result.getByRole('button', { name: 'Download' }).click()]);
  const { statSync } = await import('node:fs');
  const size = statSync(await dl.path()).size;
  expect(size).toBeLessThan(source.buffer.length * 0.6);
  const shown = (await result.locator('p').first().textContent()) ?? '';
  expect(parseFloat(shown) * (shown.includes('MB') ? 1e6 : 1e3)).toBeCloseTo(size, -5);

  await result.getByRole('button', { name: 'Replace the open document with it' }).click();
  await expect(page.getByRole('button', { name: 'Undo' })).toBeEnabled();
  await page.getByRole('radio', { name: /^High/ }).click();
  await page.getByRole('region', { name: 'Compress' }).getByRole('button', { name: 'Compress', exact: true }).click();
  await expect(result).toContainText('left untouched', { timeout: 30_000 });
});

test('the compress result shows above the dock with two plain choices, and Save names the version it writes', async ({ page, isMobile }) => {
  if (isMobile) await page.setViewportSize({ width: 360, height: 640 }); // a small phone: the panel is lower than the result
  const source = await imagePdf('photo.pdf', await noisyPhoto(page));
  await openApp(page, source);
  await tool(page, 'Compress');
  await page.getByRole('region', { name: 'Compress' }).getByRole('button', { name: 'Compress', exact: true }).click();
  const result = page.getByTestId('compress-result');
  await expect(result).toContainText('% smaller', { timeout: 30_000 });
  // The outcome and both choices come into view by themselves: nothing is left under the dock.
  const outcome = result.getByRole('heading');
  const download = result.getByRole('button', { name: 'Download the smaller copy' });
  const replace = result.getByRole('button', { name: 'Replace the open document with it' });
  await expect(outcome).toHaveText('A smaller copy is ready. Nothing is saved yet.');
  await expect(result.getByRole('button')).toHaveCount(2);
  for (const part of [outcome, download, replace]) await expect(part).toBeInViewport({ ratio: 1 });
  if (isMobile) {
    const dock = (await page.getByRole('navigation', { name: 'Tools' }).boundingBox())!;
    await expect.poll(async () => {
      const box = (await replace.boundingBox())!;
      return box.y + box.height;
    }).toBeLessThanOrEqual(dock.y);
  }
  // Only the panel scrolled: the app itself stayed where it was.
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeInViewport({ ratio: 1 });
  await expect(result).toContainText('The open document is still the');

  // Save writes the open document, which is still the big one, and says so instead of passing over the copy.
  const bytes = (label: string) => parseFloat(label.replace('Download, ', '')) * (label.includes('MB') ? 1e6 : 1e3);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Save PDF' });
  const save = dialog.getByRole('button', { name: /^Download, / });
  await expect(save).toBeEnabled();
  const offer = dialog.getByTestId('smaller-offer');
  await expect(offer).toContainText('This saves the full-size document');
  expect(bytes((await save.textContent())!)).toBeCloseTo(source.buffer.length, -5);

  // One tap switches: the document becomes the smaller version, and that is what is written.
  await offer.getByRole('button', { name: 'Save the smaller version instead' }).click();
  await expect(dialog.getByTestId('smaller-used')).toContainText('The smaller version is now the open document');
  await expect(offer).toHaveCount(0);
  await expect(save).toBeEnabled();
  const [dl] = await Promise.all([page.waitForEvent('download'), save.click()]);
  const { statSync } = await import('node:fs');
  const size = statSync(await dl.path()).size;
  expect(size).toBeLessThan(source.buffer.length * 0.6);
  await expect(page.getByRole('button', { name: 'Undo' })).toBeEnabled();
  await expect(page.getByTestId('compress-result')).toHaveCount(0);

  // Asked again, the dialog has nothing left to warn about.
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(save).toBeEnabled();
  await expect(dialog.getByTestId('smaller-offer')).toHaveCount(0);
  expect(bytes((await save.textContent())!)).toBeCloseTo(size, -5);
});

test('compressing keeps a photo with a rotation tag the way the PDF shows it', async ({ page }) => {
  // Left half dark, right half light, with grain so that re-encoding pays.
  const photo = await drawImage(page, `<canvas id=c width=1600 height=1000></canvas><script>
    const x=c.getContext('2d');x.fillStyle='#181818';x.fillRect(0,0,800,1000);x.fillStyle='#e8e8e8';x.fillRect(800,0,800,1000);
    const d=x.getImageData(0,0,1600,1000);let s=7;for(let i=0;i<d.data.length;i++){s=(s*16807)%2147483647;if(i%4<3)d.data[i]+=(s%30)-15}x.putImageData(d,0,0)</script>`, 1600, 1000);
  // "Turn 90 degrees clockwise to view". PDF readers ignore the tag; a browser's decoder obeys it.
  const exif = [0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0];
  const tagged = Buffer.concat([photo.subarray(0, 2), Buffer.from([0xff, 0xe1, 0, exif.length + 2, ...exif]), photo.subarray(2)]);
  await openApp(page, await imagePdf('photo.pdf', tagged, 800, 500));
  /** Brightness low on the left and high on the right of the page, as [bottom left, top right]. */
  const halves = () => page.locator('[data-page-index="0"] canvas').evaluate((c: HTMLCanvasElement) => {
    const at = (fx: number, fy: number) => c.getContext('2d')!.getImageData(Math.round(c.width * fx), Math.round(c.height * fy), 1, 1).data[0];
    return [at(0.25, 0.75) < 90, at(0.75, 0.25) > 160];
  });
  await expect.poll(halves).toEqual([true, true]);
  await tool(page, 'Compress');
  await page.getByRole('region', { name: 'Compress' }).getByRole('button', { name: 'Compress', exact: true }).click();
  const result = page.getByTestId('compress-result');
  await expect(result).toContainText('1 of 1 images re-encoded', { timeout: 30_000 });
  await result.getByRole('button', { name: 'Replace the open document with it' }).click();
  await expect(page.getByRole('button', { name: 'Undo' })).toBeEnabled();
  // A turned and squashed picture would be dark on top and light below.
  await expect.poll(halves).toEqual([true, true]);
  const { PDFDocument, PDFName, PDFNumber, PDFRawStream } = await import('pdf-lib');
  const saved = await PDFDocument.load(await savePdf(page));
  const images = saved.context.enumerateIndirectObjects().map(([, o]) => o).filter((o) => o instanceof PDFRawStream && o.dict.get(PDFName.of('Subtype')) === PDFName.of('Image'));
  expect(images).toHaveLength(1);
  const size = ['Width', 'Height'].map((k) => {
    const n = images[0] instanceof PDFRawStream ? images[0].dict.get(PDFName.of(k)) : undefined;
    return n instanceof PDFNumber ? n.asNumber() : NaN;
  });
  expect(size[0] / size[1]).toBeCloseTo(1.6, 1);
});

test('scans images to an A4 PDF with a filter', async ({ page }) => {
  const photo = await drawImage(page, '<body style="background:linear-gradient(90deg,#ddd,#888)"><h1 style="padding:60px">Class notes</h1>', 700, 990);
  // The image worker dies on its first job. The scan must survive that.
  await page.addInitScript(() => {
    const Real = window.Worker;
    let crashed = false;
    window.Worker = class extends Real {
      postMessage(message: { op?: string }, transfer?: unknown) {
        if (crashed || message.op !== 'SCAN_FILTER') return super.postMessage(message, transfer as Transferable[]);
        crashed = true;
        document.documentElement.dataset.crashed = 'yes';
        setTimeout(() => this.dispatchEvent(new Event('error')));
      }
    };
  });
  await openApp(page);
  await page.getByRole('button', { name: 'Scan', exact: true }).first().click();
  const files = [1, 2].map((n) => ({ name: `${n}.jpg`, mimeType: 'image/jpeg', buffer: photo }));
  await page.getByRole('dialog').getByLabel('Choose images').setInputFiles(files);
  await expect(page.getByTestId('scan-pages').locator('li')).toHaveCount(2);
  await page.getByRole('radio', { name: 'B&W' }).click();
  await expect(page.getByTestId('job')).toHaveCount(0);
  await expect(page.locator('html')).toHaveAttribute('data-crashed', 'yes');
  await page.getByRole('button', { name: 'Create PDF' }).click();
  await expect(page.locator('[data-page-index]')).toHaveCount(2);
  const [p] = (await readPdf(await savePdf(page))).pages;
  expect(p.view.map(Math.round)).toEqual([0, 0, 595, 842]);
});

test('turns and crops a scan', async ({ page }) => {
  // Red on the left half, white on the right: a turn puts red on top, the crop then removes it.
  const photo = await drawImage(page, '<div style="width:400px;height:600px;background:#d00"></div>', 800, 600);
  await openApp(page);
  await page.getByRole('button', { name: 'Scan', exact: true }).first().click();
  await page.getByLabel('Choose images').setInputFiles({ name: 'p.jpg', mimeType: 'image/jpeg', buffer: photo });
  await page.getByRole('radio', { name: 'Original' }).click();
  await page.getByRole('radio', { name: 'Fit image' }).click();
  // A tap on the thumbnail shows the page large; turning and cropping starts from there.
  await page.getByRole('button', { name: 'View scan 1' }).click();
  const large = page.getByRole('dialog', { name: 'Scan 1 of 1' });
  await large.getByRole('button', { name: 'Turn and crop' }).click();
  const frame = page.getByTestId('crop-frame');
  await expect(frame.locator('img')).toBeVisible();
  await page.getByRole('button', { name: 'Turn', exact: true }).click();
  await expect.poll(() => frame.locator('img').evaluate((i: HTMLImageElement) => i.naturalWidth / i.naturalHeight)).toBeCloseTo(0.75, 2);
  // No sheet of paper stands out in this photo, and looking for one says so.
  await page.getByRole('button', { name: 'Auto', exact: true }).click();
  await expect(page.getByText('No page edge was found in this photo.')).toBeVisible();
  // Each corner moves on its own: both top ones go down past the red.
  const box = (await frame.boundingBox())!;
  await drag(page, { x: box.x, y: box.y }, { x: box.x + 1, y: box.y + box.height * 0.55 });
  await drag(page, { x: box.x + box.width, y: box.y }, { x: box.x + box.width - 1, y: box.y + box.height * 0.55 });
  await page.getByRole('button', { name: 'Done' }).click();
  const scan = page.getByTestId('scan-pages').locator('img');
  await expect.poll(() => scan.evaluate((i: HTMLImageElement) => i.naturalWidth / i.naturalHeight)).toBeCloseTo(600 / 360, 1);
  const darkest = await scan.evaluate(async (i: HTMLImageElement) => {
    const c = document.createElement('canvas');
    [c.width, c.height] = [i.naturalWidth, i.naturalHeight];
    const x = c.getContext('2d')!;
    x.drawImage(i, 0, 0);
    return x.getImageData(0, 0, c.width, c.height).data.reduce((low, v, k) => (k % 4 === 1 ? Math.min(low, v) : low), 255);
  });
  expect(darkest).toBeGreaterThan(200);
  // The result is shown large before the list comes back.
  await expect.poll(() => large.getByRole('img', { name: 'Scan 1' }).evaluate((i: HTMLImageElement) => i.naturalWidth / i.naturalHeight)).toBeCloseTo(600 / 360, 1);
  await large.getByRole('button', { name: 'Close' }).click();
  await expect(large).toHaveCount(0);
  // Leaving with scans asks first.
  await page.getByRole('dialog', { name: 'Scan to PDF' }).getByRole('button', { name: 'Close' }).first().click();
  await page.getByRole('button', { name: 'Keep scanning' }).click();
  await page.getByRole('button', { name: 'Create PDF' }).click();
  await expect(page.locator('[data-page-index="0"] canvas')).toBeVisible();
});

/** A sheet of paper with print on it, photographed at an angle on a dark desk. The sheet is 420 by 594: A4. */
const SHEET_PHOTO = `<style>body{background:radial-gradient(circle at 30% 20%,#5a4a3c,#2b221c)}</style>
  <div style="position:absolute;left:190px;top:200px;width:420px;height:594px;box-sizing:border-box;padding:44px;background:#f3f1ea;box-shadow:6px 8px 14px #0008;transform:perspective(1400px) rotateX(16deg) rotate(7deg);font-size:19px;line-height:1.7">
    <h1 style="margin:0 0 18px">Invoice 2041</h1>${'<p style="margin:0 0 10px">Forty reams of paper, delivered on the fifth, payable within thirty days.</p>'.repeat(5)}</div>`;

/** Size of a shown scan and the darkest pixel on its rim and a few pixels inside it. */
const rimOf = (img: HTMLImageElement) => {
  const c = document.createElement('canvas');
  [c.width, c.height] = [img.naturalWidth, img.naturalHeight];
  const x = c.getContext('2d')!;
  x.drawImage(img, 0, 0);
  const px = x.getImageData(0, 0, c.width, c.height).data;
  const darkest = (inset: number) => {
    let low = 255;
    for (let y = inset; y < c.height - inset; y++) {
      for (let col = inset; col < c.width - inset; col += y === inset || y === c.height - inset - 1 ? 1 : c.width - inset * 2 - 1) low = Math.min(low, px[(y * c.width + col) * 4 + 1]);
    }
    return low;
  };
  return { ratio: c.width / c.height, width: c.width, rim: darkest(0), inside: darkest(4) };
};

test('a scan is cropped to the sheet of paper and straightened, and the corners can be set by hand', async ({ page }) => {
  const photo = await drawImage(page, SHEET_PHOTO, 800, 1000);
  await openApp(page);
  await page.getByRole('button', { name: 'Scan', exact: true }).first().click();
  await page.getByRole('radio', { name: 'Original' }).click();
  await page.getByLabel('Choose images').setInputFiles({ name: 'desk.jpg', mimeType: 'image/jpeg', buffer: photo });
  const scan = page.getByTestId('scan-pages').locator('img');
  // The scan is the sheet alone, upright and in its own shape: nothing of the desk is left around it.
  await expect.poll(async () => (await scan.evaluate(rimOf)).ratio).toBeCloseTo(420 / 594, 1);
  const cut = await scan.evaluate(rimOf);
  expect(cut.width).toBeGreaterThan(380);
  expect(cut.inside).toBeGreaterThan(170);
  expect(cut.rim).toBeGreaterThan(120);

  // The editor starts on the corners that were found.
  await page.getByRole('button', { name: 'View scan 1' }).click();
  const large = page.getByRole('dialog', { name: 'Scan 1 of 1' });
  await large.getByRole('button', { name: 'Turn and crop' }).click();
  const frame = page.getByTestId('crop-frame');
  /** The photo is up and the dialog has stopped sliding in, so places on screen hold still. */
  const editorOpen = async () => {
    await expect(frame.locator('img')).toBeVisible();
    await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
  };
  await editorOpen();
  /** Where a corner handle sits: on screen, and as a share of the photo. */
  const corner = async (name: string) => {
    const [box, b] = [(await frame.boundingBox())!, (await page.getByRole('button', { name }).boundingBox())!];
    const at = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    return { at, x: (at.x - box.x) / box.width, y: (at.y - box.y) / box.height, w: box.width, h: box.height };
  };
  const found = await corner('Top left corner');
  expect(found.x).toBeGreaterThan(0.15);
  expect(found.y).toBeGreaterThan(0.1);
  expect((await corner('Bottom right corner')).x).toBeLessThan(0.9);
  // A corner follows the pointer, and the arrow keys nudge it.
  await drag(page, found.at, { x: found.at.x - found.w * 0.1, y: found.at.y + found.h * 0.05 });
  const dragged = await corner('Top left corner');
  expect(dragged.x).toBeCloseTo(found.x - 0.1, 2);
  expect(dragged.y).toBeCloseTo(found.y + 0.05, 2);
  await page.getByRole('button', { name: 'Top left corner' }).press('ArrowRight');
  expect((await corner('Top left corner')).x).toBeCloseTo(dragged.x + 0.01, 2);
  // It cannot be pulled across the opposite side.
  const far = await corner('Bottom right corner');
  await drag(page, dragged.at, { x: far.at.x + 40, y: far.at.y + 40 });
  const stopped = await corner('Top left corner');
  expect(stopped.x).toBeLessThan(far.x);
  expect(stopped.y).toBeLessThan(far.y);

  // "Full page" takes the whole photo again, desk included.
  await page.getByRole('button', { name: 'Full page' }).click();
  expect(await corner('Top left corner')).toMatchObject({ x: expect.closeTo(0, 2), y: expect.closeTo(0, 2) });
  expect(await corner('Bottom right corner')).toMatchObject({ x: expect.closeTo(1, 2), y: expect.closeTo(1, 2) });
  await page.getByRole('button', { name: 'Done' }).click();
  await expect.poll(async () => (await scan.evaluate(rimOf)).ratio).toBeCloseTo(0.8, 2);
  expect((await scan.evaluate(rimOf)).rim).toBeLessThan(110);

  // "Auto" finds the sheet again.
  await large.getByRole('button', { name: 'Turn and crop' }).click();
  await editorOpen();
  await page.getByRole('button', { name: 'Auto', exact: true }).click();
  await expect.poll(async () => (await corner('Top left corner')).x).toBeCloseTo(found.x, 2);
  await page.getByRole('button', { name: 'Done' }).click();
  await expect.poll(async () => (await scan.evaluate(rimOf)).ratio).toBeCloseTo(420 / 594, 1);
});

test('a scan that is all page is left uncropped', async ({ page }) => {
  const sheet = await drawImage(page, `<h1 style="padding:60px 60px 0">Class notes</h1>${'<p style="margin:14px 60px">The whole photo is the page, right to its edges.</p>'.repeat(8)}`, 700, 990);
  const shot = await drawImage(page, '<div style="margin:40px;height:300px;background:#f6f6f6;border:1px solid #ccc"></div><div style="margin:40px;height:120px;background:#e9eef5"></div>', 800, 600, 'png');
  await openApp(page);
  await page.getByRole('button', { name: 'Scan', exact: true }).first().click();
  await page.getByRole('radio', { name: 'Original' }).click();
  await page.getByLabel('Choose images').setInputFiles([{ name: 'page.jpg', mimeType: 'image/jpeg', buffer: sheet }, { name: 'screen.png', mimeType: 'image/png', buffer: shot }]);
  const scans = page.getByTestId('scan-pages').locator('img');
  await expect(scans).toHaveCount(2);
  // Pixel for pixel the photos that went in. A phone's screen draws them at twice the size.
  const size = (i: HTMLImageElement) => [i.naturalWidth / devicePixelRatio, i.naturalHeight / devicePixelRatio];
  await expect.poll(() => scans.nth(0).evaluate(size)).toEqual([700, 990]);
  await expect.poll(() => scans.nth(1).evaluate(size)).toEqual([800, 600]);
});

test('live camera captures pages', async ({ page }) => {
  await openApp(page);
  await page.getByRole('button', { name: 'Scan', exact: true }).first().click();
  await page.getByRole('button', { name: 'Live camera' }).click();
  await page.waitForFunction(() => (document.querySelector('video')?.videoWidth ?? 0) > 0);
  await page.getByRole('button', { name: 'Capture page' }).click();
  // Finding the sheet and cleaning the picture takes a moment on a busy machine.
  await expect(page.getByText('1 page', { exact: true })).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('button', { name: 'Create PDF' }).click();
  await expect(page.locator('[data-page-index="0"] canvas')).toBeVisible();
});

test('the camera outlines the sheet it sees and the shot is cropped to it', async ({ page }) => {
  // A camera that looks at a light sheet lying askew on a dark desk.
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const c = Object.assign(document.createElement('canvas'), { width: 640, height: 480 });
      const x = c.getContext('2d')!;
      const draw = () => {
        x.fillStyle = '#3a2a1c';
        x.fillRect(0, 0, 640, 480);
        x.fillStyle = '#f4f2ec';
        x.beginPath();
        for (const [px, py] of [[220, 40], [430, 55], [450, 440], [200, 425]]) x.lineTo(px, py);
        x.fill();
      };
      draw();
      setInterval(draw, 100);
      return c.captureStream(10);
    };
  });
  await openApp(page);
  await page.getByRole('button', { name: 'Scan', exact: true }).first().click();
  await page.getByRole('button', { name: 'Live camera' }).click();
  const camera = page.getByRole('dialog', { name: 'Camera' });
  const outline = page.getByTestId('page-outline');
  await expect(outline).toBeVisible({ timeout: 20_000 });
  await expect(camera.getByText('Page found. The shot is cropped to it.')).toBeVisible();
  const corners = ((await outline.locator('polygon').getAttribute('points')) ?? '').split(' ').map((p) => p.split(',').map(Number));
  expect(await outline.getAttribute('viewBox')).toBe('0 0 640 480');
  for (const [i, [px, py]] of [[220, 40], [430, 55], [450, 440], [200, 425]].entries()) {
    expect(Math.hypot(corners[i][0] - px, corners[i][1] - py)).toBeLessThan(12);
  }
  // The outline lies on the picture: its box is inside the video's box on screen.
  const [box, video] = [(await outline.locator('polygon').boundingBox())!, (await camera.locator('video').boundingBox())!];
  expect(box.x).toBeGreaterThan(video.x);
  expect(box.x + box.width).toBeLessThan(video.x + video.width);

  await camera.getByRole('button', { name: 'Capture page' }).click();
  const shot = page.getByTestId('camera-strip').getByRole('button').locator('img');
  await expect(shot).toHaveJSProperty('complete', true, { timeout: 20_000 });
  // The camera picture is wide. What was kept is the upright sheet.
  const [w, h] = await shot.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight]);
  expect(h).toBeGreaterThan(w * 1.3);
});

test('the camera shows no outline when there is no sheet', async ({ page }) => {
  await openApp(page);
  await page.getByRole('button', { name: 'Scan', exact: true }).first().click();
  await page.getByRole('button', { name: 'Live camera' }).click();
  await page.waitForFunction(() => (document.querySelector('video')?.videoWidth ?? 0) > 0);
  // Time for several looks at the test camera's picture, which shows no paper.
  await page.waitForTimeout(1500);
  await expect(page.getByTestId('page-outline')).toHaveCount(0);
});

test('the camera shows every page shot and lets one be thrown out', async ({ page }) => {
  await openApp(page);
  await page.getByRole('button', { name: 'Scan', exact: true }).first().click();
  await page.getByRole('button', { name: 'Live camera' }).click();
  const camera = page.getByRole('dialog', { name: 'Camera' });
  await page.waitForFunction(() => (document.querySelector('video')?.videoWidth ?? 0) > 0);
  // Nothing of the dialog is left behind the camera.
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await expect(camera.getByText('Pages you shoot appear here')).toBeVisible();
  const shutter = camera.getByRole('button', { name: 'Capture page' });
  const shots = page.getByTestId('camera-strip').getByRole('button');
  for (let n = 1; n <= 3; n++) {
    await shutter.click();
    // Finding the sheet and cleaning the picture takes a moment on a busy machine.
    await expect(shots).toHaveCount(n, { timeout: 20_000 });
    await expect(shots.nth(n - 1).locator('img')).toHaveJSProperty('complete', true);
  }
  await expect(camera.getByText('3 pages', { exact: true })).toBeVisible();

  // The strip is on screen, above the shutter, and the picture is still the biggest thing there.
  const view = page.viewportSize()!;
  const [strip, button, video, newest] = await Promise.all([page.getByTestId('camera-strip'), shutter, camera.locator('video'), shots.nth(2)].map(async (l) => (await l.boundingBox())!));
  expect(strip.x).toBeGreaterThanOrEqual(0);
  expect(strip.x + strip.width).toBeLessThanOrEqual(view.width);
  expect(strip.y + strip.height).toBeLessThanOrEqual(button.y);
  expect(video.y + video.height).toBeLessThanOrEqual(strip.y);
  expect(video.height).toBeGreaterThan(view.height * 0.6);
  expect(newest.x).toBeGreaterThanOrEqual(0);
  expect(newest.x + newest.width).toBeLessThanOrEqual(view.width);
  expect(Math.min(newest.width, newest.height)).toBeGreaterThanOrEqual(44);
  expect(button.y + button.height).toBeLessThanOrEqual(view.height);

  // A shot page opens large. Back returns to the camera, which is still running.
  await shots.nth(1).click();
  const large = page.getByRole('dialog', { name: 'Scan 2 of 3' });
  await expect(large.getByRole('img', { name: 'Scan 2' })).toBeVisible();
  await page.goBack();
  await expect(large).toHaveCount(0);
  await expect(camera).toBeVisible();
  // Thrown out from the large view: the next page takes its place, the strip loses one.
  await shots.nth(1).click();
  await large.getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByRole('dialog', { name: 'Scan 2 of 2' })).toBeVisible();
  await page.getByRole('button', { name: 'Back to camera' }).click();
  await expect(shots).toHaveCount(2);
  await expect(camera.getByText('2 pages', { exact: true })).toBeVisible();
  await shutter.click();
  await expect(shots).toHaveCount(3, { timeout: 20_000 });

  // Back leaves the camera for the dialog and keeps the pages. Opened again, the camera still shows them.
  await page.goBack();
  await expect(camera).toHaveCount(0);
  await expect(page.getByTestId('scan-pages').locator('li')).toHaveCount(3);
  await page.getByRole('button', { name: 'Live camera' }).click();
  await expect(shots).toHaveCount(3);
  // The shutter has focus, so a key shoots, again and again.
  await page.waitForFunction(() => (document.querySelector('video')?.videoWidth ?? 0) > 0);
  await expect(shutter).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(shots).toHaveCount(4, { timeout: 20_000 });
  await expect(shutter).toBeFocused();
  await camera.getByRole('button', { name: 'View scan 4' }).click();
  await page.getByRole('dialog', { name: 'Scan 4 of 4' }).getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('button', { name: 'Back to camera' }).click();
  await expect(shots).toHaveCount(3);

  // Done shows the pages in the dialog, numbered.
  await camera.getByRole('button', { name: 'Done' }).click();
  await expect(camera).toHaveCount(0);
  await expect(page.locator('video')).toHaveCount(0);
  const list = page.getByTestId('scan-pages').locator('li');
  await expect(list).toHaveCount(3);
  await expect(list.nth(2)).toContainText('3');
  await expect(page.getByRole('button', { name: 'Create PDF' })).toBeInViewport();
});

test('scans are put in order before the PDF is built', async ({ page }) => {
  // Three plain sheets told apart by their shape: tall, wide, square.
  const sheet = (w: number, h: number) => drawImage(page, '<body style="background:#e9e4d8">', w, h);
  const files = [await sheet(300, 600), await sheet(600, 300), await sheet(450, 450)].map((buffer, n) => ({ name: `${n}.jpg`, mimeType: 'image/jpeg', buffer }));
  await openApp(page);
  await page.getByRole('button', { name: 'Scan', exact: true }).first().click();
  await page.getByRole('radio', { name: 'Original' }).click();
  await page.getByLabel('Choose images').setInputFiles(files);
  const list = page.getByTestId('scan-pages').locator('li');
  await expect(list).toHaveCount(3);
  const shapes = () => list.locator('img').evaluateAll((all: HTMLImageElement[]) => all.map((i) => (i.naturalWidth > i.naturalHeight * 1.2 ? 'wide' : i.naturalHeight > i.naturalWidth * 1.2 ? 'tall' : 'square')));
  await expect.poll(shapes).toEqual(['tall', 'wide', 'square']);
  await expect(page.getByRole('button', { name: 'Move scan 1 earlier' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Move scan 3 later' })).toBeDisabled();

  // By pointer: the square sheet goes one place earlier.
  const earlier = page.getByRole('button', { name: 'Move scan 3 earlier' });
  const size = (await earlier.boundingBox())!;
  expect(Math.min(size.width, size.height)).toBeGreaterThanOrEqual(44);
  await earlier.click();
  await expect.poll(shapes).toEqual(['tall', 'square', 'wide']);
  // By keyboard: focus has followed the page, so the same key moves it again, and at the front it lands on the other arrow.
  await expect(page.getByRole('button', { name: 'Move scan 2 earlier' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect.poll(shapes).toEqual(['square', 'tall', 'wide']);
  await expect(page.getByRole('button', { name: 'Move scan 1 later' })).toBeFocused();
  await page.getByRole('button', { name: 'Move scan 2 later' }).click();
  await expect.poll(shapes).toEqual(['square', 'wide', 'tall']);

  await page.getByRole('radio', { name: 'Fit image' }).click();
  await page.getByRole('button', { name: 'Create PDF' }).click();
  await expect(page.locator('[data-page-index]')).toHaveCount(3);
  const built = (await readPdf(await savePdf(page))).pages.map((p) => (p.view[2] - p.view[0]) / (p.view[3] - p.view[1]));
  expect(built).toHaveLength(3);
  expect(built[0]).toBeCloseTo(1, 1);
  expect(built[1]).toBeCloseTo(2, 1);
  expect(built[2]).toBeCloseTo(0.5, 1);
});

test('a scan opens large, steps to its neighbours and closes with Back', async ({ page, isMobile }) => {
  const sheet = (w: number, h: number) => drawImage(page, '<body style="background:#e9e4d8">', w, h);
  const files = [await sheet(300, 600), await sheet(600, 300)].map((buffer, n) => ({ name: `${n}.jpg`, mimeType: 'image/jpeg', buffer }));
  await openApp(page);
  await page.getByRole('button', { name: 'Scan', exact: true }).first().click();
  await page.getByRole('radio', { name: 'Original' }).click();
  await page.getByLabel('Choose images').setInputFiles(files);
  const list = page.getByTestId('scan-pages').locator('li');
  await expect(list).toHaveCount(2);
  const first = page.getByRole('dialog', { name: 'Scan 1 of 2' });
  const second = page.getByRole('dialog', { name: 'Scan 2 of 2' });
  const shown = page.getByTestId('scan-view').locator('img');
  const ratio = () => shown.evaluate((i: HTMLImageElement) => i.naturalWidth / i.naturalHeight);

  await page.getByRole('button', { name: 'View scan 1' }).click();
  await expect(first).toBeVisible();
  await expect.poll(ratio).toBeCloseTo(0.5, 1);
  // Far larger than its thumbnail, and whole on the screen.
  const view = page.viewportSize()!;
  const box = (await shown.boundingBox())!;
  const thumb = (await list.first().locator('img').boundingBox())!;
  expect(box.height).toBeGreaterThan(thumb.height * 2);
  expect(box.height).toBeGreaterThan(view.height * 0.5);
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(view.width);
  expect(box.y + box.height).toBeLessThanOrEqual(view.height);
  await expect(first.getByRole('button', { name: 'Previous scan' })).toBeDisabled();

  // Next by button, back by arrow key, and on a phone by a swipe.
  await first.getByRole('button', { name: 'Next scan' }).click();
  await expect(second).toBeVisible();
  await expect.poll(ratio).toBeCloseTo(2, 1);
  await page.keyboard.press('ArrowLeft');
  await expect(first).toBeVisible();
  if (isMobile) {
    const area = (await page.getByTestId('scan-view').boundingBox())!;
    const y = area.y + area.height * 0.3;
    await page.getByTestId('scan-view').evaluate((el, [from, to, at]) => {
      const fire = (type: string, x: number) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 7, pointerType: 'touch', clientX: x, clientY: at }));
      fire('pointerdown', from);
      fire('pointermove', (from + to) / 2);
      fire('pointerup', to);
    }, [area.x + area.width * 0.8, area.x + area.width * 0.2, y]);
    await expect(second).toBeVisible();
    await page.keyboard.press('ArrowLeft');
    await expect(first).toBeVisible();
  }

  // Back closes the large view only; the scans stay.
  await page.goBack();
  await expect(first).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: 'Scan to PDF' })).toBeVisible();
  await expect(list).toHaveCount(2);
  // So does its own Close.
  await page.getByRole('button', { name: 'View scan 2' }).click();
  await second.getByRole('button', { name: 'Close' }).click();
  await expect(second).toHaveCount(0);
  // Removing from the large view moves on to the page that is left, then to the list when none is.
  await page.getByRole('button', { name: 'View scan 1' }).click();
  await first.getByRole('button', { name: 'Remove' }).click();
  const last = page.getByRole('dialog', { name: 'Scan 1 of 1' });
  await expect(last).toBeVisible();
  await expect.poll(ratio).toBeCloseTo(2, 1);
  await expect(list).toHaveCount(1);
  await last.getByRole('button', { name: 'Turn and crop' }).click();
  await expect(page.getByTestId('crop-frame').locator('img')).toBeVisible();
  // Back steps out one layer at a time: editor, large view, and the dialog asks before dropping the scan.
  await page.goBack();
  await expect(page.getByRole('dialog', { name: 'Turn and crop' })).toHaveCount(0);
  await expect(last).toBeVisible();
  await page.goBack();
  await expect(last).toHaveCount(0);
  await page.goBack();
  await expect(page.getByRole('dialog', { name: 'Discard these scans?' })).toBeVisible();
});

/** Keeps count of the picture addresses the page hands out and has not given back: `held` on the window. */
const countPictures = () => {
  const w = window as unknown as { held: Set<string> };
  w.held = new Set();
  const [make, drop] = [URL.createObjectURL.bind(URL), URL.revokeObjectURL.bind(URL)];
  URL.createObjectURL = (o: Blob | MediaSource) => {
    const url = make(o);
    if (o instanceof Blob && o.type.startsWith('image/')) w.held.add(url);
    return url;
  };
  URL.revokeObjectURL = (url: string) => {
    w.held.delete(url);
    drop(url);
  };
};

test('a camera taken away by the system closes with a message and keeps the pages', async ({ page }) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const c = Object.assign(document.createElement('canvas'), { width: 320, height: 240 });
      const x = c.getContext('2d')!;
      setInterval(() => {
        x.fillStyle = '#246';
        x.fillRect(0, 0, 320, 240);
      }, 100);
      const stream = c.captureStream(10);
      (window as unknown as { track: MediaStreamTrack }).track = stream.getVideoTracks()[0];
      return stream;
    };
  });
  await openApp(page);
  await page.getByRole('button', { name: 'Scan', exact: true }).first().click();
  await page.getByRole('button', { name: 'Live camera' }).click();
  const camera = page.getByRole('dialog', { name: 'Camera' });
  await page.waitForFunction(() => (document.querySelector('video')?.videoWidth ?? 0) > 0);
  await camera.getByRole('button', { name: 'Capture page' }).click();
  await expect(page.getByTestId('camera-strip').getByRole('button')).toHaveCount(1, { timeout: 20_000 });
  // What the browser reports when Android hands the camera to another app.
  await page.evaluate(() => (window as unknown as { track: MediaStreamTrack }).track.dispatchEvent(new Event('ended')));
  await expect(camera).toHaveCount(0);
  await expect(page.getByText('The camera stopped. The pages you shot are kept. Open the camera again to go on.')).toBeVisible();
  await expect(page.getByTestId('scan-pages').getByRole('button', { name: 'View scan 1' })).toBeVisible();
});

test('closing the scanner while the camera is still starting leaves no camera on', async ({ page }) => {
  // A camera that takes its time, as it does while the system asks for permission.
  await page.addInitScript(() => {
    const w = window as unknown as { grant(): void; track?: MediaStreamTrack };
    navigator.mediaDevices.getUserMedia = () => new Promise((resolve) => {
      w.grant = () => {
        const stream = Object.assign(document.createElement('canvas'), { width: 64, height: 48 }).captureStream(5);
        [w.track] = stream.getVideoTracks();
        resolve(stream);
      };
    });
  });
  await openApp(page);
  await page.getByRole('button', { name: 'Scan', exact: true }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Scan to PDF' });
  await dialog.getByRole('button', { name: 'Live camera' }).click();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toHaveCount(0);
  await page.evaluate(() => (window as unknown as { grant(): void }).grant());
  await expect.poll(() => page.evaluate(() => (window as unknown as { track: MediaStreamTrack }).track.readyState)).toBe('ended');
  await expect(page.locator('video')).toHaveCount(0);
});

test('a page shot just before Done is in the PDF, and one shot just before the scanner is closed leaves no picture behind', async ({ page }) => {
  await page.addInitScript(countPictures);
  await page.addInitScript(() => {
    const w = window as unknown as { slow: number };
    w.slow = 0;
    // Looking for the page can be made slow, as on an old phone.
    const Real = window.Worker;
    window.Worker = class extends Real {
      postMessage(message: { op?: string }, transfer?: unknown) {
        if (message.op !== 'FIND_PAGE' || !w.slow) return super.postMessage(message, transfer as Transferable[]);
        setTimeout(() => super.postMessage(message, transfer as Transferable[]), w.slow);
      }
    };
  });
  const held = () => page.evaluate(() => (window as unknown as { held: Set<string> }).held.size);
  const slow = (ms: number) => page.evaluate((v) => {
    (window as unknown as { slow: number }).slow = v;
  }, ms);
  const camera = page.getByRole('dialog', { name: 'Camera' });
  const shutter = camera.getByRole('button', { name: 'Capture page' });
  const openCamera = async () => {
    await page.getByRole('button', { name: 'Scan', exact: true }).first().click();
    await page.getByRole('radio', { name: 'Original' }).click();
    await page.getByRole('button', { name: 'Live camera' }).click();
    await page.waitForFunction(() => (document.querySelector('video')?.videoWidth ?? 0) > 0);
  };
  await openApp(page);

  // Shot, then the scanner is closed before the page is ready: nothing of it stays in memory.
  await openCamera();
  await slow(1500);
  await shutter.click();
  await camera.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('dialog', { name: 'Scan to PDF' }).getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.waitForTimeout(2500);
  expect(await held()).toBe(0);

  // The second page is still being prepared when the user is done and builds the PDF.
  await slow(0);
  await openCamera();
  await shutter.click();
  await expect(page.getByTestId('camera-strip').getByRole('button')).toHaveCount(1, { timeout: 20_000 });
  await slow(1500);
  await shutter.click();
  await camera.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('button', { name: 'Create PDF' }).click();
  await expect(page.locator('[data-page-index]')).toHaveCount(2, { timeout: 20_000 });
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('scan pictures are released when a page is edited twice in a hurry, filtered, removed or discarded', async ({ page }) => {
  await page.addInitScript(countPictures);
  const held = () => page.evaluate(() => (window as unknown as { held: Set<string> }).held.size);
  const sheet = (w: number, h: number) => drawImage(page, '<body style="background:#e9e4d8">', w, h);
  const files = [await sheet(300, 600), await sheet(600, 300), await sheet(450, 450)].map((buffer, n) => ({ name: `${n}.jpg`, mimeType: 'image/jpeg', buffer }));
  await openApp(page);
  await page.getByRole('button', { name: 'Scan', exact: true }).first().click();
  await page.getByLabel('Choose images').setInputFiles(files);
  const list = page.getByTestId('scan-pages').locator('li');
  await expect(list).toHaveCount(3, { timeout: 20_000 });
  await expect.poll(held).toBe(3);
  await page.getByRole('radio', { name: 'B&W' }).click();
  await expect(page.getByTestId('job')).toHaveCount(0, { timeout: 20_000 });
  await expect.poll(held).toBe(3);
  await page.getByRole('button', { name: 'Remove scan 2' }).click();
  await expect.poll(held).toBe(2);
  // Done pressed twice before the first press has finished.
  await page.getByRole('button', { name: 'View scan 1' }).click();
  await page.getByRole('button', { name: 'Turn and crop' }).click();
  await expect(page.getByTestId('crop-frame').locator('img')).toBeVisible();
  await page.getByRole('button', { name: 'Turn', exact: true }).click();
  await page.getByRole('button', { name: 'Done' }).evaluate((b: HTMLElement) => {
    b.click();
    b.click();
  });
  await expect(page.getByRole('dialog', { name: 'Turn and crop' })).toHaveCount(0);
  await page.waitForTimeout(500);
  expect(await held()).toBe(2);
  await page.getByRole('dialog', { name: 'Scan 1 of 2' }).getByRole('button', { name: 'Close' }).click();
  await page.getByRole('dialog', { name: 'Scan to PDF' }).getByRole('button', { name: 'Close' }).first().click();
  await page.getByRole('button', { name: 'Discard' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(held).toBe(0);
});
