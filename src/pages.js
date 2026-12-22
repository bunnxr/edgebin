// Serving pages: the HTML app (with the page baked in so first paint needs no extra request) and
// raw text for /raw/<page> and curl. Pages come from their room (src/room.js).

import { isNoteLang } from '../public/assets/doc.js';
import { cfg, text, escHtml, userOf, parseRef, EXT } from './util.js';
import { roomCall } from './rooms.js';
import { appTags, HL_URL } from './assets.js';

const BOOTED = String(Date.now());

export async function page(request, env, url, ref, mode) {
  const c = cfg(env);
  const { slug, rev } = parseRef(ref.replace(/\/+$/, ''));
  if (!slug) return mode === 'raw' ? text('invalid page name\n', 400) : html(env, url, c, { slug: null, notFound: true }, 404);

  const user = await userOf(request, env);
  const authed = !!user;
  // older versions need a login, also of public pages (the app shows the login screen, or loads it with the saved token)
  if (rev != null && !authed) return mode === 'raw' ? text('older versions need a login\n', 401) : html(env, url, c, { slug, rev, needAuth: true }, 200, { private: true });
  // Burn-after-read in the browser: the HTML never carries the content. The app asks the reader to
  // confirm, then fetches via the API (owners send their token, so they never burn it). This also
  // stops chat link-preview bots from destroying the paste. Raw/curl reads burn it for guests.
  const { page: p, burned, denied } = await roomCall(env, slug, 'read', { rev, guest: !authed && mode === 'raw', as: user, rawPublic: mode === 'raw' && rev == null });

  // someone else's private page looks like no page at all; a guest is asked to log in
  if (denied && !authed) {
    if (mode === 'raw') return text('not found\n', 404);
    return html(env, url, c, { slug, rev, needAuth: true }, 200, { private: true });
  }
  if (p && p.meta.b && p.current && mode === 'html') {
    return html(env, url, c, { slug, rev, burnGate: true }, 200, { private: true });
  }

  if (mode === 'raw') {
    if (!p) return text(`not found: ${slug}\n`, 404);
    const etag = `"${slug}-${p.meta.r}-${p.meta.u || 0}"`;
    const headers = {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': cacheControl(p, burned),
      etag,
      'x-page-rev': String(p.meta.r),
    };
    if (p.meta.v === 'public') headers['access-control-allow-origin'] = '*';
    else headers['x-robots-tag'] = 'noindex';
    if (p.meta.v !== 'public' && p.meta.km === 'raw') headers['cache-control'] = 'public, max-age=0, must-revalidate'; // served publicly on purpose
    if (url.searchParams.has('dl')) {
      const base = slug.split('/').pop();
      // downloads are .md by default; ?dl=native keeps the page's own extension (.py, .json, …)
      const ext = url.searchParams.get('dl') === 'native' ? EXT[p.meta.l] || 'txt' : 'md';
      headers['content-disposition'] = `attachment; filename="${ext === 'Dockerfile' ? 'Dockerfile' : `${base}.${ext}`}"`;
    }
    if (!burned && request.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers });
    return new Response(request.method === 'HEAD' ? null : p.content, { headers });
  }

  const state = p ? { slug, rev, page: { slug, content: p.content, meta: p.meta, current: p.current } } : { slug, rev, notFound: true };
  return html(env, url, c, state, p ? 200 : 404, { page: p, request });
}

function cacheControl(p, burned) {
  if (burned || p.meta.b) return 'no-store';
  if (p.meta.v !== 'public' || !p.current) return 'private, no-store'; // only public pages may be kept by shared caches, and never their older versions
  return 'public, max-age=0, must-revalidate'; // revalidate with ETag -> cheap 304s
}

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
    .replace(/[#>*_`~\-[\]()|\\+=]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
}

export const deployId = (env) => (env.CF_VERSION_METADATA?.id || BOOTED).replace(/[^\w-]/g, '').slice(0, 12);

export async function html(env, url, c, state, status, { page: p, request, private: priv } = {}) {
  const shell = await getShell(env, url);
  const ver = (env.CF_VERSION_METADATA?.id || BOOTED).replace(/[^\w-]/g, '').slice(0, 12);
  const etag = p ? `W/"h-${state.slug}-${p.meta.r}-${p.meta.u || 0}-${ver}"` : null;
  const cacheable = p && !p.meta.b && p.meta.v === 'public';

  if (cacheable && request && request.headers.get('if-none-match') === etag) {
    return new Response(null, { status: 304, headers: { etag, 'cache-control': cacheControl(p, false) } });
  }

  // The main page is always titled with the site name; other pages show their own name.
  const name = p ? p.meta.t || state.slug.split('/').pop() : state.slug || 'not found'; // just the file name: the folder is in the path line
  const title = state.slug === 'index' ? c.siteName : `${name} · ${c.siteName}`;
  const desc = p && p.meta.v === 'public' ? describe(p.content) : c.siteName;
  const boot = { site: c.siteName, hljs: c.hljsUrl, maxUploadMB: c.maxUploadMB, guestUploadMB: c.guestUploadMB, defaultVis: c.defaultVisibility, live: true, ...state };
  const bootJson = JSON.stringify(boot).replace(/</g, '\\u003c').split(String.fromCharCode(0x2028)).join('\\u2028').split(String.fromCharCode(0x2029)).join('\\u2029');

  // what the browser may start on before the app has loaded (public/assets/theme.js)
  const ref = state.slug ? escHtml(state.slug.split('/').map(encodeURIComponent).join('/')) : '';
  const early = !ref || state.burnGate || p?.meta.b ? '' : (state.needAuth ? ` data-early="${ref}${state.rev != null ? '@' + state.rev : ''}"` : '') + (state.rev == null ? ` data-live="${ref}"` : '');
  // a script that is in this HTML: its colours and code font are needed right away
  const preload = p && c.hljsUrl && !isNoteLang(p.meta.l) ? `\n<link rel="preload" href="${HL_URL}" as="script">\n<link rel="preload" href="/assets/fonts/source-code-pro-var.woff2" as="font" type="font/woff2" crossorigin>` : '';

  // asset URLs carry the deploy id, so /assets/* can be cached forever (see public/_headers)
  const body = shell
    .split('__MANIFEST__').join(`/manifest.webmanifest?p=${state.slug === 'index' ? '' : encodeURIComponent(state.slug)}&v=${ver}`)
    .split('__V__').join(ver)
    .split('<!--EARLY-->').join(early)
    .split('<!--APP-->').join(appTags() + preload)
    .split('__TITLE__').join(escHtml(title))
    .split('__DESC__').join(escHtml(desc))
    .split('__ROBOTS__').join(p && p.meta.v === 'public' ? 'index,follow' : 'noindex,nofollow')
    .split('<!--BOOT-->').join(`<script id="boot" type="application/json">${bootJson}</script>`);

  const headers = {
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy': `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; connect-src 'self' ${url.origin.replace(/^http/, 'ws')}; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; form-action 'self'`,
    'x-frame-options': 'SAMEORIGIN',
    'cache-control': priv || !cacheable ? 'no-store' : cacheControl(p, false),
  };
  if (etag && cacheable) headers.etag = etag;
  if (!p || p.meta.v !== 'public') headers['x-robots-tag'] = 'noindex';
  if (p?.meta.b) headers['x-eb-nocache'] = '1'; // the service worker (public/assets/sw.js) must not keep a burn-after-read page
  return new Response(body, { status, headers });
}
