// Page + revision logic for ONE page, run inside that page's room (src/room.js) on the room's own
// storage through a KV-shaped adapter (src/dokv.js). "env.KV" here is that adapter.
//
//   p:<slug>          -> current content     metadata: { t,l,v,r,c,u,s,x,b,a,w }
//   r:<slug>:<rev>    -> older revision       metadata: { r,u,s,l,a }
//
// metadata keys:
//   t title · l language · v visibility · r revision · c created ms · u updated ms
//   s size bytes · x expires-at ms (0 = never) · b burn-after-read (0/1)
//   a last editor (user name) · w when the current revision started (live autosaves coalesce)
//
// The main page ("index") is open to everyone, so it is always public, never expires or burns.

import { HttpError, normVis } from './util.js';

const P = 'p:';
const R = 'r:';
const VIS = new Set(['public', 'common', 'private']);

const clip = (s, n) => String(s ?? '').slice(0, n);
const normLang = (l) => (/^[a-z0-9+#._-]{1,24}$/i.test(String(l || '')) ? String(l).toLowerCase() : 'text');
const alive = (m) => !(m && m.x && m.x <= Date.now());

const UNITS = { s: 1, m: 60, h: 3600, d: 86400, w: 604800, y: 31536000 };
export function parseDuration(v) {
  if (v === undefined) return undefined;
  if (v === null || v === '' || v === 0 || v === 'never' || v === 'none' || v === 'off') return 0;
  if (typeof v === 'number') return v;
  const m = String(v).trim().match(/^(\d+)\s*([smhdwy]?)$/i);
  if (!m) throw new HttpError(400, `bad duration "${v}" (try 10m, 1h, 1d, 1w, never)`);
  return Number(m[1]) * UNITS[(m[2] || 's').toLowerCase()];
}

function resolveExpiry(input, prevX, now) {
  const secs = parseDuration(input);
  let x = secs === undefined ? prevX || 0 : secs === 0 ? 0 : now + Math.min(Math.max(secs, 60), 31536000) * 1000;
  return x;
}

const fixVis = (m) => (m.v === 'unlisted' ? { ...m, v: 'common' } : m);

export async function read(env, slug, rev, c) {
  const cur = await env.KV.getWithMetadata(P + slug);
  if (cur.value === null || !alive(cur.metadata)) return null;
  const meta = fixVis(cur.metadata || {});
  if (rev == null || rev === meta.r) return { slug, content: cur.value, meta, current: true };
  if (rev < 1 || rev > meta.r) return null;
  // Old revisions never change -> cache them at the edge for a day.
  const old = await env.KV.getWithMetadata(`${R}${slug}:${rev}`);
  if (old.value === null) return null;
  return { slug, content: old.value, meta: fixVis({ ...meta, ...(old.metadata || {}), r: rev, latest: meta.r }), current: false };
}

// Uncached read of the current version (live rooms load from here).
export async function readLatest(env, slug) {
  const cur = await env.KV.getWithMetadata(P + slug);
  if (cur.value === null || !alive(cur.metadata)) return null;
  return { slug, content: cur.value, meta: fixVis(cur.metadata || {}), current: true };
}

const sameMeta = (a, b) => a.t === b.t && a.l === b.l && a.v === b.v && a.x === b.x && a.b === b.b && (a.k || '') === (b.k || '') && (a.km || '') === (b.km || '');

// opts.author: who made the change. opts.coalesce (ms): live autosaves within this window of the
// current revision's start update it in place instead of creating a new revision each time.
// opts.linkRaw: that link serves the page's raw text itself (public, read-only) instead of redirecting to it
// opts.link: the page's custom link ("provider:name", '' = none), set only by src/links.js callers, never from request input
export async function write(env, slug, input, c, { createOnly = false, author = '', coalesce = 0, link, linkRaw } = {}) {
  if (slug === 'index') input = { ...input, visibility: 'public', expires: 'never', burn: false };
  const cur = await env.KV.getWithMetadata(P + slug);
  const exists = cur.value !== null && alive(cur.metadata);
  const prev = exists ? cur.metadata || { r: 1 } : null;

  if (createOnly && exists) throw new HttpError(409, `page "${slug}" already exists`);
  if (input.baseRev != null && exists && Number(input.baseRev) !== prev.r) {
    throw new HttpError(409, `conflict: "${slug}" is at rev ${prev.r}, you edited rev ${input.baseRev}`);
  }

  const content = input.content !== undefined ? String(input.content) : exists ? cur.value : '';
  const size = new TextEncoder().encode(content).length;
  if (size > c.maxPageKB * 1024) throw new HttpError(413, `page too large (${size} bytes, max ${c.maxPageKB} KB)`);

  const now = Date.now();
  const changed = !exists || content !== cur.value;
  const vis = normVis(input.visibility ?? prev?.v ?? c.defaultVisibility);
  if (!VIS.has(vis)) throw new HttpError(400, 'visibility must be public, common or private');

  // a private page belongs to the person who made it private (or created it that way)
  const owner = vis !== 'private' ? '' : prev?.v === 'private' ? prev.o || prev.a || author : author;

  const merge = !!(exists && changed && coalesce > 0 && now - (prev.w || prev.u || 0) < coalesce);
  const newRev = exists && changed && !merge;
  const meta = {
    t: clip(input.title ?? prev?.t ?? '', 120),
    l: normLang(input.lang ?? prev?.l ?? 'md'),
    v: vis,
    r: exists ? (newRev ? (prev.r || 1) + 1 : prev.r || 1) : 1,
    c: prev?.c ?? now,
    u: now,
    s: size,
    x: resolveExpiry(input.expires, prev?.x, now),
    b: input.burn !== undefined ? (input.burn && input.burn !== 'off' && input.burn !== 'false' ? 1 : 0) : prev?.b ?? 0,
    a: clip(changed ? author || prev?.a || '' : prev?.a || '', 24),
    ...(owner ? { o: clip(owner, 24) } : {}),
    ...((link !== undefined ? link : prev?.k) ? { k: clip(link !== undefined ? link : prev.k, 100) } : {}),
    ...((link !== undefined ? link && linkRaw : prev?.k && prev?.km === 'raw') ? { km: 'raw' } : {}), // the link serves the raw file
    w: !exists || newRev ? now : prev.w || prev.u || now,
  };

  if (exists && !changed && sameMeta(prev, meta)) return { slug, meta: prev, content, unchanged: true };

  const ops = [];
  if (newRev && c.maxRevisions > 0) {
    const rOpts = { metadata: { r: prev.r || 1, u: prev.u || now, s: prev.s || 0, l: prev.l || 'md', a: prev.a || '' } };
    if (meta.x) rOpts.expiration = Math.floor(meta.x / 1000);
    ops.push(env.KV.put(`${R}${slug}:${prev.r || 1}`, cur.value, rOpts));
    const drop = (prev.r || 1) - c.maxRevisions;
    if (drop >= 1) ops.push(env.KV.delete(`${R}${slug}:${drop}`));
  }
  const opts = { metadata: meta };
  if (meta.x) opts.expiration = Math.floor(meta.x / 1000);
  ops.push(env.KV.put(P + slug, content, opts));
  await Promise.all(ops);
  return { slug, meta, content, created: !exists };
}

async function listKeys(env, prefix) {
  const keys = [];
  let cursor;
  do {
    const res = await env.KV.list({ prefix, cursor });
    keys.push(...res.keys);
    cursor = res.list_complete ? null : res.cursor;
  } while (cursor && keys.length < 20000);
  return keys;
}

export const pageInfo = (slug, m = {}) => ({
  slug,
  title: m.t || '',
  lang: m.l || 'md',
  vis: normVis(m.v) || 'common',
  rev: m.r || 1,
  created: m.c || 0,
  updated: m.u || 0,
  size: m.s || 0,
  expires: m.x || 0,
  burn: !!m.b,
  link: m.k || '',
  linkRaw: m.km === 'raw',
  author: m.a || '',
  owner: m.v === 'private' ? m.o || m.a || '' : '',
});

export async function history(env, slug) {
  const cur = await env.KV.getWithMetadata(P + slug);
  if (cur.value === null || !alive(cur.metadata)) return null;
  const m = cur.metadata || {};
  const revs = (await listKeys(env, `${R}${slug}:`)).map((k) => ({
    rev: k.metadata?.r ?? Number(k.name.split(':').pop()),
    updated: k.metadata?.u || 0,
    size: k.metadata?.s || 0,
    author: k.metadata?.a || '',
  }));
  revs.push({ rev: m.r || 1, updated: m.u || 0, size: m.s || 0, author: m.a || '', current: true });
  revs.sort((a, b) => b.rev - a.rev);
  return { slug, vis: m.v, revisions: revs };
}

export async function remove(env, slug) {
  const cur = await env.KV.get(P + slug);
  const revs = await listKeys(env, `${R}${slug}:`);
  await Promise.all([env.KV.delete(P + slug), ...revs.map((k) => env.KV.delete(k.name))]);
  return cur !== null;
}

// Everything about a page, for moving or copying it to another room.
export async function dump(env, slug) {
  const cur = await env.KV.getWithMetadata(P + slug);
  if (cur.value === null || !alive(cur.metadata)) return null;
  const revs = [];
  for (const k of await listKeys(env, `${R}${slug}:`)) revs.push({ rev: Number(k.name.split(':').pop()), content: await env.KV.get(k.name), meta: k.metadata || {} });
  return { content: cur.value, meta: cur.metadata || {}, revs };
}

// Write a dumped page into this room (move / copy / migration from KV).
export async function load(env, slug, d, { keepHistory = true } = {}) {
  const now = Date.now();
  const m = { ...d.meta };
  if (!keepHistory) { Object.assign(m, { r: 1, c: now, u: now, w: now, b: 0 }); delete m.k; delete m.km; } // a copy does not share the original's custom link
  if (slug === 'index') Object.assign(m, { v: 'public', x: 0, b: 0 });
  const exp = m.x ? { expiration: Math.floor(m.x / 1000) } : {};
  await env.KV.put(P + slug, d.content, { metadata: m, ...exp });
  if (keepHistory) for (const r of d.revs || []) if (r.content != null) await env.KV.put(`${R}${slug}:${r.rev}`, r.content, { metadata: r.meta, ...exp });
  return { slug, meta: m };
}
