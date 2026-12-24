import { drag, drawImage, expect, letterPdf, openApp, pdf, readPdf, savePdf, test, tool } from './fixtures';
import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { PDFDocument, StandardFonts } from 'pdf-lib';

async function numbered(name: string, labels: string[]) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const l of labels) doc.addPage([595, 842]).drawText(l, { x: 80, y: 500, size: 90, font });
  return pdf(name, await doc.save());
}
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
