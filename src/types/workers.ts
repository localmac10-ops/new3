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

/** A four-cornered area of an image: top left, top right, bottom right, bottom left, each 0..1 from the image's top left. */
type Quad = import('../core/docDetect').Quad;

/** Pulls the area inside `quad` straight to `outWidth` by `outHeight` pixels, then filters it. Answered with the new size. */
export type ScanWarpRequest = Pick<Extract<ImagePrepRequest, { op: 'SCAN_FILTER' }>, 'id' | 'width' | 'height' | 'rgbaBuffer' | 'filter'> & { op: 'SCAN_WARP'; quad: Quad; outWidth: number; outHeight: number };

/** Looks for a sheet of paper in a small photo. */
export type PageFindRequest = Pick<SignatureCutoutRequest, 'id' | 'width' | 'height' | 'rgbaBuffer'> & { op: 'FIND_PAGE' };
/** `quad` is null when no sheet stands out. */
export type PageFindResponse = { id: string; ok: true; quad: Quad | null };

/** A camera frame handed over as it is. The worker reads the pixels itself, so the page that shows the camera does none of that work. */
type Frame = Pick<PageFindRequest, 'id'> & { frame: VideoFrame };
/** Looks for a sheet of paper in a camera frame, on a copy `side` pixels long. Answered like FIND_PAGE. */
export type FrameFindRequest = Frame & { op: 'FIND_PAGE_IN_FRAME'; side: number };
/**
 * Turns a camera frame, drawn `width` by `height` pixels, into a page: looks for the sheet on a copy `side` pixels long,
 * cuts it out, pulls it straight and filters it. The result holds at most `maxPixels` pixels.
 */
export type FrameScanRequest = Frame & Pick<ScanWarpRequest, 'width' | 'height' | 'filter'> & { op: 'SCAN_FRAME'; side: number; maxPixels: number };
/** `original` is the whole frame as a JPEG and `result` the finished page. They are the same picture when nothing was cut or filtered. `quad` is null when no sheet stands out. */
export type FrameScanResponse = { id: string; ok: true; original: Blob; result: Blob; quad: Quad | null };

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
