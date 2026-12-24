// src/types/workers.ts
export type ImagePrepRequest =
  | {
      id: string;
      op: 'OCR_PREPROCESS';
      width: number;
      height: number;
      rgbaBuffer: ArrayBuffer;
      applyOtsu: boolean;
      applyDeskew: boolean;
    }
  | {
      id: string;
      op: 'SCAN_FILTER';
      width: number;
      height: number;
      rgbaBuffer: ArrayBuffer;
      filter: 'original' | 'magic' | 'bw';
    };

export type ImagePrepResponse =
  | {
      id: string;
      ok: true;
      width: number;
      height: number;
      rgbaBuffer: ArrayBuffer;
      skewAngleDeg?: number;
      otsuThreshold?: number;
    }
  | { id: string; ok: false; error: string };

export type OcrWorkerRequest =
  | { id: string; op: 'INIT'; lang: 'eng' | 'hin' | 'eng+hin'; langBuffers: Record<string, ArrayBuffer> }
  | { id: string; op: 'RECOGNIZE_PAGE'; pageNumber: number; pngBuffer: ArrayBuffer }
  | { id: string; op: 'TERMINATE' };

export type OcrWorkerResponse =
  | { id: string; op: 'READY' }
  | { id: string; op: 'PROGRESS'; pageNumber: number; percent: number; status: string }
  | {
      id: string;
      op: 'PAGE_RESULT';
      pageNumber: number;
      fullText: string;
      confidence: number;
      words: Array<{ text: string; bbox: { x0: number; y0: number; x1: number; y1: number }; confidence: number }>;
    }
  | { id: string; op: 'ERROR'; error: string };

/* ---------- Additions: what this app needs beyond the contract above ---------- */

/** Cuts a photographed signature out of its paper. Answered with the cropped size. */
export type SignatureCutoutRequest = Pick<Extract<ImagePrepRequest, { op: 'SCAN_FILTER' }>, 'id' | 'width' | 'height' | 'rgbaBuffer'> & { op: 'SIGNATURE_CUTOUT' };

/** One language model. */
export type OcrLang = 'eng' | 'hin';

type PageResult = Extract<OcrWorkerResponse, { op: 'PAGE_RESULT' }>;
/** A word box alone hides the baseline, which the searchable text layer has to sit on. */
export type OcrWord = PageResult['words'][number] & {
  /** Words of one text line share a number. */
  line: number;
  baselineY: number;
  lineHeight: number;
};
export type OcrPageResult = Omit<PageResult, 'words'> & { words: OcrWord[] };
