// Images leave R2 when no note uses them any more:  node test/images.mjs
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import worker from '../src/index.js';
import { makeEnv, makeCtx } from './mock-runtime.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const env = makeEnv(join(root, 'public'), { IMAGE_GRACE_MS: '0' }); // no waiting in the test
env.TOKEN_ALICE = 'alice-token-0123456789';
const BASE = 'https://paste.example.com';
let failed = 0;
const ok = (c, n, x = '') => { if (c) console.log('  ✓ ' + n); else { failed++; console.log('  ✗ ' + n + (x ? '  → ' + x : '')); } };

async function call(path, { method = 'GET', body, raw } = {}) {
  const h = { 'user-agent': 'Mozilla/5.0', authorization: 'Bearer ' + env.TOKEN_ALICE };
  if (body) h['content-type'] = 'application/json';
  const ctx = makeCtx();
  const res = await worker.fetch(new Request(BASE + path, { method, headers: h, body: raw || (body ? JSON.stringify(body) : undefined) }), env, ctx);
  await ctx.flush();
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text };
}
// a tiny valid PNG, different bytes each time so every upload is its own file
const png = (n) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, n, n, n, n, 1, 2, 3, 4]);
async function upload(n) { const r = await call('/api/upload?name=shot' + n + '.png', { method: 'POST', raw: png(n) }); return { file: r.json.path.slice(3), md: r.json.markdown }; }
const inR2 = (f) => env.BUCKET.m.has('img/' + f);
const sweep = async () => { const dir = env.DIR.objs.get('directory'); await dir.alarm(); };
const put = (slug, content) => call('/api/pages/' + slug, { method: 'PUT', body: { content, visibility: 'common' } });

console.log('images');
const a = await upload(1), b = await upload(2), c = await upload(3), d = await upload(4);
ok(inR2(a.file) && inR2(b.file), 'uploads land in R2');

// 1. removing an image from a note
await put('shots', `# Shots\n\n${a.md}\n\n${b.md}\n`);
await put('shots', `# Shots\n\n${b.md}\n`); // a removed
await sweep();
ok(!inR2(a.file), 'an image removed from a note is deleted from R2');
ok(inR2(b.file), 'an image still in the note stays');

// 2. deleting the note
await call('/api/pages/shots', { method: 'DELETE' });
await sweep();
ok(!inR2(b.file), 'images in a deleted note are deleted from R2');

// 3. an image two notes use stays until both let go
await put('one', `${c.md}`);
await put('two', `${c.md}`);
await call('/api/pages/one', { method: 'DELETE' });
await sweep();
ok(inR2(c.file), 'an image another note still uses is kept');
await call('/api/pages/two', { method: 'DELETE' });
await sweep();
ok(!inR2(c.file), '...and goes once the last note lets go');

// 4. put back before the cleanup runs (undo): it stays
const slow = makeEnv(join(root, 'public'), { IMAGE_GRACE_MS: '600000' });
slow.TOKEN_ALICE = env.TOKEN_ALICE;
const callSlow = async (path, opts = {}) => {
  const h = { 'user-agent': 'Mozilla/5.0', authorization: 'Bearer ' + slow.TOKEN_ALICE };
  if (opts.body) h['content-type'] = 'application/json';
  const ctx = makeCtx();
  const res = await worker.fetch(new Request(BASE + path, { method: opts.method || 'GET', headers: h, body: opts.raw || (opts.body ? JSON.stringify(opts.body) : undefined) }), slow, ctx);
  await ctx.flush();
  return { json: await res.json().catch(() => null) };
};
const up = await callSlow('/api/upload?name=u.png', { method: 'POST', raw: png(9) });
const f = up.json.path.slice(3);
await callSlow('/api/pages/undo', { method: 'PUT', body: { content: up.json.markdown } });
await callSlow('/api/pages/undo', { method: 'PUT', body: { content: 'gone' } });
const pending = [...slow.DIR.objs.get('directory').ctx.storage.m.keys()].filter((k) => k.startsWith('g:'));
ok(pending.length === 1 && slow.BUCKET.m.has('img/' + f), 'not deleted at once: it waits out the grace period', pending.join());
await callSlow('/api/pages/undo', { method: 'PUT', body: { content: up.json.markdown } }); // undo
slow.DIR.objs.get('directory').ctx.storage.m.set('g:' + f, 0); // pretend the wait is over
await slow.DIR.objs.get('directory').alarm();
ok(slow.BUCKET.m.has('img/' + f), 'an image put back during the wait is kept');

// 5. renaming a note keeps its images
await put('before', `${d.md}`);
await call('/api/move', { method: 'POST', body: { from: 'before', to: 'after' } });
await sweep();
ok(inR2(d.file), 'moving a note keeps its images');

// 5b. removed through the live-save path (what typing in the editor and Claude's edit_note use)
const e = await upload(5);
await put('live', `# Pics\n\n${e.md}\n`);
{
  const ctx = makeCtx();
  const res = await worker.fetch(new Request(BASE + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + env.TOKEN_ALICE }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'edit_note', arguments: { path: 'live', op: 'replace_section', heading: 'Pics', markdown: 'no pictures now' } } }) }), env, ctx);
  await ctx.flush(); await res.text();
}
await sweep();
ok(!inR2(e.file), 'an image removed by a live save is deleted from R2');

// 6. prune: images nobody ever used (older than an hour)
const orphan = await upload(7);
env.BUCKET.m.get('img/' + orphan.file).uploaded = new Date(Date.now() - 2 * 3600_000);
const fresh = await upload(8); // just uploaded: not touched
let r = await call('/api/images/prune?dry=1', { method: 'POST' });
ok(r.json.images.some((i) => i.file === orphan.file) && !r.json.images.some((i) => i.file === fresh.file) && !r.json.images.some((i) => i.file === d.file), 'prune lists unused images, not new or used ones', r.text);
ok(inR2(orphan.file), 'a dry run deletes nothing');
r = await call('/api/images/prune', { method: 'POST' });
ok(!inR2(orphan.file) && inR2(fresh.file) && inR2(d.file), 'prune deletes the unused one only');

console.log(failed ? `\n${failed} FAILED` : '\nall image checks passed');
process.exit(failed ? 1 : 0);
