/* Redline service worker: app shell, runtime assets and the Android share target. */
const SHELL = 'redline-shell-v1';
const RUNTIME = 'redline-runtime-v1';
const PRECACHE = ['/', '/index.html', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/icon-maskable.svg'];
// OCR cores, pdf.js decoders and Unicode fonts load on demand and live in their own cache.
const RUNTIME_PATHS = /^\/(tesseract|tessdata|fonts|pdfjs)\//;
const STATIC = /\.(js|mjs|css|wasm|ttf|pfb|bcmap|icc|gz|png|svg|webmanifest)$/;

/** Adds every hashed build asset and drops the ones an update left behind. */
async function warmShell() {
  const res = await fetch('/asset-manifest.json', { cache: 'no-store' });
  if (!res.ok) throw new Error('asset list missing');
  const copy = res.clone();
  const { runtime, assets } = await res.json();
  const cache = await caches.open(SHELL);
  const before = await (await cache.match('/asset-manifest.json'))?.json();
  if (before && before.runtime !== runtime) {
    await caches.delete(RUNTIME);
    for (const r of await cache.keys()) if (RUNTIME_PATHS.test(new URL(r.url).pathname)) await cache.delete(r);
  }
  const have = new Set((await cache.keys()).map((r) => new URL(r.url).pathname));
  const missing = assets.filter((url) => !have.has(url));
  // A few at a time, so a slow phone connection stays usable.
  for (let i = 0; i < missing.length; i += 6) await cache.addAll(missing.slice(i, i + 6));
  await cache.put('/asset-manifest.json', copy);
  const wanted = new Set(assets);
  for (const path of have) if (path.startsWith('/assets/') && !wanted.has(path)) await cache.delete(path);
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL && k !== RUNTIME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data !== 'warm-shell') return;
  const reply = (ok) => event.ports[0] && event.ports[0].postMessage({ ok });
  event.waitUntil(warmShell().then(() => reply(true), () => reply(false)));
});

/* Same schema as src/core/storage.ts. */
function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('redline_db', 1);
    req.onupgradeneeded = () => {
      for (const store of ['blobs', 'session', 'shared_inbox', 'signatures', 'models']) {
        if (!req.result.objectStoreNames.contains(store)) {
          req.result.createObjectStore(store, store === 'shared_inbox' ? { autoIncrement: true } : undefined);
        }
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function receiveShare(request) {
  const form = await request.formData();
  const files = form.getAll('shared_files').filter((f) => f instanceof File);
  const records = [];
  for (const f of files) {
    records.push({ name: f.name, type: f.type, buffer: await f.arrayBuffer(), receivedAt: Date.now() });
  }
  const db = await openDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction('shared_inbox', 'readwrite');
    for (const r of records) tx.objectStore('shared_inbox').add(r);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
  db.close();
  return Response.redirect('/?from=share-target', 303);
}

async function cacheFirst(request, cacheName) {
  const hit = await caches.match(request, { ignoreVary: true });
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok && res.status === 200) {
    const copy = res.clone();
    const cache = await caches.open(cacheName);
    // A full disk must not break the response itself.
    await cache.put(request, copy).catch(() => undefined);
  }
  return res;
}

async function navigate(request) {
  try {
    const res = await fetch(request);
    // A direct visit to another file of the app (a font, the manifest) must not replace the start page.
    if (res.ok && (res.headers.get('content-type') || '').includes('text/html')) {
      const copy = res.clone();
      const cache = await caches.open(SHELL);
      await cache.put('/index.html', copy).catch(() => undefined);
    }
    return res;
  } catch {
    return (await caches.match('/index.html')) || Response.error();
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.method === 'POST' && url.pathname === '/share-target') {
    event.respondWith(receiveShare(request).catch(() => Response.redirect('/?from=share-error', 303)));
    return;
  }
  if (request.method !== 'GET') return;
  if (request.mode === 'navigate') {
    event.respondWith(navigate(request));
  } else if (RUNTIME_PATHS.test(url.pathname)) {
    event.respondWith(cacheFirst(request, RUNTIME));
  } else if (url.pathname.startsWith('/assets/') || STATIC.test(url.pathname)) {
    event.respondWith(cacheFirst(request, SHELL));
  }
});
