import { at, drag, drawImage, expect, letterPdf, openApp, readPdf, savePdf, test, tool } from './fixtures';

test('rewrites a line in Hindi, then undo and redo', async ({ page }) => {
  await openApp(page, await letterPdf());
  await tool(page, 'Edit text');
  const p = await at(page, 0, 150, 142);
  await expect(page.locator('[data-page-index="0"] [data-line]').first()).toBeAttached();
  await page.mouse.click(p.x, p.y);
  const box = page.getByRole('textbox', { name: 'Text' });
  await expect(box).toHaveValue(/^Between Asha Verma/);
  await box.fill('किरायेदार आशा वर्मा, पुणे');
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
  expect((await readPdf(await savePdf(page))).pages[0].text.replace(/\s+/g, ' ')).toContain('Received with thanks');
});

test('highlights, draws and leaves a note as standard annotations', async ({ page }) => {
  await openApp(page, await letterPdf());
  await tool(page, 'Mark up');
  await drag(page, await at(page, 0, 65, 140), await at(page, 0, 250, 166));
  await expect(page.locator('[data-object="highlight"]')).toHaveCount(1);
  await page.getByRole('radio', { name: 'Pen' }).click();
  await drag(page, await at(page, 0, 300, 60), await at(page, 0, 420, 110));
  await expect(page.locator('[data-object="ink"]')).toHaveCount(1);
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
  await expect(page.getByRole('button', { name: 'Use this signature' })).toHaveCount(1);
  expect((await savePdf(page)).length).toBeGreaterThan(1000);
});

test('cuts a signature out of a photo', async ({ page }) => {
  const photo = await drawImage(page, '<body style="background:#cfcac0"><svg width="600" height="300"><path d="M80 200C140 40 180 60 190 200S260 60 300 180 420 90 520 140" fill="none" stroke="#1c2a5a" stroke-width="7"/></svg>', 600, 300);
  await openApp(page, await letterPdf());
  await tool(page, 'Sign');
  await page.getByLabel('Signature photo').setInputFiles({ name: 'sig.jpg', mimeType: 'image/jpeg', buffer: photo });
  await expect(page.getByRole('button', { name: 'Use this signature' })).toHaveCount(1);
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
  const live = (await readPdf(await savePdf(page))).pages[0].annotations.filter((a) => a.subtype === 'Widget');
  expect(Object.fromEntries(live.map((a) => [a.fieldName, String(a.fieldValue)]))).toEqual({ tenant: 'Asha Verma', agree: 'Yes', city: 'Mumbai', landlord: 'Rohan Mehta' });
  const flat = (await readPdf(await savePdf(page, ['Flatten form fields']))).pages[0];
  expect(flat.annotations.filter((a) => a.subtype === 'Widget')).toHaveLength(0);
  for (const t of ['Mumbai', 'Rohan Mehta']) expect(flat.text).toContain(t);
});

test('stamps watermark and page numbers', async ({ page }) => {
  await openApp(page, await letterPdf());
  await tool(page, 'Stamp');
  await page.getByText('Watermark', { exact: true }).click();
  await page.getByRole('textbox', { name: 'Watermark text' }).fill('DRAFT ₹');
  await page.getByText('Page numbers', { exact: true }).click();
  await page.getByLabel(/^Format/).fill('{n} of {total}');
  await page.getByText('Skip the first page').click();
  const { pages, info } = await readPdf(await savePdf(page, ['Remove metadata']));
  expect(pages[0].text).toContain('DRAFT ₹');
  expect(pages[0].text).not.toMatch(/of \d$/);
  expect(pages[2].text).toContain('2 of 2');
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
