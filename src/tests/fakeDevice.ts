/** Stands in for a browser's storage: IndexedDB, the private file system and Web Locks, shared by every "tab" of a test. */
import { vi } from 'vitest';

type Listener = (() => void) | null;

class FakeRequest<T> {
  result!: T;
  error: Error | null = null;
  onsuccess: Listener = null;
  onerror: Listener = null;
  onupgradeneeded: Listener = null;
}

class FakeObjectStore {
  constructor(private rows: Map<IDBValidKey, unknown>, private tx: FakeTransaction, private device: FakeDevice, private name: string) {}

  private ask<T>(run: () => T, write = false): FakeRequest<T> {
    const req = new FakeRequest<T>();
    this.tx.pending++;
    setTimeout(() => {
      if (write && this.device.idbRefuses.has(this.name)) this.tx.fail(new Error('QuotaExceededError'));
      else {
        req.result = run();
        req.onsuccess?.();
      }
      this.tx.settle();
    });
    return req;
  }

  put = (value: unknown, key: IDBValidKey) => this.ask(() => void this.rows.set(key, value), true);
  delete = (key: IDBValidKey) => this.ask(() => void this.rows.delete(key), true);
  clear = () => this.ask(() => this.rows.clear(), true);
  get = (key: IDBValidKey) => this.ask(() => this.rows.get(key));
  getAll = () => this.ask(() => [...this.rows.values()]);
  getAllKeys = () => this.ask(() => [...this.rows.keys()]);

  openCursor() {
    const rows = [...this.rows];
    const req = new FakeRequest<{ key: IDBValidKey; value: unknown; continue(): void } | null>();
    const step = (i: number) => setTimeout(() => {
      req.result = i < rows.length ? { key: rows[i][0], value: rows[i][1], continue: () => step(i + 1) } : null;
      req.onsuccess?.();
    });
    step(0);
    return req;
  }
}

class FakeTransaction {
  pending = 0;
  error: Error | null = null;
  oncomplete: Listener = null;
  onerror: Listener = null;
  onabort: Listener = null;
  constructor(private stores: Map<string, Map<IDBValidKey, unknown>>, private device: FakeDevice) {}

  objectStore(name: string) {
    return new FakeObjectStore(this.stores.get(name)!, this, this.device, name);
  }
  fail(error: Error) {
    this.error = error;
    this.onerror?.();
  }
  settle() {
    if (--this.pending === 0 && !this.error) this.oncomplete?.();
  }
}

class FakeFile {
  constructor(private dir: Map<string, Blob>, private device: FakeDevice, private key: string) {}

  async getFile(): Promise<Blob> {
    return this.dir.get(this.key)!;
  }
  /** As in a browser: the file only changes when the stream closes. */
  async createWritable() {
    const parts: Blob[] = [];
    return {
      write: async (data: Blob) => {
        if (this.device.filesRefuse) throw new Error('QuotaExceededError');
        parts.push(data);
      },
      close: async () => void this.dir.set(this.key, new Blob(parts)),
      abort: async () => undefined,
    };
  }
}

export class FakeDevice {
  private databases = new Map<string, Map<string, Map<IDBValidKey, unknown>>>();
  private files = new Map<string, Blob>();
  /** Lock names, one per live tab. */
  locks: string[] = [];
  /** Object stores that refuse every write, as a full disk does. */
  idbRefuses = new Set<string>();
  /** The private file system takes no data: a write fails after the file was created. */
  filesRefuse = false;
  /** A file left behind cannot be removed either. */
  filesStick = false;

  fileNames = () => [...this.files.keys()].sort();
  rows = (store: string) => this.databases.get('redline_db')?.get(store) ?? new Map<IDBValidKey, unknown>();

  /** Puts this device in place of the browser's. Without `locks` the browser has no Web Locks. */
  install({ locks = true, files = true } = {}): void {
    const dir = {
      getFileHandle: async (key: string, opts?: { create?: boolean }) => {
        if (!this.files.has(key)) {
          if (!opts?.create) throw new Error('NotFoundError');
          this.files.set(key, new Blob([]));
        }
        return new FakeFile(this.files, this, key);
      },
      removeEntry: async (key: string) => {
        if (this.filesStick) throw new Error('NoModificationAllowedError');
        this.files.delete(key);
      },
      keys: () => this.files.keys(),
    };
    vi.stubGlobal('FileSystemFileHandle', FakeFile);
    vi.stubGlobal('indexedDB', {
      open: (name: string) => {
        const req = new FakeRequest<unknown>();
        setTimeout(() => {
          const fresh = !this.databases.has(name);
          if (fresh) this.databases.set(name, new Map());
          const stores = this.databases.get(name)!;
          req.result = {
            objectStoreNames: { contains: (s: string) => stores.has(s) },
            createObjectStore: (s: string) => void stores.set(s, new Map()),
            transaction: () => new FakeTransaction(stores, this),
          };
          if (fresh) req.onupgradeneeded?.();
          req.onsuccess?.();
        });
        return req;
      },
    });
    vi.stubGlobal('navigator', {
      storage: files ? { getDirectory: async () => ({ getDirectoryHandle: async () => dir }) } : {},
      locks: locks
        ? {
            request: async (name: string, _opts: unknown, held: () => Promise<unknown>) => {
              this.locks.push(name);
              await held();
            },
            query: async () => ({ held: this.locks.map((name) => ({ name })), pending: [] }),
          }
        : undefined,
    });
  }
}

export type Storage = typeof import('../core/storage');

/** Loads the storage module again, as a newly opened tab does. `close` ends the tab; the browser then frees its lock. */
export async function openTab(device: FakeDevice): Promise<{ storage: Storage; close(): void }> {
  const before = new Set(device.locks);
  vi.resetModules();
  const storage = await import('../core/storage');
  await new Promise((r) => setTimeout(r));
  const own = device.locks.filter((l) => !before.has(l));
  return { storage, close: () => void (device.locks = device.locks.filter((l) => !own.includes(l))) };
}
