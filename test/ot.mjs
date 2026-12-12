// Fuzz test for the live-editing OT in public/assets/doc.js:  node test/ot.mjs
// Simulates the room (server) and several clients with random edits and random message
// delivery order, then checks every client converges on the server's text.
// Also round-trips notes through markdown.
import { xform, applyOp, compose, diffOps, xpos, parseNote, serializeNote, escInline, noteToText, textToNote } from '../public/assets/doc.js';

let seed = 12345;
const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
const ALPH = 'abcxyz\n ';

function sim(nClients, steps) {
  const server = { text: 'hello world', v: 0, hist: [] };
  const clients = Array.from({ length: nClients }, (_, k) => ({ k, text: server.text, v: 0, pending: [], inflight: false, inbox: [] }));
  const toServer = [];
  const pump = (c) => {
    if (c.inflight || !c.pending.length) return;
    c.inflight = true;
    toServer.push({ c, v: c.v, o: c.pending[0] });
  };
  const local = (c) => {
    let o;
    if (c.text.length && rnd(3) === 0) { const p = rnd(c.text.length); o = { p, d: 1 + rnd(Math.min(4, c.text.length - p)) }; }
    else o = { p: rnd(c.text.length + 1), i: ALPH[rnd(ALPH.length)].repeat(1 + rnd(3)) };
    c.text = applyOp(c.text, o);
    const last = c.pending[c.pending.length - 1];
    const canCompose = last && !(c.inflight && c.pending.length === 1);
    const comp = canCompose ? compose(last, o) : null;
    if (comp) c.pending[c.pending.length - 1] = comp; else c.pending.push(o);
    pump(c);
  };
  const serverStep = () => {
    const m = toServer.shift();
    let o = m.o;
    const behind = server.v - m.v;
    for (let k = server.hist.length - behind; k < server.hist.length; k++) o = xform(o, server.hist[k], false);
    server.text = applyOp(server.text, o);
    server.v++;
    server.hist.push(o);
    for (const c of clients) c.inbox.push(c === m.c ? { t: 'ack', v: server.v } : { t: 'op', v: server.v, o });
  };
  const clientStep = (c) => {
    const m = c.inbox.shift();
    if (m.t === 'ack') { c.pending.shift(); c.inflight = false; c.v = m.v; pump(c); return; }
    let r = m.o;
    for (let k = 0; k < c.pending.length; k++) { const r0 = r; r = xform(r0, c.pending[k], true); c.pending[k] = xform(c.pending[k], r0, false); }
    c.text = applyOp(c.text, r);
    c.v = m.v;
  };
  for (let s = 0; s < steps; s++) {
    const what = rnd(4);
    if (what === 0) local(clients[rnd(nClients)]);
    else if (what === 1 && toServer.length) serverStep();
    else { const c = clients[rnd(nClients)]; if (c.inbox.length) clientStep(c); }
  }
  // drain
  for (let guard = 0; guard < 100000; guard++) {
    let busy = false;
    if (toServer.length) { serverStep(); busy = true; }
    for (const c of clients) if (c.inbox.length) { clientStep(c); busy = true; }
    if (!busy) break;
  }
  return { server, clients };
}

let failed = 0;
let runs = 0;
for (let t = 0; t < 400; t++) {
  const { server, clients } = sim(2 + (t % 3), 200 + rnd(300));
  runs++;
  for (const c of clients) {
    if (c.text !== server.text) {
      failed++;
      if (failed < 4) console.log('diverged', t, JSON.stringify(c.text), JSON.stringify(server.text));
      break;
    }
  }
}
console.log(`ot: ${runs - failed}/${runs} simulations converged`);

// diffOps sanity
for (let t = 0; t < 2000; t++) {
  const a = Array.from({ length: rnd(20) }, () => ALPH[rnd(ALPH.length)]).join('');
  const b = Array.from({ length: rnd(20) }, () => ALPH[rnd(ALPH.length)]).join('');
  const got = diffOps(a, b).reduce(applyOp, a);
  if (got !== b) { failed++; console.log('diffOps wrong', a, b, got); break; }
}
if (xpos(5, { p: 2, i: 'ab' }) !== 7 || xpos(5, { p: 1, d: 2 }) !== 3 || xpos(5, { p: 4, d: 3 }) !== 4) { failed++; console.log('xpos wrong'); }

// notes <-> markdown
const md = `# Title

Some *text* with **bold** and ++under++.
second line

- [ ] buy milk
- [x] done thing
  - [ ] nested
- bullet
1. one
2. two

> quoted

![shot](/i/abc.png)

---

\`\`\`py
print("hi")
\`\`\`

| a | b |
|---|---|
| 1 | 2 |

\\# not a heading
`;
const blocks = parseNote(md);
const again = serializeNote(blocks);
const types = blocks.map((b) => b.t).join(',');
const want = 'h1,p,todo,todo,todo,li,ol,ol,quote,img,hr,code,raw,p';
if (types !== want) { failed++; console.log('parse types', types); }
if (serializeNote(parseNote(again)) !== again) { failed++; console.log('note round trip not stable\n' + again); }
if (again !== md) { failed++; console.log('note round trip changed the markdown:\n' + again); }
if (escInline('a*b_c _d [e] ~~f~~ a++b') !== 'a\\*b_c \\_d \\[e\\] \\~\\~f\\~\\~ a\\+\\+b') { failed++; console.log('escInline', escInline('a*b_c _d [e] ~~f~~ a++b')); }
const code = 'def f():\n    return 1\n';
if (noteToText(textToNote(code, 'py'), 'py') !== code.replace(/\n$/, '')) { failed++; console.log('code<->note', JSON.stringify(noteToText(textToNote(code, 'py'), 'py'))); }
const plain = 'line *one*\n\nline two';
if (noteToText(textToNote(plain, 'text'), 'text') !== plain + '\n') { failed++; console.log('text<->note', JSON.stringify(noteToText(textToNote(plain, 'text'), 'text'))); }

console.log(failed ? `${failed} FAILED` : 'all doc tests passed');
process.exit(failed ? 1 : 0);
