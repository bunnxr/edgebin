// Page + revision logic for ONE page, run inside that page's room (src/room.js) on the room's own
// storage through a KV-shaped adapter (src/dokv.js). "env.KV" here is that adapter.
//
//   p:<slug>          -> current content     metadata: { t,l,v,r,c,u,s,x,b,a,w,p }
//   r:<slug>:<rev>    -> older revision       metadata: { r,u,s,l,a,y,z,q,d }
//
// Older revisions are kept as small patches (public/assets/diff.js): with d set, the value only says how to get this
// revision's text back out of the next newer one. The newest older revision and every 50th are kept whole, so reading
// one never walks far. The current text is always whole. A revision never expires by itself (the page does), because
// older ones may be built from it.
//
// metadata keys:
//   t title · l language · v visibility · r revision · c created ms · u updated ms
//   s size bytes · x expires-at ms (0 = never) · b burn-after-read (0/1)
//   a last editor (user name) · w when the current revision started (live autosaves coalesce; 1 = finished,
//   typing goes into a new one) · p size of the revision before the current one
//   y short summary of what this revision changed · z made by Claude (1) · n [lines added, lines removed]
//
// The main page ("index") is open to everyone, so it is always public, never expires or burns.

import { HttpError, normVis } from './util.js';
import { applyPatch, countDiff, diffList, makePatch } from '../public/assets/diff.js';

const P = 'p:';
const R = 'r:';
const VIS = new Set(['public', 'common', 'private']);

const clip = (s, n) => String(s ?? '').slice(0, n);
const normLang = (l) => (/^[a-z0-9+#._-]{1,24}$/i.test(String(l || '')) ? String(l).toLowerCase() : 'text');
const WHOLE = 50; // every 50th revision is kept whole
const DUMP_MAX = 40e6; // characters of history that move along with a page (a room has 128 MB of memory)
export const cleanSummary = (s) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > 160 ? t.slice(0, 159).trimEnd() + '…' : t; };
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

// The text of an older revision: up to the nearest one kept whole, then the patches back down.
async function oldText(env, slug, rev) {
  const patches = [];
  for (let r = rev; ; r++) {
    const e = await env.KV.getWithMetadata(`${R}${slug}:${r}`);
    if (e.value === null) return null;
    if (!e.metadata?.d) return patches.reduceRight(applyPatch, e.value);
    patches.push(e.value);
  }
}

export async function read(env, slug, rev, c) {
  const cur = await env.KV.getWithMetadata(P + slug);
  if (cur.value === null || !alive(cur.metadata)) return null;
  const meta = fixVis(cur.metadata || {});
  if (rev == null || rev === meta.r) return { slug, content: cur.value, meta, current: true };
  if (rev < 1 || rev > meta.r) return null;
  const old = await env.KV.getWithMetadata(`${R}${slug}:${rev}`);
  const content = old.value === null ? null : old.metadata?.d ? await oldText(env, slug, rev) : old.value;
  if (content === null) return null;
  const { y, z, ...page } = meta; // those are about the current revision only
  const { d, n, q, ...own } = old.metadata || {};
  return { slug, content, meta: fixVis({ ...page, ...own, r: rev, latest: meta.r }), current: false };
}

// Uncached read of the current version (live rooms load from here).
export async function readLatest(env, slug) {
  const cur = await env.KV.getWithMetadata(P + slug);
  if (cur.value === null || !alive(cur.metadata)) return null;
  return { slug, content: cur.value, meta: fixVis(cur.metadata || {}), current: true };
}

const sameMeta = (a, b) => a.t === b.t && a.l === b.l && a.v === b.v && a.x === b.x && a.b === b.b && (a.k || '') === (b.k || '') && (a.km || '') === (b.km || '');

// opts.author: who made the change. opts.coalesce (ms): live autosaves update the current revision in place until the page
// has been left alone for this long, or the revision is an hour old. If such typing ends up back at the text of the
// revision before it, the revision is dropped: nothing changed. opts.close (ctrl+s): this revision is finished.
// opts.claude: Claude made the change (MCP). input.summary: a few words on what changed.
// opts.linkRaw: that link serves the page's raw text itself (public, read-only) instead of redirecting to it
// opts.link: the page's custom link ("provider:name", '' = none), set only by src/links.js callers, never from request input
const REV_MAX = 60 * 60_000; // a revision takes in at most this much typing

export async function write(env, slug, input, c, { createOnly = false, author = '', coalesce = 0, close = false, link, linkRaw, claude = false } = {}) {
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

  // typing never blends into a revision Claude made or one that has a summary: those say exactly what they changed
  const open = !!(exists && coalesce > 0 && !prev.y && !prev.z && now - (prev.u || 0) < coalesce && now - (prev.w || prev.u || 0) < REV_MAX);
  const merge = open && changed;
  const newRev = exists && changed && !merge;
  const y = changed ? cleanSummary(input.summary) : prev.y;
  const z = changed ? claude : prev.z;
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
    w: close && (open || changed) ? 1 : !exists || newRev ? now : prev.w || prev.u || now,
    ...(newRev ? { p: prev.s || 0 } : prev?.p != null ? { p: prev.p } : {}),
    ...(y ? { y } : {}),
    ...(z ? { z: 1 } : {}),
  };

  if (exists && !changed && sameMeta(prev, meta) && meta.w === (prev.w || prev.u || now)) return { slug, meta: prev, content, unchanged: true };

  const ops = [];
  if (merge && meta.r > 1 && prev.p === size) {
    const key = `${R}${slug}:${meta.r - 1}`;
    const before = await env.KV.getWithMetadata(key);
    const b = before.metadata;
    if (b && !b.d && before.value === content && b.l === meta.l) {
      for (const k of ['y', 'z', 'p']) delete meta[k];
      // finished, and a moment newer than it was, so a saved copy of the page is not taken for this one
      Object.assign(meta, { r: meta.r - 1, w: 1, u: (b.u || 0) + 1, a: b.a || '', ...(b.y ? { y: b.y } : {}), ...(b.z ? { z: 1 } : {}) });
      ops.push(env.KV.delete(key));
      // the newest older revision is always kept whole: it is the one before that now
      const k2 = `${R}${slug}:${meta.r - 1}`;
      const o = await env.KV.getWithMetadata(k2);
      if (o.value !== null && o.metadata?.d) { const { d, ...md } = o.metadata; ops.push(env.KV.put(k2, applyPatch(content, o.value), { metadata: md })); }
    }
  }
  // a name used again after its page expired starts with a clean history
  if (!exists) for (const k of await listKeys(env, `${R}${slug}:`)) ops.push(env.KV.delete(k.name));
  if (newRev && c.maxRevisions > 0) {
    const was = prev.r || 1;
    const md = { r: was, u: prev.u || now, s: prev.s || 0, l: prev.l || 'md', a: prev.a || '', ...(prev.y ? { y: prev.y } : {}), ...(prev.z ? { z: 1 } : {}) };
    // the revision before it can shrink to a patch now that the one after it is final
    const key = `${R}${slug}:${was - 1}`;
    const old = was > 1 ? await env.KV.getWithMetadata(key) : { value: null };
    if (old.value !== null && !old.metadata?.d) {
      const { patch, steps } = makePatch(cur.value, old.value);
      const [removed, added] = countDiff(steps, cur.value.split('\n'), old.value.split('\n')); // the patch runs backwards
      md.q = [added, removed];
      if ((was - 1) % WHOLE && patch.length < old.value.length * 0.8 && applyPatch(cur.value, patch) === old.value) ops.push(env.KV.put(key, patch, { metadata: { ...old.metadata, d: 1 } }));
    }
    ops.push(env.KV.put(`${R}${slug}:${was}`, cur.value, { metadata: md }));
    const drop = was - c.maxRevisions;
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

const about = (m) => ({ ...(m?.y ? { summary: m.y } : {}), ...(m?.z ? { claude: true } : {}), ...(m?.q ? { added: m.q[0], removed: m.q[1] } : {}) });

export async function history(env, slug) {
  const cur = await env.KV.getWithMetadata(P + slug);
  if (cur.value === null || !alive(cur.metadata)) return null;
  const m = cur.metadata || {};
  const revs = (await listKeys(env, `${R}${slug}:`)).map((k) => ({
    rev: k.metadata?.r ?? Number(k.name.split(':').pop()),
    updated: k.metadata?.u || 0,
    size: k.metadata?.s || 0,
    author: k.metadata?.a || '',
    ...about(k.metadata),
    n: k.metadata?.n, // counted with the empty lines (until 2026-12-23): counted again below, used only if that is too much work
  }));
  revs.push({ rev: m.r || 1, updated: m.u || 0, size: m.s || 0, author: m.a || '', ...about(m), current: true });
  revs.sort((a, b) => b.rev - a.rev);
  // lines added / removed are stored once a revision is final; work them out for the current one (and for old history)
  let budget = 6e6;
  let newer = cur.value;
  for (let i = 0; i + 1 < revs.length && budget > 0; i++) {
    const v = revs[i];
    if (v.added !== undefined || revs[i + 1].rev !== v.rev - 1) { newer = null; continue; }
    const text = newer ?? (await oldText(env, slug, v.rev));
    const older = await oldText(env, slug, v.rev - 1);
    if (text === null || older === null) { newer = older; continue; }
    budget -= text.length + older.length;
    const [a, b] = [older.split('\n'), text.split('\n')];
    [v.added, v.removed] = countDiff(diffList(a, b), a, b);
    newer = older;
  }
  for (const v of revs) {
    if (v.added === undefined && v.n) [v.added, v.removed] = v.n;
    delete v.n;
  }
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
  // as stored (patches stay patches), newest first: they build on newer ones, so only the oldest can be left behind
  const keys = (await listKeys(env, `${R}${slug}:`)).map((k) => ({ rev: Number(k.name.split(':').pop()), name: k.name, meta: k.metadata || {} })).sort((a, b) => b.rev - a.rev);
  const revs = [];
  let room = DUMP_MAX;
  for (const { rev, name, meta } of keys) {
    const content = await env.KV.get(name);
    if ((room -= content.length) < 0) break;
    revs.push({ rev, content, meta });
  }
  return { content: cur.value, meta: cur.metadata || {}, revs };
}

// Write a dumped page into this room (move / copy / migration from KV).
export async function load(env, slug, d, { keepHistory = true } = {}) {
  const now = Date.now();
  const m = { ...d.meta };
  if (!keepHistory) { Object.assign(m, { r: 1, c: now, u: now, w: now, b: 0 }); for (const k of ['k', 'km', 'y', 'z', 'p']) delete m[k]; } // a copy does not share the original's custom link
  if (slug === 'index') Object.assign(m, { v: 'public', x: 0, b: 0 });
  const exp = m.x ? { expiration: Math.floor(m.x / 1000) } : {};
  await env.KV.put(P + slug, d.content, { metadata: m, ...exp });
  if (keepHistory) for (const r of d.revs || []) if (r.content != null) await env.KV.put(`${R}${slug}:${r.rev}`, r.content, { metadata: r.meta });
  return { slug, meta: m };
}
