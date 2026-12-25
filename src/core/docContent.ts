import type { AnnotationOverlay, DocContent, PageDescriptor, PdfRect, Placed, SourceMeta, StampConfig } from '../types/pdf';

export const NO_STAMPS: StampConfig = {
  watermarkOpacity: 0.15, watermarkAngleDeg: 45, watermarkSizePt: 64, watermarkColorHex: '#E5283C', watermarkTiled: false,
  pageNumberPosition: 'none', pageNumberFormat: '{n} / {total}', pageNumberSizePt: 10, pageNumberStart: 1,
  pageNumberSkipFirst: false, pageNumberColorHex: '#374151',
};
export const NO_PAGES: PageDescriptor[] = [];
/** Signature paths are stored this wide, whatever the size of the pad they were drawn on. */
export const SIGNATURE_VIEW = 1000;

/** The pages of one source, with nothing edited yet. */
export function untouched(sources: Record<string, SourceMeta>, id: string): DocContent {
  return {
    sources, primaryId: id, pages: sources[id].pages,
    redactions: [], textEdits: [], annotations: [], formFields: [], signatures: [], stamps: NO_STAMPS,
  };
}

const live = new WeakMap<PageDescriptor[], PageDescriptor[]>();

/** Pages the reader sees. The same list comes back until the pages change. */
export function livePages({ pages }: Pick<DocContent, 'pages'>): PageDescriptor[] {
  let kept = live.get(pages);
  if (!kept) {
    kept = pages.some((p) => p.deleted) ? pages.filter((p) => !p.deleted) : pages;
    live.set(pages, kept);
  }
  return kept;
}

/** Everything drawn on pages, in painting order. Answers in existing form fields are drawn by the form itself. */
export function placedItems(c: DocContent): Placed[] {
  return [
    ...c.textEdits.map((item) => ({ layer: 'textEdits' as const, item })),
    ...c.signatures.map((item) => ({ layer: 'signatures' as const, item })),
    ...c.annotations.map((item) => ({ layer: 'annotations' as const, item })),
    ...c.formFields.filter((f) => !f.fromExistingPdf).map((item) => ({ layer: 'formFields' as const, item })),
    ...c.redactions.map((item) => ({ layer: 'redactions' as const, item })),
  ];
}

/** Redaction marks on pages that still exist. */
export function liveMarks(c: DocContent): DocContent['redactions'] {
  const ids = new Set(livePages(c).map((p) => p.id));
  return c.redactions.filter((r) => ids.has(r.pageId));
}

/** Ink has no box of its own: it is wherever its points are. */
export function annotationRect(a: AnnotationOverlay): PdfRect {
  if (a.rect) return a.rect;
  const pad = (a.strokeWidthPt ?? 0) / 2 + 1;
  const xs = (a.points ?? []).map((p) => p.x);
  const ys = (a.points ?? []).map((p) => p.y);
  const [x, y] = [Math.min(...xs) - pad, Math.min(...ys) - pad];
  return { x, y, width: Math.max(...xs) + pad - x, height: Math.max(...ys) + pad - y };
}

export const placedRect = (p: Placed): PdfRect => (p.layer === 'annotations' ? annotationRect(p.item) : p.item.rect);

/** Answers to the PDF's own fields are stored per file and field name. */
export const existingFieldId = (sourceDocId: string, name: string) => `${sourceDocId}:${name}`;
