import type { OcrLanguage, ScanFilter } from './pdf';

/** `original` never reaches the worker. */
export type AppliedFilter = Exclude<ScanFilter, 'original'>;

export type ImagePrepOp =
  | { op: 'ocr' }
  | { op: 'scan'; filter: AppliedFilter }
  | { op: 'signature' };

export type ImagePrepRequest = ImagePrepOp & {
  id: number;
  width: number;
  height: number;
  /** RGBA pixels, transferred. */
  buffer: ArrayBuffer;
};

export type ImagePrepResponse =
  | {
      id: number;
      ok: true;
      width: number;
      height: number;
      /** `ocr`: one gray byte per pixel. Others: RGBA. */
      buffer: ArrayBuffer;
      /** `ocr`: skew removed from the image, in degrees. */
      angle: number;
    }
  | { id: number; ok: false; error: string };

/** One language model. */
export type OcrLang = Exclude<OcrLanguage, 'eng+hin'>;

/** One recognised word. Points are in the pixels of the image that was passed in, before deskew. */
export interface OcrWord {
  text: string;
  /** Baseline start and end. */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  height: number;
  confidence: number;
}
export interface OcrPageResult {
  lines: OcrWord[][];
  text: string;
  confidence: number;
}
