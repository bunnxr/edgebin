// Private pages belong to one user:  node test/private.mjs
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import worker from '../src/index.js';
import { canAccess } from '../src/util.js';
import { makeEnv, makeCtx } from './mock-runtime.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const env = makeEnv(join(root, 'public'));
env.TOKEN_ALICE = 'alice-token-0123456789';
env.TOKEN_BOB = 'bob-token-0123456789';
env.TOKEN_CLAUDE = 'claude-token-0123456789';
const TOK = { root: env.ADMIN_TOKEN, alice: env.TOKEN_ALICE, bob: env.TOKEN_BOB, claude: env.TOKEN_CLAUDE, guest: null };
const BASE = 'https://paste.example.com';
let failed = 0;
const ok = (c, n, x = '') => { if (c) console.log('  ✓ ' + n); else { failed++; console.log('  ✗ ' + n + (x ? '  → ' + x : '')); } };

async function http(who, path, { method = 'GET', body } = {}) {
  const h = { 'user-agent': 'Mozilla/5.0' };
  if (TOK[who]) h.authorization = 'Bearer ' + TOK[who];
  if (body) h['content-type'] = 'application/json';
  const ctx = makeCtx();
  const res = await worker.fetch(new Request(BASE + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined }), env, ctx);
  await ctx.flush();
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, text, json };
}
let id = 0;
async function tool(who, name, args) {
  const h = { 'content-type': 'application/json', authorization: 'Bearer ' + TOK[who] };
  const ctx = makeCtx();
  const res = await worker.fetch(new Request(BASE + '/mcp', { method: 'POST', headers: h, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } }) }), env, ctx);
  await ctx.flush();
  const r = (await res.json()).result;
  return { text: r.content[0].text, err: !!r.isError };
}

console.log('private pages');
ok(canAccess({ v: 'private', a: 'alice' }, 'alice') && !canAccess({ v: 'private', a: 'alice' }, 'bob'), 'old private pages (no owner field) belong to the last author');
ok(canAccess({ v: 'public' }, null) && !canAccess({ v: 'private', o: 'alice' }, null), 'guests only see non-private');

let r = await http('alice', '/api/pages/diary', { method: 'PUT', body: { content: 'secret plan', visibility: 'private' } });
ok(r.status === 200, 'alice creates a private page', r.text);
await http('alice', '/api/pages/shared', { method: 'PUT', body: { content: 'for everyone', visibility: 'common' } });

console.log(' owner');
r = await http('alice', '/api/pages/diary');
ok(r.status === 200 && r.json.content.includes('secret'), 'owner reads it');
r = await http('alice', '/raw/diary');
ok(r.status === 200, 'owner reads raw');
r = await http('alice', '/api/pages');
ok(r.json.pages.some((p) => p.slug === 'diary'), 'owner sees it in the list');
r = await http('alice', '/api/grep?q=secret');
ok(r.json.hits.some((h) => h.slug === 'diary'), 'owner finds it by search');

console.log(' other users');
for (const who of ['bob', 'claude']) {
  r = await http(who, '/api/pages/diary');
  ok(r.status === 404, `${who}: read -> 404`, r.text);
  r = await http(who, '/raw/diary');
  ok(r.status === 404, `${who}: raw -> 404`, String(r.status));
  r = await http(who, '/diary');
  ok(r.status === 404 && !r.text.includes('secret plan'), `${who}: page url -> 404, no content`, String(r.status));
  r = await http(who, '/api/pages');
  ok(!r.json.pages.some((p) => p.slug === 'diary') && r.json.pages.some((p) => p.slug === 'shared'), `${who}: not in list, others are`);
  r = await http(who, '/api/grep?q=secret');
  ok(!r.json.hits.length, `${who}: not in search`, r.text);
  r = await http(who, '/api/history/diary');
  ok(r.status === 404, `${who}: history -> 404`);
  r = await http(who, '/api/pages/diary', { method: 'PUT', body: { content: 'hacked' } });
  ok(r.status === 409, `${who}: cannot overwrite`, String(r.status));
  r = await http(who, '/api/pages/diary', { method: 'DELETE' });
  ok(r.status === 404, `${who}: cannot delete`);
  r = await http(who, '/api/move', { method: 'POST', body: { from: 'diary', to: 'stolen' } });
  ok(r.status === 404, `${who}: cannot move`, r.text);
  r = await http(who, '/api/copy', { method: 'POST', body: { from: 'diary', to: 'stolen2' } });
  ok(r.status === 404, `${who}: cannot copy`);
  r = await http(who, '/api/export');
  ok(!r.json.pages.some((p) => p.slug === 'diary') && !r.text.includes('secret plan'), `${who}: not in export`);
}

console.log(' root (admin, for recovery)');
r = await http('root', '/api/pages/diary');
ok(r.status === 200 && r.json.content.includes('secret'), 'root reads a private page');
r = await http('root', '/api/pages');
ok(r.json.pages.some((p) => p.slug === 'diary'), 'root sees it in the list');
r = await http('root', '/api/grep?q=secret');
ok(r.json.hits.some((h) => h.slug === 'diary'), 'root finds it by search');
r = await http('root', '/api/export');
ok(r.json.pages.some((p) => p.slug === 'diary'), 'root has it in the export');
r = await http('root', '/api/history/diary');
ok(r.status === 200, 'root reads its history');
r = await http('root', '/api/pages/diary', { method: 'PUT', body: { content: 'secret plan (fixed by root)' } });
ok(r.status === 200, 'root can fix it');
r = await http('alice', '/api/pages/diary');
ok(r.status === 200 && r.json.content.includes('fixed by root') && r.json.meta.v === 'private' && r.json.meta.o === 'alice', 'and it stays private, still alice\'s', r.text);
r = await http('bob', '/api/pages/diary');
ok(r.status === 404, 'bob still cannot read it');
ok(canAccess({ v: 'private', o: 'alice' }, 'root', env) && !canAccess({ v: 'private', o: 'alice' }, 'root', {}), 'root is only admin when ADMIN_TOKEN is set');

console.log(' guests');
r = await http('guest', '/api/pages/diary');
ok(r.status === 404, 'guest: api -> 404');
r = await http('guest', '/diary');
ok(r.status === 200 && !r.text.includes('secret plan'), 'guest: login screen, no content');

console.log(' claude (MCP)');
let c = await tool('claude', 'read_note', { path: 'diary' });
ok(!c.text.includes('secret') && /no page named/.test(c.text), 'cannot read', c.text);
c = await tool('claude', 'edit_note', { path: 'diary', op: 'append', markdown: 'x' });
ok(c.err && !c.text.includes('secret'), 'cannot edit', c.text);
c = await tool('claude', 'list_notes', {});
ok(!c.text.includes('diary') && c.text.includes('shared'), 'list hides it, shows others', c.text);
c = await tool('claude', 'search_notes', { query: 'secret' });
ok(!c.text.includes('diary'), 'search hides it', c.text);
c = await tool('claude', 'delete_note', { path: 'diary' });
ok(c.err, 'cannot delete');
c = await tool('claude', 'read_note', { path: 'shared' });
ok(c.text.includes('for everyone'), 'reads non-private pages');
c = await tool('claude', 'write_note', { path: 'bunny/claude-private', content: 'mine', overwrite: false });
await http('claude', '/api/pages/bunny/claude-private', { method: 'PUT', body: { visibility: 'private' } });
r = await http('alice', '/api/pages/bunny/claude-private');
ok(r.status === 404, 'a page claude makes private is hidden from alice too');

console.log(' owner still works after edits');
c = await tool('alice', 'edit_note', { path: 'diary', op: 'append', markdown: '- [ ] more' });
ok(!c.err, 'owner edits through MCP', c.text);
r = await http('alice', '/api/pages/diary', { method: 'PUT', body: { content: 'secret plan v2' } });
r = await http('bob', '/api/pages/diary');
ok(r.status === 404, 'still hidden after the owner edits');

console.log(' leaving private');
r = await http('alice', '/api/pages/diary', { method: 'PUT', body: { visibility: 'unlisted' } }); // the old name still works
ok(r.json.meta.v === 'common', 'old name "unlisted" is accepted and stored as common', r.text);
r = await http('bob', '/api/pages/diary');
ok(r.status === 200, 'visible to others once no longer private', r.text);

console.log(' defaults');
c = await tool('claude', 'write_note', { path: 'bunny/from-claude', content: '# hi' });
c = await tool('claude', 'edit_note', { path: 'bunny/also-from-claude', op: 'append', markdown: '- [ ] x' });
r = await http('alice', '/api/pages/bunny/from-claude');
ok(r.status === 200, 'pages Claude creates with write_note are visible to the user');
r = await http('alice', '/api/pages/bunny/also-from-claude');
ok(r.status === 200, 'pages Claude creates with edit_note are visible to the user', r.text);
r = await http('bob', '/api/pages/fresh', { method: 'PUT', body: { content: 'new page' } });
ok(r.json.meta.v === 'common' && !r.json.meta.o, 'a new page is common (visible to every user) by default', r.text);
r = await http('alice', '/api/pages/fresh');
ok(r.status === 200, 'so other users can open it');
r = await http('bob', '/api/pages/fresh-private', { method: 'PUT', body: { content: 'mine', visibility: 'private' } });
ok(r.json.meta.v === 'private' && r.json.meta.o === 'bob', 'a page made private on purpose is owned by its creator', r.text);
r = await http('alice', '/api/pages/fresh-private');
ok(r.status === 404, 'and hidden from other users');
r = await http('bob', '/api/pages', { method: 'POST', body: { content: 'pasted' } });
r = await http('bob', '/api/pages');
ok(r.json.pages.filter((p) => p.vis === 'common').length >= 2, 'random-name pages default to common too');
r = await http('bob', '/api/pages/fresh', { method: 'PUT', body: { visibility: 'nonsense' } });
ok(r.status === 400 && /public, common or private/.test(r.text), 'bad visibility explains the new names', r.text);

console.log(failed ? `\n${failed} FAILED` : '\nall private-page checks passed');
process.exit(failed ? 1 : 0);
