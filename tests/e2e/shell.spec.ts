import { expect, letterPdf, openApp, readPdf, savePdf, test, tool } from './fixtures';

test('start screen shows what the app does and becomes offline ready', async ({ page }) => {
  await openApp(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Every PDF job. Nothing leaves this device.');
  await expect(page.getByTestId('pwa-status')).toContainText('Offline Ready', { timeout: 20_000 });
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
  await page.getByRole('button', { name: 'Run self-test' }).click();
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
  await page.getByRole('radio', { name: 'Full' }).click();
  await expect(hud).toContainText('of 5 allowed');
  await page.getByRole('radio', { name: 'Eco Mode' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-hardware-tier', 'eco');
  await expect(hud).toContainText(/[12] of 2 allowed/);
  await expect(hud).toContainText('4.2 megapixels');
  await expect(page.getByTestId('storage')).toContainText('MB');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-hardware-tier', 'eco');
});

test('long documents never hold more live canvases than the tier allows', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('redline_tier_override', 'eco'));
  const { PDFDocument, StandardFonts } = await import('pdf-lib');
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= 60; i++) doc.addPage([595, 842]).drawText(`Page number ${i}`, { x: 60, y: 700, size: 24, font });
  await openApp(page, { name: 'long.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await doc.save()) });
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
  await page.getByTestId('file-input').setInputFiles('tests/e2e/locked.pdf');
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
  await page.getByTestId('file-input').setInputFiles('tests/e2e/locked-form.pdf');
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
