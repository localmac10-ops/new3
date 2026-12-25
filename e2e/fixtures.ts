import { expect, test as base, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';

export interface Upload {
  name: string;
  mimeType: string;
  buffer: Buffer;
}
export const pdf = (name: string, bytes: Uint8Array): Upload => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });

/** Three-page letter with a heading, personal details and form fields. */
export async function letterPdf(): Promise<Upload> {
  const doc = await PDFDocument.create();
  doc.setTitle('Rental agreement');
  doc.setAuthor('Asha Verma');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  for (let n = 1; n <= 3; n++) {
    const page = doc.addPage([595, 842]);
    page.drawText(n === 1 ? 'Rental agreement' : `Section ${n}`, { x: 60, y: 760, size: 26, font: bold, color: rgb(0.08, 0.1, 0.16) });
    const lines = n === 1
      ? ['Between Asha Verma and Rohan Mehta, signed in Pune.', 'Tenant PAN ABCDE1234F, phone 98765 43210.', 'Write to asha.verma@example.in with questions.', 'The monthly rent is 18,500 rupees, due on the fifth.']
      : [`The tenant keeps the rooms in good repair.`, `Notice period is ${n} months for either side.`, 'Asha Verma keeps one spare key.'];
    lines.forEach((t, i) => page.drawText(t, { x: 60, y: 700 - i * 26, size: 13, font, color: rgb(0.15, 0.17, 0.22) }));
    for (let i = 0; i < 9; i++) page.drawText('Either party may end this agreement in writing, with notice as set out above.', { x: 60, y: 540 - i * 20, size: 11, font, color: rgb(0.35, 0.37, 0.42) });
    if (n === 1) {
      const form = doc.getForm();
      const name = form.createTextField('tenant');
      name.addToPage(page, { x: 60, y: 270, width: 240, height: 24, borderWidth: 1 });
      const ok = form.createCheckBox('agree');
      ok.addToPage(page, { x: 60, y: 230, width: 18, height: 18, borderWidth: 1 });
      const city = form.createDropdown('city');
      city.addOptions(['Pune', 'Mumbai', 'Delhi']);
      city.addToPage(page, { x: 330, y: 270, width: 140, height: 24, borderWidth: 1 });
    }
  }
  return pdf('agreement.pdf', await doc.save());
}

/** Draws an HTML snippet and returns it as an image. */
export async function drawImage(page: Page, html: string, w: number, h: number, type: 'jpeg' | 'png' = 'jpeg'): Promise<Buffer> {
  const tab = await page.context().newPage();
  await tab.setViewportSize({ width: w, height: h });
  const deva = (await readFile('public/fonts/NotoSansDevanagari-Regular.ttf')).toString('base64');
  await tab.setContent(`<style>@font-face{font-family:Deva;src:url(data:font/ttf;base64,${deva})}body{margin:0;background:#fff;color:#111;font-family:'Liberation Sans',Deva,sans-serif}</style>${html}`);
  await tab.evaluate(() => document.fonts.load('20px Deva', 'क').then(() => document.fonts.ready));
  const image = await tab.screenshot({ type, ...(type === 'jpeg' ? { quality: 95 } : {}) });
  await tab.close();
  return image;
}

export async function imagePdf(name: string, jpeg: Buffer, w = 595, h = 842): Promise<Upload> {
  const doc = await PDFDocument.create();
  const img = await doc.embedJpg(jpeg);
  doc.addPage([w, h]).drawImage(img, { x: 0, y: 0, width: w, height: h });
  return pdf(name, await doc.save());
}

/**
 * Every test fails on page errors, console errors and any request that leaves this origin.
 * Allowed: failed fetches while a test is offline, and Tesseract's own notes about old parameters.
 */
export const test = base.extend<{ guard: void }>({
  guard: [async ({ page, context, baseURL }, use) => {
    const problems: string[] = [];
    const home = new URL(baseURL ?? 'http://localhost:4173').origin;
    context.on('request', (r) => {
      const url = new URL(r.url());
      if (/^https?:$/.test(url.protocol) && url.origin !== home) problems.push(`external request: ${r.url()}`);
    });
    page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
    page.on('console', (m) => {
      if (m.type() === 'error' && !/ERR_INTERNET_DISCONNECTED|Parameter not found/.test(m.text())) problems.push(`console: ${m.text()}`);
    });
    await use();
    expect(problems).toEqual([]);
  }, { auto: true }],
});
export { expect };

export async function openApp(page: Page, files?: Upload | Upload[]): Promise<void> {
  await page.goto('/');
  if (!files) return;
  await page.getByTestId('file-input').setInputFiles(files);
  await expect(page.locator('[data-page-index="0"] canvas')).toBeVisible();
}

export async function tool(page: Page, label: string): Promise<void> {
  const nav = page.getByRole('navigation', { name: 'Tools' });
  const direct = nav.getByRole('button', { name: label, exact: true });
  if (await direct.count()) return direct.click();
  // On a phone, related tools share a dock slot and appear as tabs in the sheet.
  const slot = { 'Edit text': 'Edit', 'Mark up': 'Edit', Forms: 'Sign', Stamp: 'Pages' }[label];
  if (!slot) throw new Error(`no such tool: ${label}`);
  const dock = nav.getByRole('button', { name: slot, exact: true });
  if ((await dock.getAttribute('aria-pressed')) !== 'true') await dock.click();
  await page.locator('[data-snap]').getByRole('button', { name: label, exact: true }).click();
}

/** Screen position of a point given in display points of a page. */
export async function at(page: Page, index: number, x: number, y: number, pageWidth = 595): Promise<{ x: number; y: number }> {
  if (index === 0) await page.getByTestId('viewport').evaluate((el) => el.scrollTo(0, 0));
  const box = await page.locator(`[data-page-index="${index}"]`).boundingBox();
  if (!box) throw new Error('page not laid out');
  const k = box.width / pageWidth;
  return { x: box.x + x * k, y: box.y + y * k };
}

export async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.mouse.up();
}

export async function savePdf(page: Page, options: string[] = []): Promise<Buffer> {
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Save PDF' });
  for (const o of options) await dialog.getByText(o, { exact: true }).click();
  const button = dialog.getByRole('button', { name: /^Download, / });
  await expect(button).toBeEnabled();
  const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
  return readFile(await download.path());
}

/** Reads a saved file with pdf.js, independent of the library that wrote it. */
export async function readPdf(bytes: Uint8Array) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
  const doc = await task.promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const text = (await page.getTextContent()).items.map((t) => ('str' in t ? t.str + (t.hasEOL ? '\n' : '') : '')).join('');
    pages.push({ text, rotate: page.rotate, view: page.view, annotations: (await page.getAnnotations()) as Record<string, any>[] });
  }
  const info = (await doc.getMetadata()).info as Record<string, unknown>;
  await task.destroy();
  return { pages, info };
}

/** One big label per page. */
export async function numbered(name: string, labels: string[]) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const l of labels) doc.addPage([595, 842]).drawText(l, { x: 80, y: 500, size: 90, font });
  return pdf(name, await doc.save());
}
