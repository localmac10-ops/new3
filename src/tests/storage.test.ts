import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SavedSession } from '../core/storage';
import { contentFor, refs } from './helpers';
import { FakeDevice, openTab } from './fakeDevice';

const bytes = (text: string) => new TextEncoder().encode(text);
const read = async (blob: Blob) => new TextDecoder().decode(await blob.arrayBuffer());

/** A draft whose only file is stored under `key`. */
function draft(id: string, key: string, savedAt = 1): SavedSession {
  const content = contentFor({ [key]: 1 }, refs(key, 1));
  return { id, name: id, content, savedAt, dirty: true, open: false };
}

let device: FakeDevice;
beforeEach(() => {
  device = new FakeDevice();
  device.install();
});
afterEach(() => vi.unstubAllGlobals());

describe('two tabs share one device', () => {
  it('keeps what another live tab wrote, also when no draft names it yet', async () => {
    const first = await openTab(device);
    await first.storage.putBlob('undo-copy', bytes('before compressing'));
    const second = await openTab(device);
    await second.storage.putBlob('other', bytes('second document'));
    // The second tab goes Home: nothing of its own is needed any more.
    await second.storage.pruneStorage([]);
    expect(await read(await first.storage.getBlob('undo-copy'))).toBe('before compressing');
  });

  it('keeps the files of a draft that another live tab has open, after that draft was deleted here', async () => {
    const first = await openTab(device);
    await first.storage.putBlob('shared', bytes('open in the first tab'));
    await first.storage.saveSession(draft('d1', 'shared'));
    const second = await openTab(device);
    await second.storage.deleteDraft('d1');
    await second.storage.pruneStorage([]);
    expect(await read(await first.storage.getBlob('shared'))).toBe('open in the first tab');
  });

  it('clears up once the other tab is closed or has crashed', async () => {
    const first = await openTab(device);
    await first.storage.putBlob('undo-copy', bytes('before compressing'));
    const second = await openTab(device);
    await second.storage.putBlob('kept', bytes('open here'));
    await second.storage.pruneStorage(['kept']);
    expect(device.fileNames()).toEqual(['kept', 'undo-copy']);
    first.close();
    await second.storage.pruneStorage(['kept']);
    expect(device.fileNames()).toEqual(['kept']);
  });

  it('a single tab drops everything that neither it nor a draft needs', async () => {
    const { storage } = await openTab(device);
    for (const key of ['open', 'in-draft', 'left-over']) await storage.putBlob(key, bytes(key));
    await storage.saveSession(draft('d1', 'in-draft'));
    await storage.pruneStorage(['open']);
    expect(device.fileNames()).toEqual(['in-draft', 'open']);
  });

  it('keeps the ten newest drafts', async () => {
    const { storage } = await openTab(device);
    for (let i = 0; i < 12; i++) {
      await storage.putBlob(`file-${i}`, bytes('x'));
      await storage.saveSession(draft(`d${i}`, `file-${i}`, i));
    }
    await storage.pruneStorage([]);
    expect((await storage.listDrafts()).map((d) => d.id)).toEqual(['d11', 'd10', 'd9', 'd8', 'd7', 'd6', 'd5', 'd4', 'd3', 'd2']);
    expect(device.fileNames()).toHaveLength(10);
  });

  it('without Web Locks nothing is deleted on a guess, only when the user asks', async () => {
    device.install({ locks: false });
    const first = await openTab(device);
    await first.storage.putBlob('undo-copy', bytes('before compressing'));
    const second = await openTab(device);
    await second.storage.pruneStorage([]);
    expect(await read(await first.storage.getBlob('undo-copy'))).toBe('before compressing');
    await second.storage.pruneStorage([], true);
    expect(device.fileNames()).toEqual([]);
  });
});

describe('a write that fails', () => {
  it('leaves no empty file behind and keeps the copy in IndexedDB', async () => {
    const { storage } = await openTab(device);
    device.filesRefuse = true;
    await storage.putBlob('doc', bytes('the whole file'));
    expect(device.fileNames()).toEqual([]);
    expect(await read(await storage.getBlob('doc'))).toBe('the whole file');
    await storage.saveSession(draft('d1', 'doc'));
    expect((await storage.listDrafts()).map((d) => d.id)).toEqual(['d1']);
  });

  it('never reads an empty leftover in place of the good copy', async () => {
    const { storage } = await openTab(device);
    device.filesRefuse = device.filesStick = true;
    await storage.putBlob('doc', bytes('the whole file'));
    expect(device.fileNames()).toEqual(['doc']); // could not be removed
    expect(await read(await storage.getBlob('doc'))).toBe('the whole file');
    // Another tab, or this one after a restart, has no copy in memory to fall back on.
    const later = await openTab(device);
    expect(await read(await later.storage.getBlob('doc'))).toBe('the whole file');
  });

  it('treats an empty file with no other copy as missing', async () => {
    const { storage } = await openTab(device);
    device.filesRefuse = device.filesStick = true;
    device.idbRefuses.add('blobs');
    await storage.putBlob('doc', bytes('the whole file'));
    const later = await openTab(device);
    await expect(later.storage.getBlob('doc')).rejects.toThrow('missing from device storage');
    expect(await later.storage.listDrafts()).toEqual([]);
  });

  it('saves no draft for a document that only lives in memory', async () => {
    const { storage } = await openTab(device);
    device.filesRefuse = true;
    device.idbRefuses.add('blobs');
    await storage.putBlob('doc', bytes('the whole file'));
    // The document itself still works until the tab closes.
    expect(await read(await storage.getBlob('doc'))).toBe('the whole file');
    await expect(storage.saveSession(draft('d1', 'doc'))).rejects.toBeInstanceOf(storage.NotStoredError);
    expect(device.rows('session').size).toBe(0);
  });
});
