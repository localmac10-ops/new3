import type { DocContent, PageRef } from '../types/pdf';
import { buildPdf, type ReadSource } from '../core/pdfExporter';
import { renderPageBlob } from '../core/pdfLoader';
import type { JobContext } from '../workers/jobQueue';

export { movePages, nudgePages, rotatePages, duplicatePages } from './pageOrder';

/** Parses "1-3, 5, 8-" into zero-based page lists, one per comma-separated part. */
export function parseRanges(input: string, count: number): number[][] {
  const parts = input.split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0) throw new Error('Enter page ranges, for example 1-3, 5, 8-10.');
  return parts.map((part) => {
    const m = /^(\d+)?\s*(-)?\s*(\d+)?$/.exec(part);
    if (!m || (!m[1] && !m[3])) throw new Error(`"${part}" is not a page range.`);
    const from = m[1] ? Number(m[1]) : 1;
    const to = m[2] ? (m[3] ? Number(m[3]) : count) : from;
    if (from < 1 || to > count || from > to) throw new Error(`"${part}" is outside pages 1-${count}.`);
    return Array.from({ length: to - from + 1 }, (_, i) => from - 1 + i);
  });
}

export function everyN(count: number, n: number): number[][] {
  const out: number[][] = [];
  for (let i = 0; i < count; i += n) out.push(Array.from({ length: Math.min(n, count - i) }, (_, k) => i + k));
  return out;
}

export interface OutputFile {
  name: string;
  blob: Blob;
}

/** Splits into one PDF per group. Several files come back as one ZIP. */
export async function splitPdf(content: DocContent, read: ReadSource, groups: number[][], baseName: string, job: JobContext): Promise<OutputFile> {
  const files = await job.each(groups, async (group) => {
    const label = group.length === 1 ? `p${group[0] + 1}` : `p${group[0] + 1}-${group[group.length - 1] + 1}`;
    job.detail(label);
    const bytes = await buildPdf(content, read, { pages: group.map((i) => content.pages[i]) });
    return { name: `${baseName}-${label}.pdf`, blob: new Blob([bytes], { type: 'application/pdf' }) };
  });
  return files.length === 1 ? files[0] : zip(files, `${baseName}-split.zip`, job);
}

export async function pagesToImages(pages: PageRef[], format: 'jpeg' | 'png', dpi: number, baseName: string, job: JobContext): Promise<OutputFile> {
  const ext = format === 'jpeg' ? 'jpg' : 'png';
  const digits = String(pages.length).length;
  const files = await job.each(pages, async (page, i) => {
    job.detail(`Page ${i + 1}`);
    const blob = await renderPageBlob(page, dpi / 72, `image/${format}`, 0.9);
    return { name: `${baseName}-${String(i + 1).padStart(digits, '0')}.${ext}`, blob };
  });
  return files.length === 1 ? files[0] : zip(files, `${baseName}-images.zip`, job);
}

async function zip(files: OutputFile[], name: string, job: JobContext): Promise<OutputFile> {
  job.detail('Packing ZIP');
  const { default: JSZip } = await import('jszip');
  const z = new JSZip();
  // PDFs and JPEGs are already compressed; storing them saves battery.
  const used = new Set<string>();
  for (const f of files) {
    let unique = f.name;
    for (let i = 2; used.has(unique); i++) unique = f.name.replace(/(\.\w+)$/, `-${i}$1`);
    used.add(unique);
    z.file(unique, f.blob, { compression: 'STORE' });
  }
  return { name, blob: await z.generateAsync({ type: 'blob' }) };
}
