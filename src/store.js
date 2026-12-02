// Page storage on Workers KV.
//
//   p:<slug>          -> current content     metadata: { t,l,v,r,c,u,s,x,b,a,w }
//   r:<slug>:<rev>    -> older revision       metadata: { r,u,s,l,a }
//
// metadata keys (kept tiny — KV allows 1024 bytes and returns it with list()):
//   t title · l language · v visibility · r revision · c created ms · u updated ms
//   s size bytes · x expires-at ms (0 = never) · b burn-after-read (0/1)
//   a last editor (user name) · w when the current revision started (live autosaves coalesce)
//
// The main page ("index") is open to everyone, so it is always public, never expires or burns.

import { HttpError } from './util.js';

const P = 'p:';
const R = 'r:';
const VIS = new Set(['public', 'unlisted', 'private']);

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
  if (x && x - now < 61_000) x = now + 61_000; // KV needs >= 60s in the future
  return x;
}

export async function read(env, slug, rev, c) {
  const cur = await env.KV.getWithMetadata(P + slug, { type: 'text', cacheTtl: c.kvCacheTtl });
  if (cur.value === null || !alive(cur.metadata)) return null;
  const meta = cur.metadata || {};
  if (rev == null || rev === meta.r) return { slug, content: cur.value, meta, current: true };
  if (rev < 1 || rev > meta.r) return null;
  // Old revisions never change -> cache them at the edge for a day.
  const old = await env.KV.getWithMetadata(`${R}${slug}:${rev}`, { type: 'text', cacheTtl: 86400 });
  if (old.value === null) return null;
  return { slug, content: old.value, meta: { ...meta, ...(old.metadata || {}), r: rev, latest: meta.r }, current: false };
}

// Uncached read of the current version (live rooms load from here).
export async function readLatest(env, slug) {
  const cur = await env.KV.getWithMetadata(P + slug, { type: 'text' });
  if (cur.value === null || !alive(cur.metadata)) return null;
  return { slug, content: cur.value, meta: cur.metadata || {}, current: true };
}

const sameMeta = (a, b) => a.t === b.t && a.l === b.l && a.v === b.v && a.x === b.x && a.b === b.b;

// opts.author: who made the change. opts.coalesce (ms): live autosaves within this window of the
// current revision's start update it in place instead of creating a new revision each time.
export async function write(env, slug, input, c, { createOnly = false, author = '', coalesce = 0 } = {}) {
  if (slug === 'index') input = { ...input, visibility: 'public', expires: 'never', burn: false };
  const cur = await env.KV.getWithMetadata(P + slug, { type: 'text' });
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
  const vis = input.visibility ?? prev?.v ?? c.defaultVisibility;
  if (!VIS.has(vis)) throw new HttpError(400, 'visibility must be public, unlisted or private');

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
  vis: m.v || 'unlisted',
  rev: m.r || 1,
  created: m.c || 0,
  updated: m.u || 0,
  size: m.s || 0,
  expires: m.x || 0,
  burn: !!m.b,
  author: m.a || '',
});

export async function list(env, authed) {
  const keys = await listKeys(env, P);
  const out = [];
  for (const k of keys) {
    const m = k.metadata || {};
    if (!alive(m)) continue;
    if (!authed && m.v !== 'public') continue;
    out.push(pageInfo(k.name.slice(P.length), m));
  }
  out.sort((a, b) => (a.slug === 'index' ? -1 : b.slug === 'index' ? 1 : b.updated - a.updated));
  return out;
}

export async function history(env, slug) {
  const cur = await env.KV.getWithMetadata(P + slug, { type: 'text' });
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

// Copy (keepHistory=false) or move (keepHistory=true, then delete source).
export async function copy(env, from, to, { move = false } = {}) {
  const [src, dst] = await Promise.all([
    env.KV.getWithMetadata(P + from, { type: 'text' }),
    env.KV.getWithMetadata(P + to, { type: 'text' }),
  ]);
  if (src.value === null || !alive(src.metadata)) throw new HttpError(404, `no such page: ${from}`);
  if (dst.value !== null && alive(dst.metadata)) throw new HttpError(409, `page "${to}" already exists`);
  const now = Date.now();
  const m = { ...(src.metadata || {}) };
  if (!move) Object.assign(m, { r: 1, c: now, u: now, w: now, b: 0 });
  if (to === 'index') Object.assign(m, { v: 'public', x: 0, b: 0 });
  const opts = { metadata: m };
  if (m.x) opts.expiration = Math.floor(Math.max(m.x, now + 61_000) / 1000);
  await env.KV.put(P + to, src.value, opts);
  if (move) {
    const revs = await listKeys(env, `${R}${from}:`);
    for (const k of revs) {
      const v = await env.KV.get(k.name);
      if (v !== null) await env.KV.put(`${R}${to}:${k.name.split(':').pop()}`, v, { metadata: k.metadata, ...(opts.expiration ? { expiration: opts.expiration } : {}) });
    }
    await remove(env, from);
  }
  return { slug: to, meta: m };
}

// Simple full-text search over every page you are allowed to see.
export async function grep(env, authed, q, { limit = 200 } = {}) {
  const pages = (await list(env, authed)).slice(0, 400);
  const needle = q.toLowerCase();
  const hits = [];
  for (let i = 0; i < pages.length && hits.length < limit; i += 25) {
    const batch = pages.slice(i, i + 25);
    const vals = await Promise.all(batch.map((p) => env.KV.get(P + p.slug, { type: 'text', cacheTtl: 60 })));
    batch.forEach((p, j) => {
      const v = vals[j];
      if (!v) return;
      if (p.slug.includes(needle) || p.title.toLowerCase().includes(needle)) hits.push({ slug: p.slug, line: 0, text: p.title || p.slug });
      const lines = v.split('\n');
      let n = 0;
      for (let k = 0; k < lines.length && n < 5 && hits.length < limit; k++) {
        if (lines[k].toLowerCase().includes(needle)) {
          hits.push({ slug: p.slug, line: k + 1, text: lines[k].slice(0, 200) });
          n++;
        }
      }
    });
  }
  return hits;
}

export async function exportAll(env) {
  const pages = await list(env, true);
  const out = [];
  for (let i = 0; i < pages.length; i += 25) {
    const batch = pages.slice(i, i + 25);
    const vals = await Promise.all(batch.map((p) => env.KV.get(P + p.slug)));
    batch.forEach((p, j) => out.push({ ...p, content: vals[j] ?? '' }));
  }
  return out;
}
