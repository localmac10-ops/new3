/** Rectangles live in PDF user space: points, origin bottom-left, page unrotated. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type Rotation = 0 | 90 | 180 | 270;
export type ViewBox = [number, number, number, number];

export interface SourceMeta {
  id: string;
  name: string;
  size: number;
  pageCount: number;
  /** Key of the PDF bytes in blob storage. Bytes never stay in JS heap. */
  blobKey: string;
}

export interface PageRef {
  id: string;
  sourceId: string;
  sourceIndex: number;
  view: ViewBox;
  userUnit: number;
  baseRotation: Rotation;
  /** Rotation added by the user on top of baseRotation. */
  rotation: Rotation;
}

export type FontKind = 'sans' | 'serif' | 'mono';

interface ObjectBase {
  id: string;
  pageId: string;
  rect: Rect;
  /** Which way is "up" for the content: the page rotation it was created under. */
  rot: Rotation;
}

export interface RedactObject extends ObjectBase {
  kind: 'redact';
  /** Text found under the mark. Used by the audit to look for leftovers. */
  terms: string[];
}
export interface TextObject extends ObjectBase {
  kind: 'text';
  text: string;
  /** Wrapped lines, computed once so preview and export always match. */
  lines: string[];
  size: number;
  /** Size asked for; `size` can be smaller after shrink-to-fit. */
  wantedSize: number;
  font: FontKind;
  bold: boolean;
  italic: boolean;
  color: string;
  /** Set when this replaces existing page text. */
  cover: { rect: Rect; color: string; original: string } | null;
}
export interface HighlightObject extends ObjectBase {
  kind: 'highlight';
  rects: Rect[];
  color: string;
}
export interface InkObject extends ObjectBase {
  kind: 'ink';
  /** Flat x,y pairs per stroke, relative to rect origin. */
  strokes: number[][];
  width: number;
  color: string;
}
export interface NoteObject extends ObjectBase {
  kind: 'note';
  text: string;
  color: string;
}
export interface SignatureObject extends ObjectBase {
  kind: 'signature';
  /** Filled outline, y down, inside a viewW x viewH box. */
  path: string;
  viewW: number;
  viewH: number;
  color: string;
}
export interface ImageObject extends ObjectBase {
  kind: 'image';
  /** PNG data URL. Small by construction (cropped signature). */
  png: string;
}
export type FieldType = 'text' | 'checkbox' | 'dropdown';
export interface FieldObject extends ObjectBase {
  kind: 'field';
  fieldType: FieldType;
  name: string;
  options: string[];
  multiline: boolean;
  value: string;
}

export type PdfObject =
  | RedactObject
  | TextObject
  | HighlightObject
  | InkObject
  | NoteObject
  | SignatureObject
  | ImageObject
  | FieldObject;

export interface Watermark {
  text: string;
  size: number;
  opacity: number;
  angle: number;
  color: string;
  tiled: boolean;
}
export type NumberPosition = 'tl' | 'tc' | 'tr' | 'bl' | 'bc' | 'br';
export interface PageNumbering {
  /** `{n}` is the page number, `{total}` the last number. */
  format: string;
  position: NumberPosition;
  size: number;
  start: number;
  skipFirst: boolean;
  color: string;
}
export interface Stamps {
  watermark: Watermark | null;
  numbering: PageNumbering | null;
}

/** Everything needed to rebuild the document. Small: bytes are referenced by blob key. */
export interface DocContent {
  sources: Record<string, SourceMeta>;
  primaryId: string;
  pages: PageRef[];
  objects: PdfObject[];
  formValues: Record<string, string>;
  stamps: Stamps;
}

export interface TextLine {
  text: string;
  rect: Rect;
  rot: Rotation;
  size: number;
  font: FontKind;
  bold: boolean;
  italic: boolean;
}

export interface FormField {
  name: string;
  type: FieldType | 'radio';
  rect: Rect;
  value: string;
  /** Radio/checkbox: the value this widget stands for. */
  exportValue: string;
  options: { value: string; label: string }[];
  multiline: boolean;
  readOnly: boolean;
  maxLen: number;
}
