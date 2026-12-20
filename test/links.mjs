// Custom links for pages (bunnxr.com/xyz) through the shortener Worker, with a stand-in shortener:  node test/links.mjs
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import worker from '../src/index.js';
import { makeEnv, makeCtx } from './mock-runtime.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const env = makeEnv(join(root, 'public'));
env.TOKEN_ALICE = 'alice-token-0123456789';
const BASE = 'https://paste.example.com';
let failed = 0;
const ok = (c, n, x = '') => { if (c) console.log('  ✓ ' + n); else { failed++; console.log('  ✗ ' + n + (x ? '  → ' + x : '')); } };

// A stand-in for the shortener Worker: the same /_api/add, /_api/edit and /_api/delete rules, kept in a Map.
const store = new Map();
const SLUG = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const seen = [];
const fakeShortener = {
  async fetch(req) {
    const u = new URL(req.url);
    seen.push(u.hostname);
    const j = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
    if (u.pathname === '/_api/add' && req.method === 'POST') {
      const b = await req.json();
      if (!SLUG.test(b.slug)) return j({ error: 'Back-half: letters, numbers, - and _ only' }, 400);
      if (store.has(b.slug)) return j({ error: 'That back-half is already taken' }, 409);
      store.set(b.slug, { target: b.target, title: b.title });
      return j({ ok: true });
    }
    if (u.pathname === '/_api/edit' && req.method === 'POST') {
      const b = await req.json();
      const cur = store.get(b.slug);
      if (!cur) return j({ error: 'This link no longer exists' }, 404);
      const to = b.newSlug ?? b.slug;
      if (to !== b.slug && store.has(to)) return j({ error: 'That back-half is already taken' }, 409);
      store.delete(b.slug);
      store.set(to, { target: b.target ?? cur.target, title: b.title ?? cur.title });
      return j({ ok: true });
    }
    if (u.pathname === '/_api/delete' && req.method === 'DELETE') { store.delete(u.searchParams.get('slug')); return j({ ok: true }); }
    return j({ error: 'Not found' }, 404);
  },
};

async function call(path, { method = 'GET', body } = {}) {
  const h = { 'user-agent': 'Mozilla/5.0', authorization: 'Bearer ' + env.TOKEN_ALICE };
  if (body) h['content-type'] = 'application/json';
  const ctx = makeCtx();
  const res = await worker.fetch(new Request(BASE + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined }), env, ctx);
  await ctx.flush();
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text };
}
const meta = async (slug) => (await call('/api/pages/' + slug)).json?.meta;
const put = (slug, body) => call('/api/pages/' + slug, { method: 'PUT', body });

console.log('custom links');
let r = await call('/api/links');
ok(r.status === 200 && r.json.providers.length === 0, 'with no shortener connected, no link service is offered');
await put('mypage', { content: '# hello', visibility: 'common' });
r = await put('mypage', { link: 'xyz' });
ok(r.status === 400 && /no link service/.test(r.json.error), 'and asking for a link says so', JSON.stringify(r.json));

env.SHORTENER = fakeShortener;
r = await call('/api/links');
ok(r.json.providers[0]?.id === 'shortener' && r.json.providers[0].host === 'bunnxr.com', 'with the shortener connected it is offered, with its host');

r = await put('mypage', { link: 'xyz' });
ok(r.status === 200 && r.json.meta.k === 'shortener:xyz', 'a page gets a custom link', JSON.stringify(r.json));
ok(store.get('xyz')?.target === BASE + '/mypage', 'the shortener now sends bunnxr.com/xyz to the page', JSON.stringify([...store]));
ok(seen.every((h) => h === 'links.bunnxr.com'), 'edgebin talks to the shortener on its admin host');
ok((await meta('mypage')).k === 'shortener:xyz', 'and the page remembers it');

await put('other', { content: 'x', visibility: 'common' });
r = await put('other', { link: 'xyz' });
ok(r.status === 409 && !(await meta('other')).k, 'a name another link already uses is refused, and the page is left alone', JSON.stringify(r.json));
r = await put('other', { link: 'Bad Name!' });
ok(r.status === 400, 'a name with spaces or symbols is refused');
r = await put('other', { link: 'index' });
ok(r.status === 400, 'a reserved name is refused');

r = await put('mypage', { link: 'abc' });
ok(r.status === 200 && r.json.meta.k === 'shortener:abc' && store.has('abc') && !store.has('xyz'), 'changing the name moves the link (the old one stops)', JSON.stringify([...store.keys()]));
r = await put('mypage', { title: 'My page' });
ok((await meta('mypage')).k === 'shortener:abc', 'saving other settings keeps the link');
r = await put('mypage', { content: '# edited', link: 'abc' });
ok(r.status === 200 && store.get('abc').title.includes('My page'), 'saving the same name again just refreshes the link', JSON.stringify([...store]));

// forging the link from the request does nothing
r = await put('other', { k: 'shortener:abc', linkKey: 'shortener:abc', title: 'x' });
ok(!(await meta('other')).k, 'the link cannot be set by sending it as page data');
r = await call('/other', { method: 'PUT', body: { content: 'y', k: 'shortener:abc', link: 'abc' } });
ok(!(await meta('other')).k, 'nor through the plain PUT route');

// moving and copying
r = await call('/api/move', { method: 'POST', body: { from: 'mypage', to: 'renamed' } });
ok(r.status === 200 && store.get('abc').target === BASE + '/renamed', 'moving a page points its link at the new address', JSON.stringify([...store]));
ok((await meta('renamed')).k === 'shortener:abc', 'and the moved page keeps it');
r = await call('/api/copy', { method: 'POST', body: { from: 'renamed', to: 'dup' } });
ok(r.status === 200 && !(await meta('dup')).k && (await meta('renamed')).k === 'shortener:abc', 'a copy does not share the link');

// removing it, and deleting the page
r = await put('renamed', { link: '' });
ok(r.status === 200 && !r.json.meta.k && !store.has('abc'), 'an empty name removes the link');
await put('renamed', { link: 'gone' });
ok(store.has('gone'), 'a link made again');
r = await call('/api/pages/renamed', { method: 'DELETE' });
ok(r.status === 200 && !store.has('gone'), 'deleting the page removes its link');
r = await put('neverwritten', { link: 'zzz' });
ok(r.status === 400, 'a page that is not saved yet cannot have a link');

// a link deleted behind our back is made again on the next save
await put('p3', { content: 'x', visibility: 'common' });
await put('p3', { link: 'p3link' });
store.delete('p3link');
r = await put('p3', { link: 'p3link' });
ok(r.status === 200 && store.has('p3link'), 'if the shortener lost the record, saving makes it again');
if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log('all link checks passed');
