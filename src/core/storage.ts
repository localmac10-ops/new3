import type { DocContent, SavedSignature } from '../types/pdf';
import { isNative } from './native';

/* Schema shared with public/sw.js. */
const DB_NAME = 'redline_db';
const DB_VERSION = 1;
const STORES = ['blobs', 'session', 'shared_inbox', 'signatures', 'models'] as const;
type Store = (typeof STORES)[number];

export interface SharedFile {
  name: string;
  type: string;
  buffer: ArrayBuffer;
  receivedAt: number;
}

export interface SavedSession {
  id: string;
  name: string;
  content: DocContent;
  savedAt: number;
  /** Has edits that were never exported. */
  dirty: boolean;
  /** Still true at the next start when the tab was closed or killed with the document open. */
  open: boolean;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      for (const s of STORES) {
        if (!req.result.objectStoreNames.contains(s)) {
          req.result.createObjectStore(s, s === 'shared_inbox' ? { autoIncrement: true } : undefined);
        }
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error ?? new Error('IndexedDB is unavailable'));
    };
  });
  return dbPromise;
}

async function idb<T>(store: Store, mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = run(tx.objectStore(store));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = tx.onabort = () => reject(tx.error ?? req.error ?? new Error('Storage failed'));
  });
}

/* ---------- PDF bytes: OPFS first, IndexedDB second, memory last ---------- */

const memory = new Map<string, Blob>();
let opfsUsable: boolean | null = null;

async function opfsDir(): Promise<FileSystemDirectoryHandle | null> {
  if (opfsUsable === false) return null;
  try {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('redline', { create: true });
    // Safari before 26 has OPFS without createWritable on the main thread.
    opfsUsable = typeof FileSystemFileHandle.prototype.createWritable === 'function';
    return opfsUsable ? dir : null;
  } catch {
    opfsUsable = false;
    return null;
  }
}

export class QuotaError extends Error {
  constructor(needed: number, free: number) {
    super(
      `Not enough device storage: needs ${Math.ceil((needed * 2) / 1e6)} MB to work safely, ${Math.floor(free / 1e6)} MB free. ` +
        'Clear saved data in Settings or free up space.',
    );
    this.name = 'QuotaError';
  }
}

export async function getStorageEstimate(): Promise<{ usage: number; quota: number } | null> {
  const e = await navigator.storage?.estimate?.().catch(() => null);
  return e && e.quota ? { usage: e.usage ?? 0, quota: e.quota } : null;
}

/** Every tool writes its result next to the original, so there must be room for the file twice. */
async function guardQuota(bytes: number): Promise<void> {
  const e = await getStorageEstimate();
  if (e && e.quota - e.usage < bytes * 2) throw new QuotaError(bytes, e.quota - e.usage);
}

/** False when the write failed. Creating the file comes first, so a failure must not leave it behind empty. */
async function writeFile(dir: FileSystemDirectoryHandle, key: string, blob: Blob): Promise<boolean> {
  let stream: FileSystemWritableFileStream | undefined;
  try {
    stream = await (await dir.getFileHandle(key, { create: true })).createWritable();
    await stream.write(blob);
    await stream.close();
    return true;
  } catch {
    await stream?.abort().catch(() => undefined);
    await dir.removeEntry(key).catch(() => undefined);
    return false;
  }
}

export async function putBlob(key: string, data: Uint8Array | Blob): Promise<void> {
  const blob = data instanceof Blob ? data : new Blob([data as Uint8Array<ArrayBuffer>], { type: 'application/pdf' });
  await guardQuota(blob.size);
  // Other tabs must know this one before it owns a file that no draft names yet.
  await announce();
  const dir = await opfsDir();
  if (dir && (await writeFile(dir, key, blob))) return;
  try {
    await idb('blobs', 'readwrite', (s) => s.put(blob, key));
  } catch {
    // Private browsing can block both stores. The document still works, without recovery: see saveSession.
    memory.set(key, blob);
  }
}

export async function getBlob(key: string): Promise<Blob> {
  const held = memory.get(key);
  if (held) return held;
  // A copy is only in IndexedDB when the write to OPFS failed, so it counts for more than whatever that write left behind.
  const stored = (await idb('blobs', 'readonly', (s) => s.get(key)).catch(() => undefined)) as Blob | undefined;
  if (stored) return stored;
  const file = await (await opfsDir())?.getFileHandle(key).then((f) => f.getFile()).catch(() => undefined);
  // No PDF is empty: an empty file is what a failed write left behind.
  if (!file?.size) throw new Error('The saved copy of this document is missing from device storage.');
  return file;
}

export async function getBytes(key: string): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await (await getBlob(key)).arrayBuffer());
}

export async function deleteBlob(key: string): Promise<void> {
  memory.delete(key);
  const dir = await opfsDir();
  if (dir) await dir.removeEntry(key).catch(() => undefined);
  await idb('blobs', 'readwrite', (s) => s.delete(key)).catch(() => undefined);
}

async function listBlobKeys(): Promise<string[]> {
  const keys = new Set<string>(memory.keys());
  const dir = await opfsDir();
  if (dir) {
    const names = (dir as unknown as { keys(): AsyncIterable<string> }).keys();
    for await (const name of names) keys.add(name);
  }
  const stored = await idb('blobs', 'readonly', (s) => s.getAllKeys()).catch(() => [] as IDBValidKey[]);
  stored.forEach((k) => keys.add(String(k)));
  return [...keys];
}

/* ---------- Other tabs ---------- */

const TAB_LOCK = 'redline-tab-';
const ownLock = TAB_LOCK + crypto.getRandomValues(new Uint32Array(2)).join('-');
let announced: Promise<boolean> | null = null;

/**
 * Every tab holds a lock of its own for as long as it lives. The browser frees it when the tab closes or crashes,
 * so the locks held are exactly the tabs that may still need a file. False where the browser has no Web Locks.
 */
function announce(): Promise<boolean> {
  announced ??= new Promise<boolean>((resolve) => {
    const locks = navigator.locks as LockManager | undefined;
    if (!locks) return resolve(false);
    const held = () => {
      announced = Promise.resolve(true);
      resolve(true);
      return new Promise<never>(() => undefined);
    };
    locks.request(ownLock, { mode: 'shared' }, held).catch(() => resolve(false));
    // A browser that is slow to answer must not keep files from opening. Until it has answered, this tab deletes nothing.
    setTimeout(() => resolve(false), 3000);
  });
  return announced;
}
void announce();
// A page that comes back from the back/forward cache may have lost its lock on the way in.
globalThis.addEventListener?.('pageshow', (e) => {
  if (!(e as PageTransitionEvent).persisted) return;
  announced = null;
  void announce();
});

/** True when another tab of Redline is alive, false when this is the only one, null when the browser cannot tell. */
async function othersAlive(): Promise<boolean | null> {
  if (!(await announce())) return null;
  try {
    const { held = [], pending = [] } = await navigator.locks.query();
    return [...held, ...pending].some((l) => l.name?.startsWith(TAB_LOCK) && l.name !== ownLock);
  } catch {
    return null;
  }
}

/* ---------- Drafts and crash recovery ---------- */

const DRAFT_LIMIT = 10;

/** The document has a file that no store on this device took: it lives in memory and ends with the tab. */
export class NotStoredError extends Error {
  constructor() {
    super('This document cannot be kept for recovery: this device did not store it. Save it as a PDF before you close Redline.');
    this.name = 'NotStoredError';
  }
}

/** A draft never points at bytes that a restart would lose: such a document is not saved at all. */
export async function saveSession(session: SavedSession): Promise<void> {
  if (blobKeysOf(session).some((key) => memory.has(key))) throw new NotStoredError();
  await idb('session', 'readwrite', (s) => s.put(session, session.id));
}

async function allSessions(): Promise<SavedSession[]> {
  const db = await openDb();
  const found = await new Promise<SavedSession[]>((resolve, reject) => {
    const out: SavedSession[] = [];
    const req = db.transaction('session', 'readonly').objectStore('session').openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) return resolve(out);
      // Records from before drafts existed have no id and no flags.
      out.push({ dirty: true, open: true, ...(cursor.value as Partial<SavedSession> & Pick<SavedSession, 'name' | 'content' | 'savedAt'>), id: String(cursor.key) });
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
  // Drafts of an early build describe their edits in another shape and cannot be opened any more.
  return found.filter((s) => Array.isArray(s.content?.textEdits)).sort((x, y) => y.savedAt - x.savedAt);
}

const blobKeysOf = (s: SavedSession) => Object.values(s.content.sources).map((src) => src.blobKey);

/** Saved documents, newest first. One is only listed when every PDF it points to still exists. */
export async function listDrafts(): Promise<SavedSession[]> {
  // Known to the other tabs first: from here on this tab may open what it is about to list.
  await announce();
  const sessions = await allSessions().catch(() => []);
  const ok = await Promise.all(sessions.map((s) => Promise.all(blobKeysOf(s).map(getBlob)).then(() => true, () => false)));
  return sessions.filter((_, i) => ok[i]);
}

export async function deleteDraft(id: string): Promise<void> {
  await idb('session', 'readwrite', (s) => s.delete(id)).catch(() => undefined);
}

/**
 * Drops drafts beyond the limit and every stored PDF that neither a draft nor `keep` needs.
 *
 * Another tab may need a file that no draft names: the document before a compression that it can still undo,
 * one opened a moment ago, a working copy in the middle of a job. So stored files are only deleted while this
 * is the one live tab. With several tabs they wait for the first clean-up that one of them does alone.
 * A browser without Web Locks cannot tell, and there files are deleted only when the user `asked` for it.
 *
 * The order of the steps is what makes this safe against a tab that opens or closes meanwhile. A tab holds its
 * lock before it writes or lists anything, so one that owns a file listed here is seen by the check that follows,
 * unless it is gone, and then every draft it saved is in the second reading. A tab that opens after the check can
 * reach an older file through a draft only, and drafts dropped here were dropped before the files were listed.
 */
export async function pruneStorage(keep: Iterable<string>, asked = false): Promise<void> {
  const wanted = new Set(keep);
  // Without a readable list, deleting anything could destroy a draft.
  const sessions = await allSessions().catch(() => null);
  if (sessions) {
    for (const s of sessions.slice(DRAFT_LIMIT)) await deleteDraft(s.id);
    const listed = await listBlobKeys();
    const others = await othersAlive();
    const now = await allSessions().catch(() => null);
    if (now && (others === false || (others === null && asked))) {
      for (const key of [...sessions.slice(0, DRAFT_LIMIT), ...now].flatMap(blobKeysOf)) wanted.add(key);
      for (const key of listed) if (!wanted.has(key)) await deleteBlob(key);
      return;
    }
  }
  // What only this tab's memory holds is no other tab's business.
  for (const key of memory.keys()) if (!wanted.has(key)) memory.delete(key);
}

/* ---------- Share target inbox ---------- */

export async function takeSharedFiles(): Promise<File[]> {
  const items = (await idb('shared_inbox', 'readonly', (s) => s.getAll())) as SharedFile[];
  await idb('shared_inbox', 'readwrite', (s) => s.clear());
  return items.map((i) => new File([i.buffer], i.name, { type: i.type }));
}

/* ---------- Signatures ---------- */

export async function listSignatures(): Promise<SavedSignature[]> {
  const all = (await idb('signatures', 'readonly', (s) => s.getAll()).catch(() => [])) as SavedSignature[];
  // Signatures saved by an early build have no date and another shape.
  return all.filter((x) => x.createdAt).sort((a, b) => b.createdAt - a.createdAt);
}
export const MAX_SIGNATURES = 5;
export const saveSignature = (sig: SavedSignature) => idb('signatures', 'readwrite', (s) => s.put(sig, sig.id));
export const deleteSignature = (id: string) => idb('signatures', 'readwrite', (s) => s.delete(id));

/* ---------- OCR models and fonts ---------- */

/** Returns a same-origin asset from IndexedDB, downloading it once if needed. */
export async function getModel(path: string): Promise<Uint8Array<ArrayBuffer>> {
  const cached = (await idb('models', 'readonly', (s) => s.get(path)).catch(() => undefined)) as ArrayBuffer | undefined;
  if (cached) return new Uint8Array(cached);
  const res = await fetch(path).catch(() => null);
  if (!res || !res.ok) {
    const name = path.split('/').pop();
    // The Android app has the file in its package, so a connection would not help.
    throw new Error(isNative() ? `Could not load ${name} from the app. Install Redline again.` : `Could not load ${name}. Connect once to download it, then it works offline.`);
  }
  const buffer = await res.arrayBuffer();
  await idb('models', 'readwrite', (s) => s.put(buffer, path)).catch(() => undefined);
  return new Uint8Array(buffer);
}

export async function listModels(): Promise<string[]> {
  return (await idb('models', 'readonly', (s) => s.getAllKeys()).catch(() => [])).map(String);
}

export async function clearModels(): Promise<void> {
  await idb('models', 'readwrite', (s) => s.clear());
}
