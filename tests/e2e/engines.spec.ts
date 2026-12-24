import { at, drag, drawImage, expect, imagePdf, letterPdf, openApp, readPdf, savePdf, test, tool } from './fixtures';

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
  await expect(report).toContainText('Audit passed', { timeout: 30_000 });
  await expect(report).toContainText('Marked areas are solid black');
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
  const out = await readPdf(await savePdf(page));
  expect(out.pages[0].text).toBe('');
  expect(out.pages[1].text).toContain('good repair');
});

test('OCR makes a Hindi and English scan searchable, offline after the first use', async ({ page, context }) => {
  test.setTimeout(120_000);
  const scan = await drawImage(page, `<div style="padding:110px 90px;font-size:40px;line-height:1.9;transform:rotate(1.6deg)">
    <b>Electricity bill</b><br>Customer number 48213<br>भारत सरकार<br>बिजली का बिल<br>Amount due 1250 rupees</div>`, 1000, 1414);
  await openApp(page, await imagePdf('scan.pdf', scan));
  await tool(page, 'OCR');
  await page.getByRole('button', { name: 'Recognise text' }).click();
  const text = page.getByRole('textbox', { name: 'Recognised text' });
  await expect(text).toHaveValue(/Electricity bill/, { timeout: 90_000 });
  await expect(text).toHaveValue(/48213/);
  await expect(text).toHaveValue(/भारत सरकार/);
  const out = await readPdf(await savePdf(page));
  expect(out.pages[0].text).toContain('Customer number 48213');
  expect(out.pages[0].text.replace(/ +/g, ' ')).toContain('भारत सरकार');

  await context.setOffline(true);
  await page.getByText('Skip pages with text').click();
  await page.getByRole('button', { name: 'Recognise text' }).click();
  await expect(text).toHaveValue(/Amount due 1250/, { timeout: 60_000 });
});

test('compresses photos with real numbers, a comparison and never a bigger file', async ({ page }) => {
  const photo = await drawImage(page, `<canvas id=c width=1600 height=2200></canvas><script>
    const x=c.getContext('2d'),g=x.createLinearGradient(0,0,1600,2200);g.addColorStop(0,'#2b5876');g.addColorStop(1,'#e8b86d');x.fillStyle=g;x.fillRect(0,0,1600,2200);
    const d=x.getImageData(0,0,1600,2200);let s=7;for(let i=0;i<d.data.length;i++){s=(s*16807)%2147483647;if(i%4<3)d.data[i]+=(s%40)-20}x.putImageData(d,0,0);
    x.fillStyle='#fff';x.font='120px Liberation Sans';x.fillText('Quarterly report',200,400)</script>`, 1600, 2200);
  const source = await imagePdf('photo.pdf', photo);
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
  await openApp(page);
  await page.getByRole('button', { name: 'Scan', exact: true }).click();
  const files = [1, 2].map((n) => ({ name: `${n}.jpg`, mimeType: 'image/jpeg', buffer: photo }));
  await page.getByRole('dialog').getByLabel('Choose images').setInputFiles(files);
  await expect(page.getByTestId('scan-pages').locator('li')).toHaveCount(2);
  await page.getByRole('radio', { name: 'B&W' }).click();
  await expect(page.getByTestId('job')).toHaveCount(0);
  await page.getByRole('button', { name: 'Create PDF' }).click();
  await expect(page.locator('[data-page-index]')).toHaveCount(2);
  const [p] = (await readPdf(await savePdf(page))).pages;
  expect(p.view.map(Math.round)).toEqual([0, 0, 595, 842]);
});

test('live camera captures pages', async ({ page }) => {
  await openApp(page);
  await page.getByRole('button', { name: 'Scan', exact: true }).click();
  await page.getByRole('button', { name: 'Live camera' }).click();
  await page.waitForFunction(() => (document.querySelector('video')?.videoWidth ?? 0) > 0);
  await page.getByRole('button', { name: 'Capture page' }).click();
  await expect(page.getByText('1 page', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Close camera' }).click();
  await page.getByRole('button', { name: 'Create PDF' }).click();
  await expect(page.locator('[data-page-index="0"] canvas')).toBeVisible();
});
