/**
 * The bridge to the Android app. The app shell puts `window.Capacitor` in place before the page runs.
 * In a browser it is missing: isNative() is false and nothing else here should be called.
 * File and Back calls go to the RedlineFiles plugin on the Java side; the bar icons go to Capacitor's own SystemBars.
 */

interface CapacitorBridge {
  isNativePlatform(): boolean;
  /** Rejects with an Error when the Java side rejects the call. */
  nativePromise<T>(plugin: string, method: string, options: object): Promise<T>;
  /** Turns an absolute file path into a same-origin URL the page may fetch. */
  convertFileSrc(path: string): string;
}

interface IncomingFile {
  name: string;
  mime: string;
  path: string;
  size: number;
}

export interface Incoming {
  files: File[];
  /** Names of files that were handed over but could not be read. */
  unreadable: string[];
}

const bridge = (): CapacitorBridge | undefined => (globalThis as { Capacitor?: CapacitorBridge }).Capacitor;

export const isNative = (): boolean => bridge()?.isNativePlatform?.() === true;

/** How long the app shell gets for a call that waits for no person. A lost answer must not block every later save. */
const ANSWER_MS = 30_000;

function call<T>(method: string, options: object = {}, waitsForPerson = false): Promise<T> {
  const cap = bridge();
  if (!cap) return Promise.reject(new Error('This only works in the Android app.'));
  const asked = cap.nativePromise<T>('RedlineFiles', method, options);
  if (waitsForPerson) return asked;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Android did not answer. Close Redline, open it again and try once more.')), ANSWER_MS);
    asked.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/**
 * Status and gesture bar icons that can be seen: dark ones over a light page, light ones otherwise.
 * Up to WebView 139 the app shell keeps the page clear of the bars and fills them with its own dark colour, so the icons stay light there.
 */
export function setBarIcons(pageIsLight: boolean): void {
  const pageUnderBars = Number(/Chrome\/(\d+)/.exec(navigator.userAgent)?.[1]) >= 140;
  const style = pageIsLight && pageUnderBars ? 'LIGHT' : 'DARK';
  // Looks only: a failure changes nothing the user did, so it is noted and not shown.
  bridge()?.nativePromise('SystemBars', 'setStyle', { style }).catch((err: unknown) => console.warn(err));
}

/** Most raw bytes sent per `write` call. A multiple of 3, so only the last chunk ends in padding. */
export const CHUNK_BYTES = 768 * 1024;

export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  // A function call takes a limited number of arguments, so the string grows in slices.
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** `begin` deletes older outgoing files, so a second file waits until the first one is finished. */
let outgoing: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(work: () => Promise<T>): Promise<T> {
  const run = outgoing.then(work, work);
  outgoing = run.catch(() => undefined);
  return run;
}

/** Runs the step for each chunk, one after another. A job passes its own, to show progress and allow Cancel. */
export type EachChunk = (starts: number[], step: (start: number) => Promise<void>) => Promise<unknown>;
const inTurn: EachChunk = async (starts, step) => {
  for (const at of starts) await step(at);
};

/** Copies the file to the app's side chunk by chunk, so a large file is never held twice in memory, then finishes it. */
function send<T>(blob: Blob, name: string, finish: 'save' | 'share', each: EachChunk = inTurn): Promise<T> {
  return oneAtATime(async () => {
    // The system pickers want a bare type, without "; charset=…".
    const mime = blob.type.split(';')[0].trim() || 'application/octet-stream';
    const { id } = await call<{ id: string }>('begin', { name, mime });
    try {
      const starts = Array.from({ length: Math.ceil(blob.size / CHUNK_BYTES) }, (_, i) => i * CHUNK_BYTES);
      await each(starts, async (at) => {
        const chunk = new Uint8Array(await blob.slice(at, at + CHUNK_BYTES).arrayBuffer());
        await call('write', { id, data: toBase64(chunk) });
      });
      // The save picker stays open for as long as the user likes.
      return await call<T>(finish, { id }, finish === 'save');
    } catch (err) {
      // The first error is the one worth reporting.
      await call('discard', { id }).catch(() => undefined);
      throw err;
    }
  });
}

/** Opens the system "save as" picker. `saved` is false when the user backed out; `name` is what the file is called now. */
export async function saveNative(blob: Blob, name: string, each?: EachChunk): Promise<{ saved: boolean; name: string }> {
  const out = await send<{ saved: boolean; name?: string }>(blob, name, 'save', each);
  return { saved: out.saved === true, name: out.name || name };
}

/** Opens the system share sheet. False when no app on the device can take the file. */
export async function shareNative(blob: Blob, name: string, each?: EachChunk): Promise<boolean> {
  return (await send<{ shared: boolean }>(blob, name, 'share', each)).shared === true;
}

async function readIncoming(cap: CapacitorBridge, file: IncomingFile): Promise<File> {
  const res = await fetch(cap.convertFileSrc(file.path));
  if (!res.ok) throw new Error(`${file.name}: HTTP ${res.status}`);
  return new File([await res.blob()], file.name, { type: file.mime });
}

/** Files other apps handed to Redline ("Open with", "Share") since the last call. Each one comes back once. */
export async function takeIncoming(): Promise<Incoming> {
  const out: Incoming = { files: [], unreadable: [] };
  const cap = bridge();
  if (!cap) return out;
  const { files } = await call<{ files?: IncomingFile[] }>('takeIncoming');
  for (const file of files ?? []) {
    try {
      out.files.push(await readIncoming(cap, file));
    } catch (err) {
      console.warn(err);
      out.unreadable.push(file.name);
    } finally {
      // Read or not, the copy in the app's cache has no further use.
      await call('release', { path: file.path }).catch(() => undefined);
    }
  }
  return out;
}

/** Runs `cb` whenever the app shell says new files are waiting. Returns a function that stops listening. */
export function onIncoming(cb: () => void): () => void {
  window.addEventListener('redlineIncoming', cb);
  return () => window.removeEventListener('redlineIncoming', cb);
}

/**
 * Tells the app shell how many things Back can close right now. Above zero, Back comes to the page as a `redlineBack` event;
 * at zero the system handles it and leaves the app.
 */
export function backLayers(count: number): void {
  call('backLayers', { count }).catch((err: unknown) => console.warn(err));
}

export function onBack(cb: () => void): void {
  window.addEventListener('redlineBack', cb);
}

/** True when Android lets Redline use the camera right now. Asks nobody. */
export async function cameraAllowed(): Promise<boolean> {
  return (await call<{ allowed?: boolean }>('cameraAllowed')).allowed === true;
}

/** Deletes the photos the "Take photo" button left in the app's folder, once the page has read them. */
export function clearCaptures(): Promise<unknown> {
  return call('clearCaptures');
}
