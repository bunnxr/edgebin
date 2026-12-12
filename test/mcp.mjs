// MCP server checks against the mock runtime:  node test/mcp.mjs
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import worker from '../src/index.js';
import { makeEnv, makeCtx } from './mock-runtime.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const env = makeEnv(join(root, 'public'));
env.TOKEN_CLAUDE = 'claude-token-0123456789';
const BASE = 'https://paste.example.com';
let failed = 0;
const ok = (c, n, x = '') => { if (c) console.log('  ✓ ' + n); else { failed++; console.log('  ✗ ' + n + (x ? '  → ' + x : '')); } };

let id = 0;
async function rpc(method, params, token = env.TOKEN_CLAUDE) {
  const ctx = makeCtx();
  const h = { 'content-type': 'application/json' };
  if (token) h.authorization = 'Bearer ' + token;
  const res = await worker.fetch(new Request(BASE + '/mcp', { method: 'POST', headers: h, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) }), env, ctx);
  await ctx.flush();
  const t = await res.text();
  return { status: res.status, body: t ? JSON.parse(t) : null };
}
const call = async (name, args) => {
  const r = await rpc('tools/call', { name, arguments: args });
  return { text: r.body.result.content[0].text, err: !!r.body.result.isError };
};

console.log('mcp');
let r = await rpc('tools/list', {}, null);
ok(r.status === 401, 'no token -> 401');
r = await rpc('initialize', { protocolVersion: '2025-06-18' });
ok(r.body.result.serverInfo.name === 'edgebin' && r.body.result.instructions.includes('claude'), 'initialize');
r = await rpc('tools/list', {});
ok(r.body.result.tools.length === 8, 'tools/list', JSON.stringify(r.body).slice(0, 200));

let c = await call('write_note', { path: 'buy', content: '# Buy\n\n- [ ] milk\n- [ ] eggs\n\n# Later\n\n- [ ] bike lights\n' });
ok(c.text === 'created buy', 'write_note creates', c.text);
c = await call('write_note', { path: 'buy', content: 'x' });
ok(c.err, 'write_note refuses to overwrite');
c = await call('edit_note', { path: 'buy', op: 'append', markdown: '- [ ] batteries\n- [ ] milk' });
ok(/added 1 line/.test(c.text) && /already there/.test(c.text), 'append skips duplicates', c.text);
c = await call('edit_note', { path: 'buy', op: 'append_to_section', heading: 'Later', markdown: '- [ ] charger' });
ok(!c.err, 'append_to_section', c.text);
c = await call('edit_note', { path: 'buy', op: 'tick', text: 'eggs' });
ok(/ticked "eggs"/.test(c.text), 'tick', c.text);
c = await call('edit_note', { path: 'buy', op: 'remove', text: 'bike' });
ok(/removed/.test(c.text), 'remove', c.text);
c = await call('edit_note', { path: 'buy', op: 'tick', text: 'zzz' });
ok(c.err, 'tick on a missing line is an error');
c = await call('read_note', { path: 'buy' });
ok(c.text.indexOf('batteries') > c.text.indexOf('# Later') && c.text.includes('- [x] eggs') && c.text.includes('charger') && !c.text.includes('bike'), 'page content', c.text);
c = await call('edit_note', { path: 'inbox', op: 'append', markdown: '- [ ] call the bank' });
ok(!c.err, 'append creates a missing page', c.text);
c = await call('search_notes', { query: 'bank' });
ok(c.text.includes('inbox'), 'search finds it', c.text);
c = await call('list_notes', {});
ok(c.text.includes('buy') && c.text.includes('inbox'), 'list_notes', c.text);
c = await call('move_note', { from: 'inbox', to: 'todo' });
ok(!c.err, 'move_note', c.text);
c = await call('delete_note', { path: 'todo' });
ok(c.text === 'deleted todo', 'delete_note', c.text);
await call('write_note', { path: 'links', content: 'see [[Old Name]] and [[old-name|the label]] and [x](/old-name#top) and [[other]]' });
await call('write_note', { path: 'old-name', content: '# hi' });
c = await call('move_note', { from: 'old-name', to: 'new/name' });
ok(/fixed links in 1 other page/.test(c.text), 'rename fixes links elsewhere', c.text);
c = await call('read_note', { path: 'links' });
ok(c.text.includes('[[new/name]]') && c.text.includes('[[new/name|the label]]') && c.text.includes('(/new/name#top)') && c.text.includes('[[other]]'), 'links rewritten, others left alone', c.text);
c = await call('read_note', { path: 'does-not-exist' });
ok(!c.err && /no page named does-not-exist/.test(c.text), 'reading a missing page is not an error', c.text);
c = await call('read_note', { path: '../x' });
ok(c.err, 'bad page name is an error');

console.log(failed ? `\n${failed} FAILED` : '\nall mcp checks passed');
process.exit(failed ? 1 : 0);
