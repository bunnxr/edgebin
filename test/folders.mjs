// Folders (mkdir / rmdir / folder move) through the API:  node test/folders.mjs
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
async function call(path, { method = 'GET', body, tok = env.TOKEN_ALICE } = {}) {
  const h = { 'user-agent': 'Mozilla/5.0', ...(tok ? { authorization: 'Bearer ' + tok } : {}), ...(body ? { 'content-type': 'application/json' } : {}) };
  const ctx = makeCtx();
  const res = await worker.fetch(new Request(BASE + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined }), env, ctx);
  await ctx.flush();
  return { status: res.status, json: await res.json().catch(() => null) };
}
const mk = (path, tok) => call('/api/folders', { method: 'POST', body: { path }, tok });

console.log('folders');
let r = await call('/api/folders');
ok(r.status === 200 && r.json.folders.length === 0, 'no folders at first');
r = await mk('notes/work/2026');
ok(r.status === 201 && r.json.made.join() === 'notes,notes/work,notes/work/2026', 'mkdir makes every folder on the way', JSON.stringify(r.json));
r = await mk('notes/work');
ok(r.status === 200 && r.json.made.length === 0, 'making one that is there is fine and changes nothing');
r = await call('/api/folders');
ok(r.json.folders.join() === 'notes,notes/work,notes/work/2026', 'they are listed');
r = await call('/api/folders', { tok: null });
ok(r.status === 200 && r.json.folders.length === 0, 'guests see no empty folders');
r = await mk('x', null);
ok(r.status === 401, 'guests cannot make folders');
r = await mk('Bad Name!');
ok(r.status === 400, 'a bad name is refused');
r = await mk('api/stuff');
ok(r.status === 400, 'a reserved name is refused');
r = await mk('../up');
ok(r.status === 400, 'no ".." in names');

await call('/api/pages/todo', { method: 'PUT', body: { content: '- [ ] x', visibility: 'common' } });
r = await mk('todo');
ok(r.status === 409 && /is a page/.test(r.json.error), 'a folder cannot take the name of a page');
await call('/api/pages/notes/hello', { method: 'PUT', body: { content: 'hi', visibility: 'private' } });
r = await call('/api/folders?path=notes', { method: 'DELETE' });
ok(r.status === 409 && /not empty/.test(r.json.error), 'rmdir refuses a folder with something inside');
r = await call('/api/folders?path=notes/work', { method: 'DELETE' });
ok(r.status === 409, 'also when it only holds another folder');
r = await call('/api/folders?path=notes/work/2026', { method: 'DELETE' });
ok(r.status === 200 && r.json.removed === 'notes/work/2026', 'an empty folder goes');
r = await call('/api/folders?path=notes/work', { method: 'DELETE' });
ok(r.status === 200, 'then its parent, now empty');
// a private page by someone else still makes the folder "not empty"
r = await call('/api/pages/notes/secret', { method: 'PUT', body: { content: 's', visibility: 'private' }, tok: env.ADMIN_TOKEN });
r = await call('/api/folders?path=notes', { method: 'DELETE' });
ok(r.status === 409, 'a folder holding only other people\'s private pages is not empty');

// moving
await mk('a/b');
await mk('a/c');
r = await call('/api/folders/move', { method: 'POST', body: { from: 'a', to: 'z/a2' } });
ok(r.status === 200 && r.json.moved === 3, 'a folder and its made subfolders move together', JSON.stringify(r.json));
r = await call('/api/folders');
ok(r.json.folders.includes('z/a2/b') && r.json.folders.includes('z/a2/c') && !r.json.folders.includes('a/b'), 'under the new name');
r = await call('/api/folders/move', { method: 'POST', body: { from: 'z', to: 'z/in' } });
ok(r.status === 400, 'a folder cannot move into itself');
r = await call('/api/folders/move', { method: 'POST', body: { from: 'z', to: 'y' }, tok: null });
ok(r.status === 401, 'guests cannot move folders');

if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log('all folder checks passed');
