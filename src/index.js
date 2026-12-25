// edgebin — live notes, pastebin and image host on Cloudflare Workers.
//
//   GET  /                     main page ("index"), open to everyone
//   GET  /<page>[@rev]         page in the app (curl/wget get raw text)        -> src/pages.js
//   GET  /raw/<page>[@rev]     raw text  (?dl to download)                     -> src/pages.js
//   GET  /i/<id>.<ext>         image (R2, edge-cached, immutable)              -> src/images.js
//   POST /  ·  PUT /<page>     curl shortcuts                                  -> src/cli.js
//   /api/*                     JSON API + the live-editing WebSocket           -> src/api.js
//   /_/up/<code> · /_/down/<code>  one-time file links                      -> src/files.js
//   /mcp                       MCP server so Claude can read and edit notes    -> src/mcp.js
//
// Storage: each page lives in its own room (Durable Object, src/room.js); the directory
// (src/directory.js) keeps the page list and search text; images are in R2.

import { err, text, secure, isCli, HttpError, normSlug } from './util.js';
import { page, deployId } from './pages.js';
import { api } from './api.js';
import { mcp } from './mcp.js';
import { cliCreate, cliPut } from './cli.js';
import { fileLink } from './files.js';
import * as images from './images.js';
import { BUILT } from './built.js';

export { Room } from './room.js';
export { Directory } from './directory.js';
export { Guard } from './guard.js';

export default {
  async fetch(request, env, ctx) {
    let res;
    try {
      res = await route(request, env, ctx);
    } catch (e) {
      if (e instanceof HttpError || (e && e.status >= 400 && e.status < 600)) {
        res = e.status === 401 ? err(401, e.message, { 'www-authenticate': 'Bearer' }) : err(e.status, e.message, e.retryAfter ? { 'retry-after': String(e.retryAfter) } : {});
      } else {
        console.error(e && e.stack ? e.stack : e);
        res = err(500, 'internal error');
      }
    }
    return res.status === 101 ? res : secure(res);
  },
};

async function route(request, env, ctx) {
  const url = new URL(request.url);
  const method = request.method;
  let path;
  try {
    path = decodeURIComponent(url.pathname);
  } catch {
    return err(400, 'bad path');
  }
  const readOnly = () => method === 'GET' || method === 'HEAD';

  if (path === '/mcp') return mcp(request, env);
  if (path.startsWith('/api/')) return api(request, env, ctx, url, path.slice(5));
  if (path.startsWith('/_/')) return fileLink(request, env, path.slice(3));
  if (path.startsWith('/i/')) return readOnly() ? images.serve(request, env, ctx, path.slice(3)) : err(405, 'method not allowed');
  if (path.startsWith('/raw/')) return readOnly() ? page(request, env, url, path.slice(5), 'raw') : err(405, 'method not allowed');
  if (path === '/manifest.webmanifest' && readOnly()) return webManifest(env, url);
  if (path === '/sw.js' && readOnly()) return serviceWorker(request, env, url);
  if (path === '/favicon.ico') return Response.redirect(new URL('/assets/favicon.svg', url).toString(), 301);
  if (path === '/robots.txt') return text('User-agent: *\nDisallow: /raw/\nDisallow: /api/\n', 200, { 'cache-control': 'public, max-age=86400' });

  if (method === 'POST' && path === '/') return cliCreate(request, env, url);
  if (method === 'PUT' && path !== '/') return cliPut(request, env, url, path.slice(1));
  if (!readOnly()) return err(405, 'method not allowed');

  const ref = path === '/' ? 'index' : path.slice(1);
  return page(request, env, url, ref, isCli(request) || url.searchParams.has('raw') ? 'raw' : 'html');
}

// The service worker lives at the site root so it can cover every page. Its source is a static asset;
// the deploy id is put in so each deploy is a new worker (and a new cache).
async function serviceWorker(request, env, url) {
  const r = await env.ASSETS.fetch(new Request(new URL('/assets/sw.js', url)));
  if (!r.ok) return err(404, 'no service worker');
  const body = (await r.text()).split('__V__').join(deployId(env)).split('__APP__').join(`app.js?v=${BUILT['app.js']} app.css?v=${BUILT['app.css']}`);
  return new Response(body, { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache', 'service-worker-allowed': '/' } });
}

// The install file (public/assets/manifest.webmanifest) with its start page set to the page it was asked for
// from. iPhones and Android use the start page, not the page you were on, so "Add to Home Screen" on /todo
// would otherwise open the front page. The icon is named after the page too, and each page is its own app
// (a different id), so /todo can be installed next to the main app, with its own window and taskbar icon.
async function webManifest(env, url) {
  const r = await env.ASSETS.fetch(new Request(new URL('/assets/manifest.webmanifest', url)));
  if (!r.ok) return err(404, 'no manifest');
  const m = await r.json();
  const v = deployId(env);
  for (const i of m.icons || []) if (i.src.startsWith('/assets/')) i.src += '?v=' + v; // a new deploy = new icon URLs, so installed apps and the home screen refresh their icon
  const slug = normSlug(url.searchParams.get('p') || '');
  if (slug && slug !== 'index') {
    m.id = '/' + slug; // its own app identity, so it installs separately from the main app and gets its own taskbar icon
    m.start_url = '/' + slug.split('/').map(encodeURIComponent).join('/') + '?source=pwa';
    const label = slug.split('/').pop().slice(0, 24);
    m.short_name = label;
    m.name = label + ' · ' + m.name;
  }
  return new Response(JSON.stringify(m), { headers: { 'content-type': 'application/manifest+json; charset=utf-8', 'cache-control': 'private, max-age=300' } });
}
