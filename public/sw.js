/* Redline service worker: app shell, runtime assets and the Android share target. */
/*
 * One cache per release, "redline-shell-v<n>". Its start page is written last, after every file the release needs,
 * so a cache with a start page is a complete release and the newest such cache is the one served offline.
 * An update that stops half way leaves a cache without a start page: the older release stays in charge, whole.
 */
const SHELL = 'redline-shell-v';
const RUNTIME = 'redline-runtime-v1';
const EXTRAS = ['/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/icon-maskable.svg'];
// OCR cores, pdf.js decoders and Unicode fonts keep their names between releases.
const RUNTIME_PATHS = /^\/(tesseract|tessdata|fonts|pdfjs)\//;
const STATIC = /\.(js|mjs|css|wasm|ttf|pfb|bcmap|icc|gz|png|svg|webmanifest)$/;
/** How long the network may take for the start page when a stored one is at hand. */
const START_PAGE_MS = 3000;

const order = (name) => Number(name.slice(SHELL.length)) || 0;
const shellNames = async () => (await caches.keys()).filter((k) => k.startsWith(SHELL)).sort((a, b) => order(a) - order(b));
const textOf = async (cache, url) => (await cache.match(url))?.text();
const isPage = (res) => (res.headers.get('content-type') || '').includes('text/html');

let found = null;
/** The newest shell that has a start page, or null before the first release is stored in full. Looked up once per run of the worker. */
function currentShell() {
  found ??= (async () => {
    for (const name of (await shellNames()).reverse()) {
      const cache = await caches.open(name);
      if (await cache.match('/index.html')) return { name, cache };
    }
    return null;
  })().catch(() => (found = null));
  return found;
}

async function download(url) {
  // A file that keeps its name may have changed: ask the server, not the browser's own cache.
  const res = await fetch(url, { cache: url.startsWith('/assets/') ? 'default' : 'no-cache' });
  // A server that answers with the start page for a missing file must not pass.
  if (res.status !== 200 || isPage(res)) throw new Error(`${url} did not load`);
  return res;
}

/** Drops what an update left behind: other shells, and the OCR engine files when their version changed. */
async function cleanUp(keep, runtime) {
  for (const name of await shellNames()) {
    if (name === keep) continue;
    const list = await textOf(await caches.open(name), '/asset-manifest.json');
    // Before the shell itself, so that a clean-up cut short is done again the next time.
    if (list && order(name) < order(keep) && JSON.parse(list).runtime !== runtime) await caches.delete(RUNTIME);
    await caches.delete(name);
  }
}

/** Stores the release the server has now, if it is not stored already, and only then makes it the offline one. */
async function warmShell() {
  const [listRes, pageRes] = await Promise.all(['/asset-manifest.json', '/'].map((url) => fetch(url, { cache: 'no-store' })));
  if (!listRes.ok || !pageRes.ok || !isPage(pageRes)) throw new Error('asset list missing');
  const [list, html] = [await listRes.text(), await pageRes.text()];
  const { runtime, assets } = JSON.parse(list);
  // Both must come from the same release: a deployment may have happened between the two requests.
  if ((html.match(/\/assets\/[^"'\s>]+/g) || []).some((url) => !assets.includes(url))) throw new Error('release changed');
  const files = [...EXTRAS, ...assets];
  const paths = async (cache) => new Set((await cache.keys()).map((r) => new URL(r.url).pathname));

  const current = await currentShell();
  const before = current && (await textOf(current.cache, '/asset-manifest.json'));
  if (current && before === list && (await textOf(current.cache, '/index.html')) === html) {
    const have = await paths(current.cache);
    if (files.every((url) => have.has(url))) return cleanUp(current.name, runtime);
  }

  // Carries on with a download that was cut short, as long as it is still the same release.
  let name = '';
  for (const other of await shellNames()) {
    if (other === current?.name || order(other) < order(current?.name || '')) continue;
    if (!name && (await textOf(await caches.open(other), '/asset-manifest.json')) === list) name = other;
    else await caches.delete(other);
  }
  name ||= SHELL + (Math.max(0, ...(await shellNames()).map(order)) + 1);
  const next = await caches.open(name);
  await next.put('/asset-manifest.json', new Response(list, { headers: { 'content-type': 'application/json' } }));
  const have = await paths(next);
  const missing = files.filter((url) => !have.has(url));
  const sameRuntime = Boolean(before) && JSON.parse(before).runtime === runtime;
  // A few at a time, so a slow phone connection stays usable.
  for (let i = 0; i < missing.length; i += 6) {
    await Promise.all(missing.slice(i, i + 6).map(async (url) => {
      // Files with a hash in their name never change, the others only with the libraries they belong to.
      const unchanged = url.startsWith('/assets/') || (sameRuntime && RUNTIME_PATHS.test(url));
      const copy = current && unchanged && (await current.cache.match(url));
      await next.put(url, copy || (await download(url)));
    }));
  }
  // The switch: from this write on, the new release is the one served offline.
  // Built anew, because a response that a host redirected on the way may not answer a navigation.
  await next.put('/index.html', new Response(html, { headers: pageRes.headers }));
  found = null;
  await cleanUp(name, runtime);
}

let queue = Promise.resolve();
/** One at a time: two tabs that start together ask for the same release twice. */
function warm() {
  queue = queue.then(warmShell, warmShell);
  return queue;
}

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => !k.startsWith(SHELL) && k !== RUNTIME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data !== 'warm-shell') return;
  // `ok`: the newest release is stored. `stored`: a whole release is, which is what starting offline takes.
  const reply = async (ok) => event.ports[0] && event.ports[0].postMessage({ ok, stored: ok || Boolean(await currentShell()) });
  event.waitUntil(warm().then(() => reply(true), () => reply(false)));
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

async function cacheFirst(request, runtime) {
  const current = await currentShell();
  // The current shell first: a file that keeps its name between releases may also sit in another one.
  const hit = (current && (await current.cache.match(request, { ignoreVary: true }))) || (await caches.match(request, { ignoreVary: true }));
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok && res.status === 200) {
    const cache = runtime ? await caches.open(RUNTIME) : current?.cache;
    // A full disk must not break the response itself.
    await cache?.put(request, res.clone()).catch(() => undefined);
  }
  return res;
}

/** Rejects when `promise` takes longer than `ms`. */
const within = (ms, promise) => new Promise((resolve, reject) => {
  setTimeout(() => reject(new Error('too slow')), ms);
  promise.then(resolve, reject);
});

/**
 * The network first, so that a new release shows at once. Its page is not stored here: that is warmShell's job,
 * once everything the page needs is stored. Offline, or on a connection that stalls, the stored release answers.
 */
async function navigate(request) {
  const stored = await currentShell().then((shell) => shell?.cache.match('/index.html')).catch(() => undefined);
  try {
    // Without a stored page there is nothing to fall back on, so the network gets all the time it needs.
    return await (stored ? within(START_PAGE_MS, fetch(request)) : fetch(request));
  } catch {
    return stored || Response.error();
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
    event.respondWith(cacheFirst(request, true));
  } else if (url.pathname.startsWith('/assets/') || STATIC.test(url.pathname)) {
    event.respondWith(cacheFirst(request, false));
  }
});
