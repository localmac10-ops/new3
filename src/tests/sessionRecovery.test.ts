import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { contentFor, refs } from './helpers';
import { FakeDevice } from './fakeDevice';

const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('a document that the device did not store', () => {
  let device: FakeDevice;
  beforeEach(() => {
    device = new FakeDevice();
    device.install();
    vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: () => undefined, removeEventListener: () => undefined });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.resetModules();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('is announced once as not kept for recovery, and no draft points at it', async () => {
    const storage = await import('../core/storage');
    const docs = await import('../store/documentStore');
    const { uiStore } = await import('../store/uiStore');
    const session = await import('../store/session');
    const said: string[] = [];
    uiStore.subscribe(() => uiStore.get().toasts.forEach((t) => said.includes(`${t.id} ${t.text}`) || said.push(`${t.id} ${t.text}`)));

    // Private browsing: neither store takes the file.
    device.filesRefuse = true;
    device.idbRefuses.add('blobs');
    await storage.putBlob('scan', new TextEncoder().encode('%PDF-1.7'));
    docs.openContent('scan', contentFor({ scan: 1 }, refs('scan', 1)));
    const stop = session.startAutosave();
    await settle(950);
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('cannot be kept for recovery');

    docs.commit('Rotate', [{ kind: 'ROTATE_PAGE', pageId: 'scan0', deltaDeg: 90 }]);
    await settle(950);
    expect(said).toHaveLength(1);
    expect(device.rows('session').size).toBe(0);

    // Leaving would lose it, so Home refuses and says what to do.
    await session.goHome();
    expect(docs.docStore.get().content).not.toBeNull();
    expect(said[1]).toContain('could not be stored on the device. Save it as a PDF first.');
    expect(device.rows('session').size).toBe(0);
    stop();
  });

  it('is saved as a draft like any other once a store takes it', async () => {
    const storage = await import('../core/storage');
    const docs = await import('../store/documentStore');
    const { uiStore } = await import('../store/uiStore');
    const session = await import('../store/session');
    device.filesRefuse = true; // the copy goes to IndexedDB instead
    await storage.putBlob('scan', new TextEncoder().encode('%PDF-1.7'));
    docs.openContent('scan', contentFor({ scan: 1 }, refs('scan', 1)));
    const stop = session.startAutosave();
    await settle(950);
    stop();
    expect(uiStore.get().toasts).toEqual([]);
    expect(device.rows('session').size).toBe(1);
    expect((await storage.listDrafts()).map((d) => d.name)).toEqual(['scan']);
  });
});
