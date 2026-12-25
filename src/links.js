// Custom links for pages, made by your other Workers.
//
// A page's settings can give it a short address like bunnxr.com/xyz. bunnxr.com is answered by the portfolio
// Worker, which hands every path that is not one of its own files to the shortener Worker; the shortener looks
// the name up in its KV and redirects. So a custom link here is just a record in the shortener that points at
// this page. This file is the whole connection: it talks to the shortener through a service binding
// (SHORTENER in wrangler.toml), the same way the shortener talks to r2-files. Nothing here needs the shortener
// to change, and nothing else in edgebin knows how the shortener works.
//
// A page remembers its link in its metadata as "provider:name" (meta.k), e.g. "shortener:xyz". With meta.km = 'raw' the
// link serves the page's raw text itself (public, read-only; the page stays editable only by its owner) instead of redirecting.
//
// To use another Worker for links, add an entry to PROVIDERS below (id, label, host, available, add / rename /
// retarget / remove) and it shows up in every page's settings.
//
// Optional dashboard variables:   LINK_HOST (default bunnxr.com)   LINK_ADMIN_HOST (default links.bunnxr.com)

import { HttpError } from './util.js';

const NAME_RE = /^(?!.*\.\.)[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9_-])?$/; // the shortener's own rule
const RESERVED = new Set(['favicon.ico', 'favicon.svg', '404', '404.html', 'index', 'index.html']); // files of the portfolio Worker

export const parseKey = (k) => {
  const i = String(k || '').indexOf(':');
  return i > 0 ? { provider: k.slice(0, i), name: k.slice(i + 1) } : null;
};
export const keyOf = (provider, name) => `${provider}:${name}`;

// ---- the shortener ----
const shortener = {
  id: 'shortener',
  label: 'short link',
  available: (env) => !!env.SHORTENER,
  host: (env) => env.LINK_HOST || 'bunnxr.com',
  async call(env, path, init = {}) {
    let r;
    try {
      r = await env.SHORTENER.fetch(new Request(`https://${env.LINK_ADMIN_HOST || 'links.bunnxr.com'}/_api/${path}`, init));
    } catch (e) {
      throw new HttpError(502, 'the shortener Worker could not be reached: ' + (e.message || e));
    }
    const d = await r.json().catch(() => ({}));
    if (r.status === 401) throw new HttpError(502, 'the shortener refused edgebin (it checks Cloudflare Access on its API); see src/links.js');
    if (!r.ok) throw new HttpError(r.status === 409 ? 409 : r.status === 404 ? 404 : 400, d.error || `the shortener said ${r.status}`);
    return d;
  },
  post: (env, path, body) => shortener.call(env, path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  // proxy: the shortener fetches the target and serves it from the short address (the raw file) instead of redirecting
  add: (env, name, target, title, proxy) => shortener.post(env, 'add', { slug: name, target, title, proxy: !!proxy }),
  rename: (env, from, to, target, title, proxy) => shortener.post(env, 'edit', { slug: from, newSlug: to, target, title, proxy: !!proxy }),
  retarget: (env, name, target, title, proxy) => shortener.post(env, 'edit', { slug: name, target, title, proxy: !!proxy }),
  remove: (env, name) => shortener.call(env, `delete?slug=${encodeURIComponent(name)}`, { method: 'DELETE' }),
};

const PROVIDERS = { shortener };

// What the settings window offers
export const listProviders = (env) => Object.values(PROVIDERS).filter((p) => p.available(env)).map((p) => ({ id: p.id, label: p.label, host: p.host(env) }));

export function checkName(name) {
  if (!NAME_RE.test(name)) throw new HttpError(400, 'a link name is letters, numbers, dots, - and _ (up to 64), starting with a letter or number and not ending with a dot');
  if (RESERVED.has(name)) throw new HttpError(400, `"${name}" is reserved`);
}

const provider = (env, id) => {
  const p = PROVIDERS[id];
  if (!p || !p.available(env)) throw new HttpError(400, `no link service called "${id}" is connected`);
  return p;
};
const titleOf = (title, slug) => `page: ${title || slug}`.slice(0, 80);

// Make a page's link what it should be. cur: its present key (meta.k), want: { provider, name } or null to
// remove the link. Returns the new key ('' for none). Throws (nothing changed) if the name is taken.
export async function applyLink(env, { cur, want, target, title, slug }) {
  const old = parseKey(cur);
  if (!want) {
    if (old && PROVIDERS[old.provider]?.available(env)) await PROVIDERS[old.provider].remove(env, old.name).catch(() => {});
    return '';
  }
  checkName(want.name);
  const p = provider(env, want.provider);
  const t = titleOf(title, slug);
  if (old && old.provider === want.provider) {
    try {
      if (old.name === want.name) await p.retarget(env, want.name, target, t, want.raw);
      else await p.rename(env, old.name, want.name, target, t, want.raw);
    } catch (e) {
      if (e.status !== 404) throw e;
      await p.add(env, want.name, target, t, want.raw); // the old record was deleted behind our back: make it again
    }
  } else {
    await p.add(env, want.name, target, t, want.raw);
    if (old && PROVIDERS[old.provider]?.available(env)) await PROVIDERS[old.provider].remove(env, old.name).catch(() => {});
  }
  return keyOf(want.provider, want.name);
}

// the page was moved: the same link now points at the new address
export async function retarget(env, cur, target, title, slug, raw = false) {
  const old = parseKey(cur);
  if (!old || !PROVIDERS[old.provider]?.available(env)) return;
  await PROVIDERS[old.provider].retarget(env, old.name, target, titleOf(title, slug), raw).catch((e) => console.error('link retarget', e));
}
// the page was deleted: its link goes too
export async function dropLink(env, cur) {
  const old = parseKey(cur);
  if (!old || !PROVIDERS[old.provider]?.available(env)) return;
  await PROVIDERS[old.provider].remove(env, old.name).catch((e) => console.error('link remove', e));
}
