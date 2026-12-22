// The service worker: makes the installed app open instantly and work without a connection.
//   /assets/*?v=…  cached the first time they are fetched (their URLs carry a hash of the content, so a cached copy is never stale)
//                  (a file without ?v=, such as an icon, is never kept here: it always comes from the network)
//   pages       shown from the cache at once and refreshed in the background; with no network, the last copy is used.
//               A copy made by an older version of the app is only used when the network does not answer.
//               Live editing is not affected: the page's own socket reconnects and replays offline edits.
//   everything else (the API, images, raw text, the live socket) goes straight to the network.
// The deploy id below is filled in by the Worker (src/index.js), so each deploy replaces this worker and its caches.
const V = '__V__';
const APP = '__APP__'.split(' '); // the app files of this deploy, as a page links them
const ASSETS = 'eb-a-' + V;
const PAGES = 'eb-pages';
// while developing on this machine the deploy id never changes, so cached files would hide your edits: do nothing there
const DEV = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
const KEEP = 3; // asset caches from this many deploys back are kept, so an older cached page still finds its files

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const meta = await caches.open('eb-meta');
    const list = (await (await meta.match('versions'))?.json().catch(() => null)) || [];
    if (!list.includes(ASSETS)) list.push(ASSETS);
    const keep = list.slice(-KEEP);
    await meta.put('versions', new Response(JSON.stringify(keep)));
    for (const name of await caches.keys()) if (name.startsWith('eb-a-') && !keep.includes(name)) await caches.delete(name);
    await self.clients.claim();
  })());
});

async function asset(req) {
  const hit = await caches.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) (await caches.open(ASSETS)).put(req, res.clone());
  return res;
}

const offlinePage = () => new Response(
  '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>offline</title>' +
  '<body style="font:16px system-ui;background:#242424;color:#f4f4f4;padding:2rem"><h1 style="font-size:1.2rem">You are offline</h1>' +
  '<p>This page has not been opened on this device yet, so there is no saved copy. Pages you have opened before still work offline.</p>' +
  '<p><a style="color:#8fa9e0" href="">try again</a></p>',
  { status: 503, headers: { 'content-type': 'text/html; charset=utf-8' } });

async function page(e) {
  const req = e.request;
  const url = new URL(req.url);
  const key = url.origin + url.pathname;
  const cache = await caches.open(PAGES);
  const cached = await cache.match(key);
  const net = fetch(req).then(async (res) => {
    const ct = res.headers.get('content-type') || '';
    if (res.ok && ct.includes('text/html') && !res.headers.get('x-eb-nocache')) await cache.put(key, res.clone());
    return res;
  });
  if (cached) {
    e.waitUntil(net.catch(() => {}));
    const html = await cached.clone().text();
    if (APP.every((a) => html.includes(a))) return cached;
    // saved before the last deploy: it would start the old app, so wait a moment for the new page
    const late = new Promise((r) => setTimeout(r, 4000, cached));
    return Promise.race([net.then((res) => (res.status < 500 ? res : cached)).catch(() => cached), late]);
  }
  try { return await net; } catch { return offlinePage(); }
}

self.addEventListener('fetch', (e) => {
  if (DEV) return;
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (url.pathname.startsWith('/assets/') && url.searchParams.has('v')) return e.respondWith(asset(req)); // versioned: safe to keep
  if (req.mode === 'navigate' && !url.searchParams.has('raw') && !url.pathname.startsWith('/api/') && !url.pathname.startsWith('/raw/') && !url.pathname.startsWith('/i/')) e.respondWith(page(e));
});

// the app asks to forget saved pages (on log out)
self.addEventListener('message', (e) => { if (e.data === 'forget-pages') e.waitUntil(caches.delete(PAGES)); });
