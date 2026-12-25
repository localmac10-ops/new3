import { afterEach, describe, expect, it, vi } from 'vitest';
import { askFilesAccess, CHUNK_BYTES, filesAccess, isNative, listPdfs, openDevicePdf, printPdf, saveNative, shareNative, takeIncoming, toBase64, type EachChunk } from '../core/native';

interface Call {
  method: string;
  options: Record<string, unknown>;
}

type Answer = (options: Record<string, unknown>, calls: Call[]) => unknown;

/** Stands in for the Android side: keeps every call, glues the written chunks together, answers as the plugin would. */
function fakeApp(answers: Record<string, Answer> = {}) {
  const calls: Call[] = [];
  const written = new Map<string, Buffer[]>();
  let nextId = 1;
  const plugin: Record<string, Answer> = {
    begin: () => {
      const id = `out-${nextId++}`;
      written.set(id, []);
      return { id };
    },
    write: ({ id, data }) => {
      written.get(String(id))?.push(Buffer.from(String(data), 'base64'));
      return {};
    },
    save: () => ({ saved: true }),
    share: () => ({ shared: true }),
    print: () => ({ opened: true }),
    discard: () => ({}),
    takeIncoming: () => ({ files: [] }),
    release: () => ({}),
    ...answers,
  };
  vi.stubGlobal('Capacitor', {
    isNativePlatform: () => true,
    convertFileSrc: (path: string) => `https://localhost/_capacitor_file_${path}`,
    nativePromise: async (name: string, method: string, options: Record<string, unknown>) => {
      expect(name).toBe('RedlineFiles');
      calls.push({ method, options });
      return plugin[method](options, calls);
    },
  });
  return { calls, bytesOf: (id: string) => Buffer.concat(written.get(id) ?? []), methods: () => calls.map((c) => c.method) };
}

/** Bytes that differ from each other all the way through, so a swapped or repeated chunk shows. */
function noise(length: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(length);
  let seed = 7;
  for (let i = 0; i < length; i++) {
    seed = (seed * 16807) % 2147483647;
    out[i] = seed & 255;
  }
  return out;
}

const pdfBlob = (bytes: Uint8Array<ArrayBuffer>) => new Blob([bytes], { type: 'application/pdf' });

afterEach(() => vi.unstubAllGlobals());

describe('the bridge to the Android app', () => {
  it('is only reported inside the app', () => {
    expect(isNative()).toBe(false);
    fakeApp();
    expect(isNative()).toBe(true);
    vi.stubGlobal('Capacitor', { isNativePlatform: () => false });
    expect(isNative()).toBe(false);
  });

  it('encodes every byte value, also across its internal slices', () => {
    const bytes = noise(0x8000 * 2 + 5);
    bytes.set(Array.from({ length: 256 }, (_, i) => i));
    expect(toBase64(bytes)).toBe(Buffer.from(bytes).toString('base64'));
    expect(toBase64(new Uint8Array(0))).toBe('');
  });
});

describe('saving through the app', () => {
  it('sends the file in order, in chunks within the limit, and the bytes arrive unchanged', async () => {
    const app = fakeApp({ save: () => ({ saved: true, name: 'report (1).pdf' }) });
    const bytes = noise(CHUNK_BYTES * 2 + 12_345);
    const out = await saveNative(pdfBlob(bytes), 'report.pdf');

    expect(out).toEqual({ saved: true, name: 'report (1).pdf' });
    expect(app.methods()).toEqual(['begin', 'write', 'write', 'write', 'save']);
    expect(app.calls[0].options).toEqual({ name: 'report.pdf', mime: 'application/pdf' });
    const chunks = app.calls.filter((c) => c.method === 'write').map((c) => String(c.options.data));
    for (const data of chunks) expect(data).toMatch(/^[A-Za-z0-9+/]+={0,2}$/); // plain base64, no "data:" prefix
    expect(chunks.map((data) => Buffer.from(data, 'base64').length)).toEqual([CHUNK_BYTES, CHUNK_BYTES, 12_345]);
    expect(app.calls.every((c) => c.method === 'begin' || c.options.id === 'out-1')).toBe(true);
    expect(app.bytesOf('out-1').equals(Buffer.from(bytes))).toBe(true);
  });

  it('keeps the asked-for name when the app cannot tell the final one, and sends a bare type', async () => {
    const app = fakeApp();
    const out = await saveNative(new Blob(['नमस्ते'], { type: 'text/plain;charset=utf-8' }), 'scan.txt');
    expect(out).toEqual({ saved: true, name: 'scan.txt' });
    expect(app.calls[0].options).toEqual({ name: 'scan.txt', mime: 'text/plain' });
    expect(app.bytesOf('out-1').toString('utf8')).toBe('नमस्ते');
  });

  it('reports a backed-out picker as not saved, without discarding anything', async () => {
    const app = fakeApp({ save: () => ({ saved: false }) });
    expect(await saveNative(pdfBlob(noise(100)), 'a.pdf')).toEqual({ saved: false, name: 'a.pdf' });
    expect(app.methods()).toEqual(['begin', 'write', 'save']);
  });

  it('discards the unfinished file and passes the error on when a chunk cannot be written', async () => {
    const app = fakeApp({
      write: (_options, calls) => {
        if (calls.filter((c) => c.method === 'write').length === 2) throw new Error('No space left on device');
        return {};
      },
    });
    await expect(saveNative(pdfBlob(noise(CHUNK_BYTES * 3)), 'big.pdf')).rejects.toThrow('No space left on device');
    expect(app.methods()).toEqual(['begin', 'write', 'write', 'discard']);
    expect(app.calls.at(-1)?.options).toEqual({ id: 'out-1' });
  });

  it('discards when the save itself fails, and a failing discard does not hide the first error', async () => {
    const app = fakeApp({
      save: () => { throw new Error('Could not write to the chosen folder'); },
      discard: () => { throw new Error('already gone'); },
    });
    await expect(saveNative(pdfBlob(noise(10)), 'a.pdf')).rejects.toThrow('Could not write to the chosen folder');
    expect(app.methods()).toEqual(['begin', 'write', 'save', 'discard']);
  });

  it('finishes one file before it begins the next', async () => {
    const app = fakeApp();
    await Promise.all([saveNative(pdfBlob(noise(CHUNK_BYTES + 1)), 'first.pdf'), saveNative(pdfBlob(noise(5)), 'second.pdf')]);
    expect(app.methods()).toEqual(['begin', 'write', 'write', 'save', 'begin', 'write', 'save']);
    expect(app.calls.filter((c) => c.method === 'begin').map((c) => c.options.name)).toEqual(['first.pdf', 'second.pdf']);
  });

  it('shares through the same steps and says when no app took the file', async () => {
    const bytes = noise(2000);
    let app = fakeApp();
    expect(await shareNative(pdfBlob(bytes), 'a.pdf')).toBe(true);
    expect(app.methods()).toEqual(['begin', 'write', 'share']);
    expect(app.bytesOf('out-1').equals(Buffer.from(bytes))).toBe(true);

    app = fakeApp({ share: () => ({ shared: false }) });
    expect(await shareNative(pdfBlob(bytes), 'a.pdf')).toBe(false);
    expect(app.methods()).toEqual(['begin', 'write', 'share']);
  });
});

describe('printing through the app', () => {
  const NO_PRINTING = 'This phone has no print service. Share the file to a printer app instead.';

  it('hands the file over like a save, chunk by chunk and unchanged, and then asks for the print dialog', async () => {
    const app = fakeApp();
    const bytes = noise(CHUNK_BYTES * 2 + 12_345);
    await expect(printPdf(pdfBlob(bytes), 'report.pdf', undefined, 12)).resolves.toBeUndefined();

    expect(app.methods()).toEqual(['begin', 'write', 'write', 'write', 'print']);
    expect(app.calls[0].options).toEqual({ name: 'report.pdf', mime: 'application/pdf' });
    expect(app.calls.filter((c) => c.method === 'write').map((c) => Buffer.from(String(c.options.data), 'base64').length)).toEqual([CHUNK_BYTES, CHUNK_BYTES, 12_345]);
    expect(app.bytesOf('out-1').equals(Buffer.from(bytes))).toBe(true);
    // The same file that was written is the one printed, with the page count the caller knew.
    expect(app.calls.at(-1)?.options).toEqual({ id: 'out-1', pages: 12 });
  });

  it('leaves out a page count that is not a count', async () => {
    for (const pages of [undefined, 0, -2, 1.5, Number.NaN]) {
      const app = fakeApp();
      await printPdf(pdfBlob(noise(10)), 'a.pdf', undefined, pages);
      expect(app.calls.at(-1)).toEqual({ method: 'print', options: { id: 'out-1' } });
    }
  });

  it('passes on the sentence of a phone that cannot print, and discards the file it had handed over', async () => {
    const app = fakeApp({ print: () => { throw new Error(NO_PRINTING); } });
    await expect(printPdf(pdfBlob(noise(100)), 'a.pdf')).rejects.toThrow(NO_PRINTING);
    expect(app.methods()).toEqual(['begin', 'write', 'print', 'discard']);
    expect(app.calls.at(-1)?.options).toEqual({ id: 'out-1' });
  });

  it('prints nothing when the hand-over is stopped on the way, and discards what had arrived', async () => {
    const app = fakeApp();
    const stopAfterTwo: EachChunk = async (starts, step) => {
      for (const [i, at] of starts.entries()) {
        if (i === 2) throw new DOMException('Cancelled', 'AbortError');
        await step(at);
      }
    };
    await expect(printPdf(pdfBlob(noise(CHUNK_BYTES * 5)), 'big.pdf', stopAfterTwo)).rejects.toThrow('Cancelled');
    expect(app.methods()).toEqual(['begin', 'write', 'write', 'discard']);
  });

  it('does not wait for the paper: an app shell that never says the dialog opened is given up after half a minute', async () => {
    vi.useFakeTimers();
    try {
      const app = fakeApp({ print: () => new Promise(() => undefined) });
      let ended = '';
      void printPdf(pdfBlob(noise(10)), 'a.pdf').then(() => (ended = 'opened'), (err: Error) => (ended = err.message));
      await vi.advanceTimersByTimeAsync(29_000);
      expect(ended).toBe('');
      await vi.advanceTimersByTimeAsync(1_000);
      expect(ended).toBe('Android did not answer. Close Redline, open it again and try once more.');
      expect(app.methods()).toEqual(['begin', 'write', 'print', 'discard']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('prints a second file after the first, each from its own hand-over', async () => {
    const app = fakeApp();
    const [first, second] = [noise(CHUNK_BYTES + 7), noise(900)];
    await Promise.all([printPdf(pdfBlob(first), 'first.pdf'), printPdf(pdfBlob(second), 'second.pdf', undefined, 3)]);
    expect(app.methods()).toEqual(['begin', 'write', 'write', 'print', 'begin', 'write', 'print']);
    expect(app.calls.filter((c) => c.method === 'print').map((c) => c.options)).toEqual([{ id: 'out-1' }, { id: 'out-2', pages: 3 }]);
    expect(app.bytesOf('out-1').equals(Buffer.from(first))).toBe(true);
    expect(app.bytesOf('out-2').equals(Buffer.from(second))).toBe(true);
  });

  it('is not there in a browser', async () => {
    await expect(printPdf(pdfBlob(noise(10)), 'a.pdf')).rejects.toThrow('This only works in the Android app.');
  });
});

describe('files handed over by other apps', () => {
  const incoming = [
    { name: 'letter.pdf', mime: 'application/pdf', path: '/cache/incoming/1/letter.pdf', size: 4 },
    { name: 'gone.pdf', mime: 'application/pdf', path: '/cache/incoming/2/gone.pdf', size: 9 },
    { name: 'photo.jpg', mime: 'image/jpeg', path: '/cache/incoming/3/photo.jpg', size: 3 },
    { name: 'offline.png', mime: 'image/png', path: '/cache/incoming/4/offline.png', size: 5 },
  ];

  it('builds files with their name and type, releases every copy and names the ones it could not read', async () => {
    const app = fakeApp({ takeIncoming: () => ({ files: incoming }) });
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(url);
      if (url.endsWith('gone.pdf')) return new Response('', { status: 404 });
      if (url.endsWith('offline.png')) throw new TypeError('Failed to fetch');
      return new Response(url.endsWith('.pdf') ? '%PDF' : 'JPG');
    });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const out = await takeIncoming();

    expect(out.unreadable).toEqual(['gone.pdf', 'offline.png']);
    expect(out.files.map((f) => [f.name, f.type, f.size])).toEqual([['letter.pdf', 'application/pdf', 4], ['photo.jpg', 'image/jpeg', 3]]);
    expect(await out.files[0].text()).toBe('%PDF');
    expect(asked).toEqual(incoming.map((f) => `https://localhost/_capacitor_file_${f.path}`));
    expect(app.calls.filter((c) => c.method === 'release').map((c) => c.options.path)).toEqual(incoming.map((f) => f.path));
    vi.restoreAllMocks();
  });

  it('still reads the other files when a release fails', async () => {
    fakeApp({
      takeIncoming: () => ({ files: incoming.slice(0, 1).concat(incoming[2]) }),
      release: () => { throw new Error('not inside cache/incoming'); },
    });
    vi.stubGlobal('fetch', async () => new Response('data'));
    const out = await takeIncoming();
    expect(out.files.map((f) => f.name)).toEqual(['letter.pdf', 'photo.jpg']);
    expect(out.unreadable).toEqual([]);
  });

  it('has nothing to take in a browser', async () => {
    expect(await takeIncoming()).toEqual({ files: [], unreadable: [] });
  });
});

describe('the PDFs on the phone', () => {
  const onPhone = [
    { id: 'ms-41', name: 'bill.pdf', folder: 'Download', size: 48_213, modified: 1_798_000_000_000 },
    { id: 'ms-7', name: 'किराया.pdf', folder: '', size: 2_400_000, modified: 1_790_000_000_000 },
  ];

  it('looks whether access stands without asking, and takes only a plain yes for a yes', async () => {
    let answer: unknown = { granted: true };
    const app = fakeApp({ filesAccess: () => answer });
    expect(await filesAccess()).toBe(true);
    for (answer of [{ granted: false }, {}, { granted: 'true' }, { granted: 1 }]) expect(await filesAccess()).toBe(false);
    expect(new Set(app.methods())).toEqual(new Set(['filesAccess']));
    expect(app.calls[0].options).toEqual({});
  });

  it('asks Android for access and reports what the user chose', async () => {
    let app = fakeApp({ askFilesAccess: () => ({ granted: true }) });
    expect(await askFilesAccess()).toBe(true);
    expect(app.calls).toEqual([{ method: 'askFilesAccess', options: {} }]);
    app = fakeApp({ askFilesAccess: () => ({ granted: false }) });
    expect(await askFilesAccess()).toBe(false);
    fakeApp({ askFilesAccess: () => { throw new Error('Android could not open its settings. Open them from the home screen.'); } });
    await expect(askFilesAccess()).rejects.toThrow('Android could not open its settings. Open them from the home screen.');
  });

  it('hands the list on as it came, newest first, with the note that there are more', async () => {
    const app = fakeApp({ listPdfs: () => ({ files: onPhone, more: true }) });
    expect(await listPdfs()).toEqual({ files: onPhone, more: true });
    expect(app.calls).toEqual([{ method: 'listPdfs', options: {} }]);
  });

  it('drops entries that can be neither shown nor opened and fills in what is missing', async () => {
    fakeApp({
      listPdfs: () => ({
        files: [{ id: 'a', name: 'kept.pdf' }, { name: 'no id.pdf', folder: 'Download', size: 5, modified: 5 }, { id: 'c', name: '' }, null, { id: 7, name: 'number id.pdf' }, { id: 'e', name: 'odd.pdf', folder: 9, size: '120', modified: 'soon' }],
      }),
    });
    expect(await listPdfs()).toEqual({
      files: [{ id: 'a', name: 'kept.pdf', folder: '', size: 0, modified: 0 }, { id: 'e', name: 'odd.pdf', folder: '', size: 120, modified: 0 }],
      more: false,
    });
    fakeApp({ listPdfs: () => ({}) });
    expect(await listPdfs()).toEqual({ files: [], more: false });
  });

  it('passes on the sentence Android gives when the list cannot be read', async () => {
    fakeApp({ listPdfs: () => { throw new Error('Redline has not been allowed to see the files on this phone.'); } });
    await expect(listPdfs()).rejects.toThrow('Redline has not been allowed to see the files on this phone.');
  });

  it('asks for one file by its id, and passes on why it could not be opened', async () => {
    const app = fakeApp({ openPdf: () => ({}) });
    expect(await openDevicePdf('ms-41')).toBeUndefined();
    expect(app.calls).toEqual([{ method: 'openPdf', options: { id: 'ms-41' } }]);
    fakeApp({ openPdf: () => { throw new Error('This file is no longer on the phone. Refresh the list to see what is there now.'); } });
    await expect(openDevicePdf('ms-41')).rejects.toThrow('This file is no longer on the phone. Refresh the list to see what is there now.');
  });

  it('waits for a person as long as it takes, for the phone two minutes, and for a quick answer half a minute', async () => {
    vi.useFakeTimers();
    try {
      // An app shell that never answers.
      fakeApp(Object.fromEntries(['filesAccess', 'askFilesAccess', 'listPdfs', 'openPdf'].map((m) => [m, () => new Promise(() => undefined)])));
      const ended: string[] = [];
      const watch = (label: string, call: Promise<unknown>) => void call.then(() => ended.push(`${label} answered`), (err: Error) => ended.push(`${label}: ${err.message}`));
      watch('access', filesAccess());
      watch('ask', askFilesAccess());
      watch('list', listPdfs());
      watch('open', openDevicePdf('ms-41'));
      await vi.advanceTimersByTimeAsync(30_000);
      expect(ended).toEqual(['access: Android did not answer. Close Redline, open it again and try once more.']);
      await vi.advanceTimersByTimeAsync(89_000);
      expect(ended).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(ended.slice(1).sort()).toEqual(['list: Android did not answer. Close Redline, open it again and try once more.', 'open: Android did not answer. Close Redline, open it again and try once more.']);
      // The user may sit on Android's settings screen for as long as they like.
      await vi.advanceTimersByTimeAsync(3_600_000);
      expect(ended).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('is not there in a browser', async () => {
    for (const call of [filesAccess(), askFilesAccess(), listPdfs(), openDevicePdf('x')]) await expect(call).rejects.toThrow('This only works in the Android app.');
  });
});
