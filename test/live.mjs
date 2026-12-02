// Live-editing test against a running `wrangler dev` (real Durable Objects + WebSockets):
//   npx wrangler dev        (in another terminal; tokens come from .dev.vars)
//   node test/live.mjs [http://127.0.0.1:8787]
import { readFileSync } from 'node:fs';
import { applyOp, xform, diffOps, newId } from '../public/assets/doc.js';

const BASE = process.argv[2] || 'http://127.0.0.1:8787';
const vars = Object.fromEntries(readFileSync(new URL('../.dev.vars', import.meta.url), 'utf8').split('\n').filter((l) => /^\w+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]));
const TB = vars.TOKEN_BUNNXR;
const TS = vars.TOKEN_SANJI;
let failed = 0;
let passed = 0;
const ok = (c, name, extra = '') => { if (c) { passed++; console.log('  ✓ ' + name); } else { failed++; console.log('  ✗ ' + name + (extra ? '  → ' + extra : '')); } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// a tiny client mirroring app.js's LIVE logic
function client(slug, token, gid = 'test') {
  const c = { msgs: [], doc: null, peers: [], v: 0, pending: [], inflight: false, closed: null };
  const ws = new WebSocket(BASE.replace(/^http/, 'ws') + '/api/live/' + slug);
  c.ws = ws;
  c.ready = new Promise((res, rej) => {
    ws.onopen = () => ws.send(JSON.stringify({ t: 'hello', token, gid }));
    ws.onclose = (e) => { c.closed = e.code; res(null); };
    ws.onerror = rej;
    ws.onmessage = (e) => {
      if (e.data === 'pong') return;
      const m = JSON.parse(e.data);
      c.msgs.push(m);
      if (m.t === 'welcome') { c.you = m.you; c.doc = m.doc; c.v = m.doc.v; c.peers = m.peers; c.meta = m.meta; res(c); }
      else if (m.t === 'snap' || m.t === 'resync') { c.doc = m.doc; c.v = m.doc.v; }
      else if (m.t === 'peers') c.peers = m.peers;
      else if (m.t === 'ack') { c.pending.shift(); c.inflight = false; c.v = m.v; pump(); }
      else if (m.t === 'op') {
        let r = m.o;
        for (let k = 0; k < c.pending.length; k++) { const r0 = r; r = xform(r0, c.pending[k], true); c.pending[k] = xform(c.pending[k], r0, false); }
        c.doc.text = applyOp(c.doc.text, r);
        c.v = m.v;
      } else if (m.t === 'bset') {
        const i = c.doc.blocks.findIndex((b) => b.id === m.b.id);
        if (i >= 0) c.doc.blocks[i] = m.b;
        else { const a = m.after ? c.doc.blocks.findIndex((b) => b.id === m.after) : -1; c.doc.blocks.splice(a + 1, 0, m.b); }
      } else if (m.t === 'bdel') c.doc.blocks = c.doc.blocks.filter((b) => b.id !== m.id);
    };
  });
  const pump = () => { if (c.inflight || !c.pending.length) return; c.inflight = true; ws.send(JSON.stringify({ t: 'op', v: c.v, o: c.pending[0] })); };
  c.type = (newText) => { const ops = diffOps(c.doc.text, newText); c.doc.text = newText; c.pending.push(...ops); pump(); };
  c.send = (m) => ws.send(JSON.stringify(m));
  c.close = () => ws.close(1000);
  return c;
}
const api = async (path, { method = 'GET', token, json } = {}) => {
  const h = { 'user-agent': 'Mozilla/5.0 test' };
  if (token) h.authorization = 'Bearer ' + token;
  if (json) h['content-type'] = 'application/json';
  const r = await fetch(BASE + '/api/' + path, { method, headers: h, body: json ? JSON.stringify(json) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};

const slug = 'livetest-' + newId(5);
console.log('presence + auth on ~/' + slug);
let r = await api('whoami', { token: TB });
ok(r.json.user === 'bunnxr', 'bunnxr token -> bunnxr', JSON.stringify(r.json));
const a = await client(slug, TB).ready;
const b = await client(slug, TS).ready;
ok(a.you.name === 'bunnxr' && a.you.edit && b.you.name === 'sanji', 'both users join with their own names');
await wait(150);
ok(a.peers.map((p) => p.name).sort().join() === 'bunnxr,sanji', 'presence: bunnxr sees sanji', JSON.stringify(a.peers));
const g = await client(slug, '', 'zz9').ready;
ok(g.you.name === 'guest-zz9' && !g.you.edit, 'guest on a normal page is read-only');
g.send({ t: 'bset', b: { id: 'evil', t: 'p', x: 'hi' }, after: null });
await wait(150);
ok(g.msgs.some((m) => m.t === 'err') && !a.doc.blocks.some((x) => x.id === 'evil'), 'guest edits are refused');
a.send({ t: 'cur', cur: { b: 'xyz' } });
await wait(150);
ok(b.peers.find((p) => p.name === 'bunnxr')?.cur?.b === 'xyz' || b.msgs.some((m) => m.t === 'cur' && m.cur?.b === 'xyz'), 'cursor position is shared');

console.log('note blocks (checklist)');
const t1 = { id: 'todo1', t: 'todo', x: 'buy milk', c: false, n: 0 };
const t2 = { id: 'todo2', t: 'todo', x: 'call sanji', c: false, n: 0 };
a.send({ t: 'bset', b: t1, after: null });
a.send({ t: 'bset', b: t2, after: 'todo1' });
await wait(200);
ok(b.doc.blocks.map((x) => x.id).join() === 'todo1,todo2', 'sanji sees bunnxr\'s checklist live', JSON.stringify(b.doc.blocks));
b.send({ t: 'bset', b: { ...t1, c: true }, after: null });
await wait(200);
ok(a.doc.blocks[0].c === true, 'sanji checks an item, bunnxr sees it checked');
a.send({ t: 'save' });
await wait(500);
r = await fetch(BASE + '/raw/' + slug, { headers: { authorization: 'Bearer ' + TB } }).then((x) => x.text());
ok(r === '- [x] buy milk\n- [ ] call sanji\n', 'ctrl+s writes the note to KV as markdown', JSON.stringify(r));
r = await api('pages/' + slug, { token: TB });
ok(r.json.meta.a === 'bunnxr' || r.json.meta.a === 'sanji', 'page records who edited', JSON.stringify(r.json.meta));

console.log('switch to code + concurrent typing (OT)');
a.send({ t: 'lang', lang: 'py' });
await wait(300);
ok(a.doc.kind === 'code' && b.doc.kind === 'code', 'language switch converts note -> code for everyone', JSON.stringify(b.doc));
const base = 'def f():\n    return 1\n';
a.type(base);
await wait(300);
ok(b.doc.text === base, 'sanji sees typed code', JSON.stringify(b.doc.text));
// concurrent edits at different and same places
for (let i = 0; i < 30; i++) {
  a.type(a.doc.text.slice(0, 3) + 'A' + a.doc.text.slice(3));
  b.type(b.doc.text + 'b');
  if (i % 5 === 0) b.type(b.doc.text.slice(0, 4) + 'S' + b.doc.text.slice(4));
}
await wait(1200);
ok(a.doc.text === b.doc.text && a.pending.length === 0 && b.pending.length === 0, 'both converge after 70 concurrent edits', JSON.stringify([a.doc.text, b.doc.text]));
ok((a.doc.text.match(/A/g) || []).length === 30 && (a.doc.text.match(/b/g) || []).length >= 30, 'no keystrokes lost');

console.log('API writes reach live editors');
r = await api('pages/' + slug, { method: 'PUT', token: TS, json: { content: 'print("from curl")\n' } });
await wait(300);
ok(r.status === 200 && a.doc.text === 'print("from curl")\n', 'a curl/API write shows up in the open editor', JSON.stringify([r.status, a.doc.text]));

console.log('main page is open to everyone');
const gi = await client('index', '', 'gg1').ready;
ok(gi.you.edit === true, 'guests can edit the main page');
const gid = 'g-' + newId(4);
gi.send({ t: 'bset', b: { id: gid, t: 'p', x: 'hello from a guest' }, after: null });
await wait(200);
gi.send({ t: 'save' });
await wait(500);
r = await fetch(BASE + '/raw/index').then((x) => x.text());
ok(r.includes('hello from a guest'), 'guest paste on the main page is saved', JSON.stringify(r.slice(0, 200)));
gi.send({ t: 'bdel', id: gid });
await wait(100);
gi.send({ t: 'save' });
await wait(300);
r = await fetch(BASE + '/', { headers: { 'user-agent': 'Mozilla/5.0' } }).then((x) => x.text());
ok(/<title>bunnxr<\/title>/.test(r), 'main page title is bunnxr');

console.log('private pages');
await api('pages/' + slug, { method: 'PUT', token: TB, json: { visibility: 'private' } });
const gp = await client(slug, '', 'pp').ready;
ok(gp === null || gp.closed === 4003, 'guest is refused on a private page');

console.log('cleanup');
r = await api('pages/' + slug, { method: 'DELETE', token: TB });
await wait(200);
ok(r.status === 200 && a.msgs.some((m) => m.t === 'gone'), 'deleting tells live editors the page is gone');
for (const c of [a, b, g, gi]) c.close();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
