import type { DocContent } from '../types/pdf';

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
  name: string;
  content: DocContent;
  savedAt: number;
}

export interface SavedSignature {
  id: string;
  kind: 'vector' | 'image';
  data: string;
  w: number;
  h: number;
  color: string;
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
      `Not enough device storage: needs ${Math.ceil(needed / 1e6)} MB, ${Math.floor(free / 1e6)} MB free. ` +
        'Clear saved data in Settings or free up space.',
    );
    this.name = 'QuotaError';
  }
}

export async function getStorageEstimate(): Promise<{ usage: number; quota: number } | null> {
  const e = await navigator.storage?.estimate?.().catch(() => null);
  return e && e.quota ? { usage: e.usage ?? 0, quota: e.quota } : null;
}

async function guardQuota(bytes: number): Promise<void> {
  const e = await getStorageEstimate();
  if (e && e.quota - e.usage < bytes * 1.1) throw new QuotaError(bytes, e.quota - e.usage);
}

export async function putBlob(key: string, data: Uint8Array | Blob): Promise<void> {
  const blob = data instanceof Blob ? data : new Blob([data as Uint8Array<ArrayBuffer>], { type: 'application/pdf' });
  await guardQuota(blob.size);
  const dir = await opfsDir();
  if (dir) {
    try {
      const file = await dir.getFileHandle(key, { create: true });
      const w = await file.createWritable();
      await w.write(blob);
      await w.close();
      return;
    } catch {
      // fall through to IndexedDB
    }
  }
  try {
    await idb('blobs', 'readwrite', (s) => s.put(blob, key));
  } catch {
    // Private browsing can block both stores. The document still works, without recovery.
    memory.set(key, blob);
  }
}

export async function getBlob(key: string): Promise<Blob> {
  const held = memory.get(key);
  if (held) return held;
  const dir = await opfsDir();
  if (dir) {
    try {
      return await (await dir.getFileHandle(key)).getFile();
    } catch {
      // not in OPFS: look in IndexedDB
    }
  }
  const blob = (await idb('blobs', 'readonly', (s) => s.get(key))) as Blob | undefined;
  if (!blob) throw new Error('The saved copy of this document is missing from device storage.');
  return blob;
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

/** Deletes every stored PDF except the listed ones. */
export async function pruneBlobs(keep: Iterable<string>): Promise<void> {
  const wanted = new Set(keep);
  for (const key of await listBlobKeys()) if (!wanted.has(key)) await deleteBlob(key);
}

/* ---------- Crash recovery ---------- */

export function saveSession(session: SavedSession): Promise<unknown> {
  return idb('session', 'readwrite', (s) => s.put(session, 'current'));
}

export async function loadSession(): Promise<SavedSession | null> {
  const s = (await idb('session', 'readonly', (st) => st.get('current')).catch(() => undefined)) as
    | SavedSession
    | undefined;
  if (!s) return null;
  try {
    // A session is only recoverable when every PDF it points to still exists.
    for (const src of Object.values(s.content.sources)) await getBlob(src.blobKey);
    return s;
  } catch {
    return null;
  }
}

export async function clearSession(): Promise<void> {
  await idb('session', 'readwrite', (s) => s.delete('current')).catch(() => undefined);
}

/* ---------- Share target inbox ---------- */

export async function takeSharedFiles(): Promise<File[]> {
  const items = (await idb('shared_inbox', 'readonly', (s) => s.getAll())) as SharedFile[];
  await idb('shared_inbox', 'readwrite', (s) => s.clear());
  return items.map((i) => new File([i.buffer], i.name, { type: i.type }));
}

/* ---------- Signatures ---------- */

export async function listSignatures(): Promise<SavedSignature[]> {
  return (await idb('signatures', 'readonly', (s) => s.getAll()).catch(() => [])) as SavedSignature[];
}
export const saveSignature = (sig: SavedSignature) => idb('signatures', 'readwrite', (s) => s.put(sig, sig.id));
export const deleteSignature = (id: string) => idb('signatures', 'readwrite', (s) => s.delete(id));

/* ---------- OCR models and fonts ---------- */

/** Returns a same-origin asset from IndexedDB, downloading it once if needed. */
export async function getModel(path: string): Promise<Uint8Array<ArrayBuffer>> {
  const cached = (await idb('models', 'readonly', (s) => s.get(path)).catch(() => undefined)) as ArrayBuffer | undefined;
  if (cached) return new Uint8Array(cached);
  const res = await fetch(path).catch(() => null);
  if (!res || !res.ok) {
    throw new Error(`Could not load ${path.split('/').pop()}. Connect once to download it, then it works offline.`);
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
