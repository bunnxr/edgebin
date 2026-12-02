// edgebin — a terminal-flavoured pastebin on Cloudflare Workers.
//
//   GET  /                     main page ("index")
//   GET  /<page>[@rev]         page in the app (curl/wget get raw text)
//   GET  /raw/<page>[@rev]     raw text  (?dl to download)
//   GET  /i/<id>.<ext>         image (R2, edge-cached, immutable)
//   POST /                     curl --data-binary @file  -> new random paste, returns URL
//   PUT  /<page>               curl -T file              -> create/replace a named page
//   GET  /api/live/<page>      WebSocket: live editing + presence (one Durable Object per page)
//   /api/*                     JSON API used by the UI (see README)

import { cfg, json, err, text, escHtml, secure, userOf, requireAuth, normSlug, parseRef, randomId, isCli, HttpError, EXT, userNames } from './util.js';
import * as store from './store.js';
import * as images from './images.js';

export { Room } from './room.js';

const BOOTED = String(Date.now());

export default {
  async fetch(request, env, ctx) {
    let res;
    try {
      res = await route(request, env, ctx);
    } catch (e) {
      if (e instanceof HttpError) {
        res = e.status === 401 ? err(401, e.message, { 'www-authenticate': 'Bearer' }) : err(e.status, e.message);
      } else {
        console.error(e && e.stack ? e.stack : e);
        res = err(500, 'internal error');
      }
    }
    return res.status === 101 ? res : secure(res);
  },
};

// ---------------------------------------------------------------- live rooms

const roomFor = (env, slug) => env.ROOMS.get(env.ROOMS.idFromName(slug));

async function roomCall(env, slug, action, body) {
  const r = await roomFor(env, slug).fetch('https://room/' + action, {
    method: 'POST',
    headers: { 'x-slug': slug, 'content-type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new HttpError(r.status, d.error || 'room error');
  return d;
}

// Every content write goes through the page's room, so people editing live see it at once and
// nothing they typed is lost. Without the ROOMS binding (plain tests) it writes KV directly.
async function writePage(env, slug, input, c, opts) {
  if (env.ROOMS) return roomCall(env, slug, 'write', { input, ...opts });
  const r = await store.write(env, slug, input, c, opts);
  return { slug, meta: r.meta, unchanged: !!r.unchanged, created: !!r.created };
}
const resetRoom = (env, slug, reason, to) => (env.ROOMS ? roomCall(env, slug, 'reset', { reason, to }).catch(() => {}) : null);
const flushRoom = (env, slug) => (env.ROOMS ? roomCall(env, slug, 'flush').catch(() => {}) : null);

async function route(request, env, ctx) {
  const url = new URL(request.url);
  const method = request.method;
  let path;
  try {
    path = decodeURIComponent(url.pathname);
  } catch {
    return err(400, 'bad path');
  }

  if (path.startsWith('/api/')) return api(request, env, ctx, url, path.slice(5));
  if (path.startsWith('/i/')) {
    if (method !== 'GET' && method !== 'HEAD') return err(405, 'method not allowed');
    return images.serve(request, env, ctx, path.slice(3));
  }
  if (path.startsWith('/raw/')) {
    if (method !== 'GET' && method !== 'HEAD') return err(405, 'method not allowed');
    return page(request, env, ctx, url, path.slice(5), 'raw');
  }
  if (path === '/favicon.ico') return Response.redirect(new URL('/assets/favicon.svg', url).toString(), 301);
  if (path === '/robots.txt') return text('User-agent: *\nDisallow: /raw/\nDisallow: /api/\n', 200, { 'cache-control': 'public, max-age=86400' });

  // curl-friendly writes
  if (method === 'POST' && path === '/') return cliCreate(request, env, ctx, url);
  if (method === 'PUT' && path !== '/') return cliPut(request, env, ctx, url, path.slice(1));
  if (method !== 'GET' && method !== 'HEAD') return err(405, 'method not allowed');

  const ref = path === '/' ? 'index' : path.slice(1);
  const mode = isCli(request) || url.searchParams.has('raw') ? 'raw' : 'html';
  return page(request, env, ctx, url, ref, mode);
}

// ---------------------------------------------------------------- pages

async function page(request, env, ctx, url, ref, mode) {
  const c = cfg(env);
  const { slug, rev } = parseRef(ref.replace(/\/+$/, ''));
  if (!slug) return mode === 'raw' ? text('invalid page name\n', 400) : html(env, url, c, { slug: null, notFound: true }, 404);

  const authed = !!(await userOf(request, env));
  const p = await store.read(env, slug, rev, c);

  if (p && p.meta.v === 'private' && !authed) {
    if (mode === 'raw') return text('not found\n', 404);
    return html(env, url, c, { slug, rev, needAuth: true }, 200, { private: true });
  }

  // Burn-after-read in the browser: send no content in the HTML. The app asks the reader to
  // confirm, then fetches via the API (owners send their token, so they never burn it).
  // This also stops chat link-preview bots from destroying the paste.
  if (p && p.meta.b && p.current && mode === 'html') {
    return html(env, url, c, { slug, rev, burnGate: true }, 200, { private: true });
  }

  let burned = false;
  if (p && p.meta.b && !authed && p.current) {
    burned = true;
    ctx.waitUntil(store.remove(env, slug).then(() => purgeList(url)));
  }

  if (mode === 'raw') {
    if (!p) return text(`not found: ${slug}\n`, 404);
    const etag = `"${slug}-${p.meta.r}-${p.meta.u || 0}"`;
    const headers = {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': cacheControl(p, burned),
      etag,
      'x-page-rev': String(p.meta.r),
      'access-control-allow-origin': p.meta.v === 'public' ? '*' : '',
    };
    if (!headers['access-control-allow-origin']) delete headers['access-control-allow-origin'];
    if (p.meta.v !== 'public') headers['x-robots-tag'] = 'noindex';
    if (url.searchParams.has('dl')) {
      const base = slug.split('/').pop();
      const ext = EXT[p.meta.l] || 'txt';
      headers['content-disposition'] = `attachment; filename="${ext === 'Dockerfile' ? 'Dockerfile' : `${base}.${ext}`}"`;
    }
    if (!burned && request.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers });
    return new Response(request.method === 'HEAD' ? null : p.content, { headers });
  }

  const state = p
    ? { slug, rev, page: { slug, content: p.content, meta: p.meta, current: p.current }, burned }
    : { slug, rev, notFound: true };
  return html(env, url, c, state, p ? 200 : 404, { page: p, burned, request });
}

function cacheControl(p, burned) {
  if (burned || p.meta.b) return 'no-store';
  if (p.meta.v === 'private') return 'private, no-store';
  if (!p.current) return 'public, max-age=31536000, immutable'; // old revisions never change
  return 'public, max-age=0, must-revalidate'; // revalidate with ETag -> cheap 304s
}

// ---------------------------------------------------------------- HTML shell

let shellCache = null;
async function getShell(env, url) {
  if (shellCache) return shellCache;
  const r = await env.ASSETS.fetch(new Request(new URL('/shell.html', url)));
  if (!r.ok) throw new Error('shell.html missing from ./public');
  shellCache = await r.text();
  return shellCache;
}

function describe(content) {
  return content
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/[#>*_`~\-[\]()|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
}

async function html(env, url, c, state, status, { page: p, burned, request, private: priv } = {}) {
  const shell = await getShell(env, url);
  const deploy = env.CF_VERSION_METADATA?.id || 'dev';
  const etag = p ? `W/"h-${state.slug}-${p.meta.r}-${p.meta.u || 0}-${deploy}"` : null;
  const cacheable = p && !burned && !p.meta.b && p.meta.v !== 'private';

  if (cacheable && request && request.headers.get('if-none-match') === etag) {
    return new Response(null, { status: 304, headers: { etag, 'cache-control': cacheControl(p, false) } });
  }

  // The main page is always titled with the site name; other pages show their own name.
  const name = p ? p.meta.t || state.slug : state.slug || 'not found';
  const title = state.slug === 'index' ? c.siteName : `${name} · ${c.siteName}`;
  const desc = p && p.meta.v !== 'private' ? describe(p.content) : c.siteName;
  const boot = { site: c.siteName, hljs: c.hljsUrl, maxUploadMB: c.maxUploadMB, guestUploadMB: c.guestUploadMB, defaultVis: c.defaultVisibility, live: !!env.ROOMS, ...state };
  const bootJson = JSON.stringify(boot).replace(/</g, '\\u003c').split(String.fromCharCode(0x2028)).join('\\u2028').split(String.fromCharCode(0x2029)).join('\\u2029');

  // asset URLs carry the deploy id, so /assets/* can be cached forever (see public/_headers)
  const ver = (env.CF_VERSION_METADATA?.id || BOOTED).replace(/[^\w-]/g, '').slice(0, 12);
  const body = shell
    .split('__V__').join(ver)
    .split('__TITLE__').join(escHtml(title))
    .split('__DESC__').join(escHtml(desc))
    .split('__ROBOTS__').join(p && p.meta.v === 'public' ? 'index,follow' : 'noindex,nofollow')
    .split('<!--BOOT-->').join(`<script id="boot" type="application/json">${bootJson}</script>`);

  let scriptSrc = "'self'";
  if (c.hljsUrl && /^https:\/\//.test(c.hljsUrl)) scriptSrc += ' ' + new URL(c.hljsUrl).origin;
  const headers = {
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy': `default-src 'self'; script-src ${scriptSrc}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; connect-src 'self' ${url.origin.replace(/^http/, 'ws')}; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`,
    'x-frame-options': 'DENY',
    'cache-control': priv || !cacheable ? 'no-store' : cacheControl(p, false),
  };
  if (etag && cacheable) headers.etag = etag;
  if (!p || p.meta.v !== 'public') headers['x-robots-tag'] = 'noindex';
  return new Response(body, { status, headers });
}

// ---------------------------------------------------------------- list cache (per edge location)

const listKey = (url, authed) => new Request(`${url.origin}/__cache/pages/${authed ? 'all' : 'public'}`);

async function cachedList(env, ctx, url, authed) {
  const key = listKey(url, authed);
  const hit = await caches.default.match(key);
  if (hit) return hit.json();
  const pages = await store.list(env, authed);
  const res = new Response(JSON.stringify(pages), { headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=30' } });
  ctx.waitUntil(caches.default.put(key, res));
  return pages;
}

async function purgeList(url) {
  await Promise.all([caches.default.delete(listKey(url, true)), caches.default.delete(listKey(url, false))]);
}

// ---------------------------------------------------------------- JSON API

async function readInput(request, url) {
  const ct = request.headers.get('content-type') || '';
  const q = url.searchParams;
  let input = {};
  if (ct.includes('application/json')) {
    try {
      input = await request.json();
    } catch {
      throw new HttpError(400, 'invalid JSON body');
    }
    if (!input || typeof input !== 'object') throw new HttpError(400, 'invalid JSON body');
  } else {
    input.content = await request.text();
  }
  // query params work for both (handy from curl)
  for (const [k, alias] of [['title'], ['lang'], ['visibility', 'vis'], ['expires', 'exp'], ['burn']]) {
    const v = q.get(k) ?? (alias ? q.get(alias) : null);
    if (v !== null && input[k] === undefined) input[k] = v;
  }
  if (input.burn === 'false' || input.burn === '0') input.burn = false;
  return input;
}

const pathOf = (slug) => '/' + (slug === 'index' ? '' : slug);

async function newRandomSlug(env) {
  for (let i = 0; i < 5; i++) {
    const s = randomId(6);
    if ((await env.KV.get('p:' + s)) === null) return s;
  }
  return randomId(10);
}

async function api(request, env, ctx, url, route) {
  const c = cfg(env);
  const m = request.method;
  const user = await userOf(request, env);
  const authed = !!user;

  if (route === 'whoami') {
    // user names (never tokens) help explain a failed login
    const names = userNames(env);
    return json({ authed, user, site: c.siteName, maxUploadMB: c.maxUploadMB, guestUploadMB: c.guestUploadMB, configured: names.users.length > 0, users: names.users, tooShort: names.tooShort });
  }

  // live editing socket (the room checks the token itself, sent as the first message)
  if (route.startsWith('live/')) {
    if ((request.headers.get('upgrade') || '').toLowerCase() !== 'websocket') return err(426, 'expected a websocket upgrade');
    if (!env.ROOMS) return err(501, 'live editing needs the ROOMS Durable Object binding');
    const slug = normSlug(route.slice(5));
    if (!slug) return err(400, 'invalid page name');
    const headers = new Headers(request.headers);
    headers.set('x-slug', slug);
    return roomFor(env, slug).fetch('https://room/ws', { headers });
  }

  if (route === 'pages') {
    if (m === 'GET') return json({ pages: await cachedList(env, ctx, url, authed) });
    if (m === 'POST') {
      requireAuth(authed);
      const input = await readInput(request, url);
      const slug = await newRandomSlug(env);
      const r = await writePage(env, slug, input, c, { createOnly: true, author: user });
      ctx.waitUntil(purgeList(url));
      return json({ slug, url: url.origin + pathOf(slug), meta: r.meta }, { status: 201 });
    }
    return err(405, 'method not allowed');
  }

  if (route.startsWith('pages/')) {
    const { slug, rev } = parseRef(route.slice(6));
    if (!slug) return err(400, 'invalid page name');
    if (m === 'GET') {
      const p = await store.read(env, slug, rev, c);
      if (!p) return err(404, `no such page: ${slug}`);
      if (p.meta.v === 'private' && !authed) return err(404, `no such page: ${slug}`);
      if (p.meta.b && !authed && p.current) ctx.waitUntil(store.remove(env, slug).then(() => purgeList(url)));
      return json({ slug, content: p.content, meta: p.meta, current: p.current });
    }
    if (m === 'PUT') {
      requireAuth(authed);
      if (rev != null) return err(400, 'cannot write to an old revision');
      const input = await readInput(request, url);
      const r = await writePage(env, slug, input, c, { createOnly: !!input.createOnly, author: user });
      if (!r.unchanged) ctx.waitUntil(purgeList(url));
      return json({ slug, url: url.origin + pathOf(slug), meta: r.meta, unchanged: !!r.unchanged, created: !!r.created });
    }
    if (m === 'DELETE') {
      requireAuth(authed);
      await resetRoom(env, slug, 'deleted'); // first, so the room can't save it back
      const existed = await store.remove(env, slug);
      ctx.waitUntil(purgeList(url));
      return existed ? json({ deleted: slug }) : err(404, `no such page: ${slug}`);
    }
    return err(405, 'method not allowed');
  }

  if (route.startsWith('history/') && m === 'GET') {
    const slug = normSlug(route.slice(8));
    if (!slug) return err(400, 'invalid page name');
    const h = await store.history(env, slug);
    if (!h || (h.vis === 'private' && !authed)) return err(404, `no such page: ${slug}`);
    return json(h);
  }

  if ((route === 'move' || route === 'copy') && m === 'POST') {
    requireAuth(authed);
    const body = await request.json().catch(() => ({}));
    const from = normSlug(body.from || '');
    const to = normSlug(body.to || '');
    if (!from || !to) return err(400, 'need valid "from" and "to" page names');
    if (from === to) return err(400, 'source and destination are the same');
    await flushRoom(env, from); // live edits that haven't reached KV yet
    const r = await store.copy(env, from, to, { move: route === 'move' });
    await resetRoom(env, to, 'replaced');
    if (route === 'move') await resetRoom(env, from, 'moved', to);
    ctx.waitUntil(purgeList(url));
    return json({ ...r, url: url.origin + pathOf(to) });
  }

  if (route === 'grep' && m === 'GET') {
    const q = (url.searchParams.get('q') || '').trim();
    if (q.length < 2) return err(400, 'query too short');
    return json({ q, hits: await store.grep(env, authed, q) });
  }

  if (route === 'upload' && m === 'POST') {
    // guests may paste images into the open main page, with a smaller cap (GUEST_UPLOAD_MB)
    if (!authed && !(c.guestUploadMB > 0)) requireAuth(false);
    return images.upload(request, env, url, authed ? c.maxUploadMB : c.guestUploadMB, user || 'guest');
  }

  if (route === 'images' && m === 'GET') {
    requireAuth(authed);
    return json({ images: await images.list(env) });
  }

  if (route.startsWith('images/') && m === 'DELETE') {
    requireAuth(authed);
    return images.remove(env, request, route.slice(7));
  }

  if (route === 'export' && m === 'GET') {
    requireAuth(authed);
    const pages = await store.exportAll(env);
    return json(
      { site: c.siteName, exported: new Date().toISOString(), pages },
      { headers: { 'content-disposition': `attachment; filename="${c.siteName}-export.json"` } },
    );
  }

  return err(404, 'no such endpoint');
}

// ---------------------------------------------------------------- curl shortcuts

async function cliCreate(request, env, ctx, url) {
  const c = cfg(env);
  const user = await userOf(request, env);
  requireAuth(!!user);
  const input = await readInput(request, url);
  if (!input.content) return text('empty body\n', 400);
  const slug = await newRandomSlug(env);
  await writePage(env, slug, input, c, { createOnly: true, author: user });
  ctx.waitUntil(purgeList(url));
  return text(`${url.origin}/${slug}\n`, 201);
}

async function cliPut(request, env, ctx, url, ref) {
  const c = cfg(env);
  const user = await userOf(request, env);
  requireAuth(!!user);
  const slug = normSlug(ref);
  if (!slug) return text('invalid page name\n', 400);
  const input = await readInput(request, url);
  const r = await writePage(env, slug, input, c, { author: user });
  if (!r.unchanged) ctx.waitUntil(purgeList(url));
  return text(`${url.origin}${pathOf(slug)}  (rev ${r.meta.r})\n`, r.created ? 201 : 200);
}
