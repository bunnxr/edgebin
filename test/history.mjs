// Version history: the line diff, patches in storage, summaries, moving:  node test/history.mjs
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import worker from '../src/index.js';
import { makeEnv, makeCtx } from './mock-runtime.mjs';
import { applyPatch, countDiff, diffList, makePatch } from '../public/assets/diff.js';

let failed = 0;
const ok = (c, n, x = '') => { if (c) console.log('  ✓ ' + n); else { failed++; console.log('  ✗ ' + n + (x ? '  → ' + x : '')); } };
let seed = 7;
const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };

console.log('diff');
const replay = (a, b, steps) => {
  const out = [];
  let i = 0;
  let j = 0;
  for (const [t, n] of steps) {
    if (t === ' ') { for (let k = 0; k < n; k++) { if (a[i] !== b[j]) return null; out.push(a[i++]); j++; } }
    else if (t === '-') i += n;
    else for (let k = 0; k < n; k++) out.push(b[j++]);
  }
  return i === a.length && j === b.length ? out : null;
};
{
  let bad = 0;
  for (let t = 0; t < 3000; t++) {
    const abc = 2 + rnd(12);
    const a = Array.from({ length: rnd(40) }, () => 'l' + rnd(abc));
    const b = t % 3 ? a.flatMap((l) => (rnd(6) ? [l] : rnd(2) ? [] : [l, 'n' + rnd(abc)])) : Array.from({ length: rnd(40) }, () => 'l' + rnd(abc));
    const got = replay(a, b, diffList(a, b, t % 5 ? 1500 : 4)); // a tiny limit forces the fallback
    if (!got || got.join('\n') !== b.join('\n')) bad++;
    const A = a.join('\n');
    const B = b.join(rnd(4) ? '\n' : '\r\n');
    if (applyPatch(A, makePatch(A, B).patch) !== B) bad++;
  }
  ok(!bad, '3000 random pairs replay exactly', bad + ' wrong');
}
ok(JSON.stringify(diffList(['a', 'b', 'c'], ['a', 'x', 'c'])) === '[[" ",1],["-",1],["+",1],[" ",1]]', 'a changed line is one removed, one added');
{
  const a = ['f() {', '  1', '}', '', 'end'];
  const b = ['f() {', '  1', '}', '', 'g() {', '  2', '}', '', 'end'];
  const s = diffList(a, b);
  ok(s[0][1] === 4 && s[1][0] === '+' && s[1][1] === 4, 'an added function is shown from its own first line', JSON.stringify(s));
  const big = Array.from({ length: 6000 }, (_, i) => 'line ' + i);
  const t0 = performance.now();
  const big2 = big.map((l, i) => (i % 2 ? l : l + '!'));
  const c = countDiff(diffList(big, big2), big, big2);
  ok(c[0] === 3000 && c[1] === 3000 && performance.now() - t0 < 3000, '6000 lines with 3000 changed: right and quick', JSON.stringify(c) + ' ' + Math.round(performance.now() - t0) + ' ms');
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const env = makeEnv(join(root, 'public'), { TOKEN_BUNNXR: 'bunnxr-token-0123456789', TOKEN_CLAUDE: 'claude-token-0123456789' });
const http = async (path, method = 'GET', body, tok = env.TOKEN_BUNNXR) => {
  const ctx = makeCtx();
  const res = await worker.fetch(new Request('https://x.example.com' + path, { method, headers: { authorization: 'Bearer ' + tok, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }), env, ctx);
  await ctx.flush();
  const text = await res.text();
  try { return JSON.parse(text); } catch { return text; }
};
const put = (slug, body) => http('/api/pages/' + slug, 'PUT', body);
const tool = async (name, args) => (await http('/mcp', 'POST', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, env.TOKEN_CLAUDE)).result.content[0].text;
const store = (slug) => env.ROOMS.objs.get(slug).ctx.storage.m;
const wrong = async (slug, texts, from = 1) => { let n = 0; for (let r = from; r <= texts.length; r++) if ((await http(`/api/pages/${slug}@${r}`)).content !== texts[r - 1]) n++; return n; };

console.log('versions stored as changes');
const texts = [];
{
  let L = Array.from({ length: 400 }, (_, i) => `echo "step ${i}" # ${'x'.repeat(rnd(60))}`);
  for (let v = 1; v <= 260; v++) {
    if (v > 1) { const at = rnd(L.length); L = [...L.slice(0, at), `new ${v}`, ...L.slice(at + rnd(3))]; }
    texts.push(L.join('\n') + (v % 2 ? '\n' : ''));
    await put('s', { content: texts[v - 1], lang: 'sh' });
  }
  ok(!(await wrong('s', texts)), 'all 260 versions read back exactly');
  const kept = [...store('s')].filter(([k]) => k.startsWith('r:'));
  const chars = kept.reduce((n, [, e]) => n + e.v.length, 0);
  const full = texts.reduce((n, t) => n + t.length, 0);
  ok(kept.length === 259 && kept.filter(([, e]) => !e.md.d).length === 6 && chars < full / 25, 'only every 50th and the newest are whole', `${chars} of ${full}`);
  const h = await http('/api/history/s');
  ok(h.revisions.length === 260 && h.revisions.slice(0, -1).every((v) => v.added >= 1) && h.revisions[0].current, 'each lists its added and removed lines', JSON.stringify(h.revisions.slice(0, 2)));
}
await http('/api/move', 'POST', { from: 's', to: 'moved' });
ok(!(await wrong('moved', texts)), 'moving a page keeps every version');
texts.push(texts.at(-1) + 'more\n');
await put('moved', { content: texts.at(-1) });
ok(!(await wrong('moved', texts)), 'and it goes on from there');

console.log('the limit, old full copies, expiry');
env.MAX_REVISIONS = '60';
{
  const t = [];
  for (let v = 1; v <= 130; v++) { t.push('a\nb\nc\nd\ne\nf\n'.repeat(9) + v); await put('lim', { content: t[v - 1] }); }
  const h = await http('/api/history/lim');
  ok(h.revisions.length === 61 && h.revisions.at(-1).rev === 70 && !(await wrong('lim', t, 70)), 'the oldest go first, the rest still read', `${h.revisions.length} from ${h.revisions.at(-1).rev}`);
}
delete env.MAX_REVISIONS;
{
  const t = ['one\nsame\nsame\nsame', 'two\nsame\nsame\nsame', 'three\nsame\nsame\nsame'];
  for (const x of t) await put('old', { content: x });
  const m = store('old'); // as an earlier edgebin left it: whole copies without counts
  m.set('r:old:1', { v: t[0], md: { r: 1, u: 1, s: 5, l: 'md', a: 'bunnxr' }, exp: 0 });
  m.set('r:old:2', { v: t[1], md: { r: 2, u: 2, s: 5, l: 'md', a: 'claude' }, exp: 0 });
  const h = await http('/api/history/old');
  ok(h.revisions[1].added === 1 && h.revisions[1].removed === 1 && h.revisions[1].author === 'claude', 'old versions get their counts too', JSON.stringify(h.revisions[1]));
  t.push('four\nsame\nsame\nsame');
  await put('old', { content: t[3] });
  ok(!(await wrong('old', t)), 'old and new storage mix');
}
{
  await put('tmp', { content: 'a\nb\nc\nd\ne\nf 1', expires: '1h' });
  await put('tmp', { content: 'a\nb\nc\nd\ne\nf 2' });
  await put('tmp', { content: 'a\nb\nc\nd\ne\nf 3' });
  ok([...store('tmp')].filter(([k]) => k.startsWith('r:')).every(([, e]) => !e.exp), 'versions never expire on their own');
  store('tmp').get('p:tmp').md.x = 1000;
  store('tmp').delete('doc');
  env.ROOMS.objs.get('tmp').doc = null;
  await put('tmp', { content: 'fresh' });
  ok((await http('/api/history/tmp')).revisions.length === 1, 'a new page under an expired name starts clean');
}

{
  await put('gaps', { content: 'one\n\ntwo\n' });
  await put('gaps', { content: 'one\n\ntwo\n\n\n\nthree\n\n  \nfour\n' });
  await put('gaps', { content: 'one\n\nfour\n' });
  await put('gaps', { content: 'one\n\n\n\nfour\n' });
  const n = async () => (await http('/api/history/gaps')).revisions.map((v) => `+${v.added} -${v.removed}`).join(', ');
  ok((await n()).startsWith('+0 -0, +0 -2, +2 -0, '), 'empty lines are not counted', await n());
  const md = store('gaps').get('r:gaps:2').md; // counted by an earlier edgebin, empty lines included
  md.n = [7, 0];
  delete md.q;
  ok((await n()).startsWith('+0 -0, +0 -2, +2 -0, '), 'older versions are counted again without them', await n());
}

console.log('typing');
{
  const start = 'line\n'.repeat(30);
  await put('ty', { content: start + 'zero', lang: 'sh' });
  await put('ty', { content: start + 'one', lang: 'sh' });
  const room = env.ROOMS.objs.get('ty');
  const md = () => store('ty').get('p:ty').md;
  const type = async (x, o) => { (await room.load('ty')).text = start + x; room.touch('sanji'); await room.flush(o); };
  const age = (min, whole = min) => { md().u = Date.now() - min * 60_000; md().w = Math.min(md().w, Date.now() - whole * 60_000); };
  const revs = async () => (await http('/api/history/ty')).revisions;
  age(30);
  const was = { ...md() };
  await type('one draft');
  ok(md().r === 3, 'typing after a break starts a version');
  await type('one');
  let h = await revs();
  ok(md().r === 2 && h.length === 2 && md().a === 'bunnxr' && Math.abs(md().u - was.u) < 5, 'typed and erased again: no version, the page is as it was', JSON.stringify(h));
  ok(!(await wrong('ty', [start + 'zero', start + 'one'])), 'older versions still read after that');
  await type('two');
  ok(md().r === 3 && !(await wrong('ty', [start + 'zero', start + 'one', start + 'two'])), 'the next typing makes version 3, older ones still read');
  h = await revs();
  ok(h.every((v, i) => i === 2 || (v.added === 1 && v.removed === 1)), 'and the counts survive', JSON.stringify(h));
  age(9, 40);
  await type('two b');
  ok(md().r === 3, '40 minutes of typing without a 10 minute break is one version');
  age(1, 61);
  await type('two c');
  ok(md().r === 4, 'after an hour a new one starts');
  age(11);
  await type('two d');
  ok(md().r === 5, 'so does a 10 minute break');
  await room.flush({ checkpoint: true });
  await type('two e');
  ok(md().r === 6 && (await http('/api/pages/ty@5')).content === start + 'two d', 'ctrl+s keeps what was already saved by itself as a version');
  await type('two f', { checkpoint: true });
  const same = await room.flush({ checkpoint: true });
  ok(md().r === 6 && same.unchanged, 'ctrl+s twice makes nothing extra');
  await type('two d');
  ok(md().r === 7, 'a version saved with ctrl+s is never dropped');
  await type('two f');
  ok(md().r === 6 && !(await wrong('ty', [start + 'zero', start + 'one', start + 'two b', start + 'two c', start + 'two d', start + 'two f'])), 'every version reads right at the end');
  clearTimeout(room.saveT);
}

console.log('summaries');
await tool('write_note', { path: 'bunny/scripts/x', content: 'echo 1\n', language: 'sh', summary: '  First\n version ' });
await tool('write_note', { path: 'bunny/scripts/x', content: 'echo 1\necho 2\n', overwrite: true, summary: 'y'.repeat(400) });
let v = (await http('/api/history/bunny/scripts/x')).revisions;
ok(v[1].summary === 'First version' && v[1].claude && v[0].summary.length === 160 && v[0].added === 1 && v[0].removed === 0, 'write_note keeps a short one-line summary', JSON.stringify(v));
let p = await http('/api/pages/bunny/scripts/x@1');
ok(p.meta.y === 'First version' && p.meta.latest === 2 && p.meta.d === undefined, 'a version carries its own summary');
await put('bunny/scripts/x', { content: 'echo 1\necho 2\necho 3\n' });
p = await http('/api/pages/bunny/scripts/x');
ok(!p.meta.y && !p.meta.z && p.meta.r === 3, 'a change by hand does not inherit it');
await put('bunny/scripts/x', { content: 'echo 1\n', summary: 'Restored version 1' });
await put('bunny/scripts/x', { title: 'Renamed' });
ok((await http('/api/history/bunny/scripts/x')).revisions[0].summary === 'Restored version 1', 'restore says so, and settings changes leave it alone');

await put('note', { content: 'hello\n' });
await tool('edit_note', { path: 'note', op: 'append', markdown: 'one' });
await tool('edit_note', { path: 'note', op: 'append', markdown: 'two', summary: 'Added two' });
{
  const room = env.ROOMS.objs.get('note');
  const d = await room.load('note');
  const type = async (x) => { d.blocks.push({ id: x, t: 'p', x }); room.touch('bunnxr'); await room.flush(); };
  await type('typed1');
  await type('typed2');
  clearTimeout(room.saveT);
}
v = (await http('/api/history/note')).revisions;
ok(v.length === 4 && v[1].summary === 'Added two' && v[1].claude && /added 1 line/.test(v[2].summary) && !v[0].claude && v[0].author === 'bunnxr', 'each Claude edit is its own version; typing after it starts one more', JSON.stringify(v));
await http('/api/copy', 'POST', { from: 'note', to: 'note2' });
ok(!(await http('/api/pages/note2')).meta.y, 'a copy starts without a summary');

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
