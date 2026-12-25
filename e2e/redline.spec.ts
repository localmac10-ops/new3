import JSZip from 'jszip';
import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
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
  await drafts.getByRole('button', { name: 'Delete draft second' }).click();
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
  await expect(page.getByRole('alert')).toContainText('not a valid PDF');
  await page.getByTestId('file-input').setInputFiles({ name: 'x.docx', mimeType: 'application/msword', buffer: Buffer.from('x') });
  await expect(page.getByText('Only PDF, JPEG, PNG and WebP')).toBeVisible();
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

  await result.getByRole('button', { name: 'Keep editing it' }).click();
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

  await result.getByRole('button', { name: 'Keep editing it' }).click();
  await expect(page.getByRole('button', { name: 'Undo' })).toBeEnabled();
  await page.getByRole('radio', { name: /^High/ }).click();
  await page.getByRole('region', { name: 'Compress' }).getByRole('button', { name: 'Compress', exact: true }).click();
  await expect(result).toContainText('left untouched', { timeout: 30_000 });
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
  await page.getByRole('button', { name: 'Turn or crop scan 1' }).click();
  const frame = page.getByTestId('crop-frame');
  await expect(frame.locator('img')).toBeVisible();
  await page.getByRole('button', { name: 'Turn', exact: true }).click();
  await expect.poll(() => frame.locator('img').evaluate((i: HTMLImageElement) => i.naturalWidth / i.naturalHeight)).toBeCloseTo(0.75, 2);
  const box = (await frame.boundingBox())!;
  await drag(page, { x: box.x, y: box.y }, { x: box.x + 1, y: box.y + box.height * 0.55 });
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
  // Leaving with scans asks first.
  await page.getByRole('dialog', { name: 'Scan to PDF' }).getByRole('button', { name: 'Close' }).first().click();
  await page.getByRole('button', { name: 'Keep scanning' }).click();
  await page.getByRole('button', { name: 'Create PDF' }).click();
  await expect(page.locator('[data-page-index="0"] canvas')).toBeVisible();
});

test('live camera captures pages', async ({ page }) => {
  await openApp(page);
  await page.getByRole('button', { name: 'Scan', exact: true }).first().click();
  await page.getByRole('button', { name: 'Live camera' }).click();
  await page.waitForFunction(() => (document.querySelector('video')?.videoWidth ?? 0) > 0);
  await page.getByRole('button', { name: 'Capture page' }).click();
  await expect(page.getByText('1 page', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Close camera' }).click();
  await page.getByRole('button', { name: 'Create PDF' }).click();
  await expect(page.locator('[data-page-index="0"] canvas')).toBeVisible();
});
