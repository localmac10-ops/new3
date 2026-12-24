// src/types/pdf.ts
export type DeviceTier = 'eco' | 'standard';
export type TierOverride = 'auto' | DeviceTier;
export type ActiveTool = 'select' | 'redact' | 'ocr' | 'compress' | 'text' | 'form' | 'pages';
export type CompressionPreset = 'lossless' | 'screen' | 'ebook' | 'high';
export type OcrLanguage = 'eng' | 'hin' | 'eng+hin';
export type ScanFilter = 'original' | 'magic' | 'bw';

export interface HardwareProfile {
  tier: DeviceTier;
  deviceMemoryGb: number | null;
  cpuCores: number;
  isIOSSafari: boolean;
  saveData: boolean;
  supportsOffscreenCanvas: boolean;
  prefersReducedMotion: boolean;
  maxLiveCanvases: number;
  maxViewportDpr: number;
  maxCanvasPixels: number;
  defaultRedactionDpi: 200 | 300;
  defaultOcrDpi: 190 | 260;
  thumbnailWidthPx: number;
  recommendedBatchSize: number;
  disableHeavyVisualEffects: boolean;
}

/** Normalized PDF user-space rectangle (bottom-left origin, 1/72 inch points) */
export interface PdfRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PageDescriptor {
  id: string;
  sourceDocId: string;
  sourcePageIndex: number;
  rotation: 0 | 90 | 180 | 270;
  widthPt: number;
  heightPt: number;
  deleted: boolean;
}

export interface RedactionBox {
  id: string;
  pageId: string;
  rect: PdfRect;
  fillColor: '#000000' | '#FFFFFF';
  label?: string;
  matchedText?: string;
}

export interface RedactionAuditResult {
  passed: boolean;
  auditedAt: number;
  pagesAudited: number;
  leakedSnippets: Array<{ pageNumber: number; leakedText: string }>;
  rasterDpiUsed: number;
  metadataStripped: boolean;
}

export interface InlineTextEdit {
  id: string;
  pageId: string;
  rect: PdfRect;
  originalText: string;
  newText: string;
  fontSizePt: number;
  fontFamily: 'Helvetica' | 'TimesRoman' | 'Courier' | 'NotoSans';
  textColorHex: string;
  sampledBgHex: string;
  lineHeightMultiplier: number;
  autoExpandHeight: boolean;
  isNewBlock: boolean;
}

export interface AnnotationOverlay {
  id: string;
  pageId: string;
  kind: 'highlight' | 'ink' | 'note';
  colorHex: string;
  opacity: number;
  rect?: PdfRect;                 // For highlight / note anchor
  points?: Array<{ x: number; y: number }>; // PDF points for freehand ink
  strokeWidthPt?: number;
  noteText?: string;
}

export interface FormFieldOverlay {
  id: string;
  pageId: string;
  fieldType: 'text' | 'checkbox' | 'date' | 'dropdown';
  name: string;
  rect: PdfRect;
  value: string | boolean;
  options?: string[];
  required?: boolean;
  fromExistingPdf?: boolean;
}

export interface SavedSignature {
  id: string;
  name: string;
  kind: 'vector' | 'image';
  svgPathData?: string;           // Normalized 0..1000 viewBox
  aspectRatio: number;
  pngDataUrl?: string;
  strokeColorHex: string;
  createdAt: number;
}

export interface SignaturePlacement {
  id: string;
  pageId: string;
  signatureId: string;
  rect: PdfRect;
  kind: 'vector' | 'image';
  svgPathData?: string;
  pngDataUrl?: string;
  strokeColorHex: string;
  strokeWidthPt: number;
}

export interface StampConfig {
  watermarkText?: string;
  watermarkOpacity: number;
  watermarkAngleDeg: number;
  pageNumberPosition?: 'none' | 'bottom-center' | 'bottom-right' | 'top-right';
  pageNumberFormat: 'Page {n} of {total}' | '{n} / {total}' | '{n}';
}

export type OperationDelta =
  | { kind: 'ADD_REDACTION'; item: RedactionBox }
  | { kind: 'REMOVE_REDACTION'; id: string }
  | { kind: 'COMMIT_REDACTIONS'; committedIds: string[]; newSourceDocId: string; audit: RedactionAuditResult }
  | { kind: 'ADD_TEXT_EDIT'; item: InlineTextEdit }
  | { kind: 'UPDATE_TEXT_EDIT'; id: string; prev: InlineTextEdit; next: InlineTextEdit }
  | { kind: 'REMOVE_TEXT_EDIT'; id: string }
  | { kind: 'ADD_ANNOTATION'; item: AnnotationOverlay }
  | { kind: 'REMOVE_ANNOTATION'; id: string }
  | { kind: 'UPSERT_FORM_FIELD'; item: FormFieldOverlay; prev?: FormFieldOverlay }
  | { kind: 'REMOVE_FORM_FIELD'; id: string }
  | { kind: 'ADD_SIGNATURE'; item: SignaturePlacement }
  | { kind: 'UPDATE_SIGNATURE'; id: string; prev: SignaturePlacement; next: SignaturePlacement }
  | { kind: 'REMOVE_SIGNATURE'; id: string }
  | { kind: 'ROTATE_PAGE'; pageId: string; deltaDeg: 90 | -90 }
  | { kind: 'DUPLICATE_PAGE'; sourcePageId: string; newPage: PageDescriptor; insertAfterIndex: number }
  | { kind: 'DELETE_PAGE'; pageId: string }
  | { kind: 'REORDER_PAGES'; prevOrder: string[]; nextOrder: string[] }
  | { kind: 'APPEND_PAGES'; pages: PageDescriptor[] }
  | { kind: 'SET_STAMP_CONFIG'; prev: StampConfig; next: StampConfig };

/* ---------- Additions ----------
 * Everything above is the agreed contract, unchanged. What follows is what the app needs on top of it.
 * Interfaces declared twice are merged by TypeScript, so each type still has one shape.
 */

export type Rotation = 0 | 90 | 180 | 270;
export type ViewBox = [number, number, number, number];
export type FontFamily = InlineTextEdit['fontFamily'];
export type FieldType = FormFieldOverlay['fieldType'];
export type NumberPosition = NonNullable<StampConfig['pageNumberPosition']>;

interface Upright {
  /** Which way is "up" for the content: the page rotation it was created under. */
  rot: Rotation;
}

export interface HardwareProfile {
  override: TierOverride;
}

export interface PageDescriptor {
  /** Visible area in PDF space. It need not start at 0,0. widthPt and heightPt are its size. */
  view: ViewBox;
  userUnit: number;
  /** The file's own /Rotate. `rotation` is what the user added on top. */
  baseRotation: Rotation;
}

export interface RedactionBox extends Upright {}

export interface InlineTextEdit extends Upright {
  /** Wrapped lines, computed once so preview and export always match. */
  lines: string[];
  /** Size after shrink-to-fit. Never larger than fontSizePt. */
  fittedSizePt: number;
  bold: boolean;
  italic: boolean;
  /** Where the original text was, painted over in sampledBgHex. Absent for new blocks. */
  coverRect?: PdfRect;
}

export interface AnnotationOverlay extends Upright {
  /** Highlight over several text lines: one box per line. `rect` surrounds them all. */
  lineRects?: PdfRect[];
}

export interface FormFieldOverlay extends Upright {
  multiline?: boolean;
}

export interface SignaturePlacement extends Upright {}

export interface RedactionAuditResult {
  checks: AuditCheck[];
  /** Same text still readable on pages that were not redacted (0-based). Not a failure: a prompt to look. */
  elsewhere: { term: string; pages: number[] }[];
}
export interface AuditCheck {
  label: string;
  ok: boolean;
  detail: string;
}

export interface StampConfig {
  watermarkSizePt: number;
  watermarkColorHex: string;
  /** Repeats the watermark across the page. */
  watermarkTiled: boolean;
  pageNumberSizePt: number;
  pageNumberStart: number;
  pageNumberSkipFirst: boolean;
  pageNumberColorHex: string;
}

/** OCR and compression rewrite the file. The new one replaces everything, and undo brings the old one back. */
export type DocDelta = OperationDelta | { kind: 'REPLACE_SOURCE'; newSourceDocId: string };

export interface SourceMeta {
  id: string;
  name: string;
  size: number;
  /** The file's own pages in their original order. */
  pages: PageDescriptor[];
  /** Key of the PDF bytes in blob storage. Bytes never stay in JS heap. */
  blobKey: string;
}

/** Everything needed to rebuild the document. Small: bytes are referenced by blob key. */
export interface DocContent {
  sources: Record<string, SourceMeta>;
  primaryId: string;
  /** Includes deleted pages. Use livePages() for what the reader sees. */
  pages: PageDescriptor[];
  redactions: RedactionBox[];
  textEdits: InlineTextEdit[];
  annotations: AnnotationOverlay[];
  /** New fields, and answers typed into the PDF's own fields (fromExistingPdf). */
  formFields: FormFieldOverlay[];
  signatures: SignaturePlacement[];
  stamps: StampConfig;
}

/** Anything that sits on a page, together with the list it lives in. */
export type Layer = 'redactions' | 'textEdits' | 'annotations' | 'formFields' | 'signatures';
export type Placed = { [L in Layer]: { layer: L; item: DocContent[L][number] } }[Layer];

/** A line of text already on the page. */
export interface TextLine {
  text: string;
  rect: PdfRect;
  rot: Rotation;
  size: number;
  fontFamily: FontFamily;
  bold: boolean;
  italic: boolean;
}

/** One widget of a form field that is already in the PDF. */
export interface FormField {
  name: string;
  type: FieldType | 'radio';
  rect: PdfRect;
  value: string;
  /** Radio/checkbox: the value this widget stands for. */
  exportValue: string;
  options: { value: string; label: string }[];
  multiline: boolean;
  readOnly: boolean;
  required: boolean;
  maxLen: number;
  /** Date fields: how the PDF writes the date, for example "dd/mm/yyyy". */
  dateFormat: string | null;
}
