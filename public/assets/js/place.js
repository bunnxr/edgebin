// Continue where you left off: how far down each page you were, and where you were typing, remembered on this device.
// The place is kept as "this line, this far from the top" plus a fingerprint of the line (not its text), so it still fits
// after somebody else added lines above it. A link to a line or heading (#L10) wins over the remembered place.
import { LS, S, isTodoPage } from './core.js';
import { view } from './layout.js';
import { ED } from './render.js';

const MAX = 300; // pages remembered
const TOUCH = matchMedia('(pointer: coarse)').matches; // no caret there: it would pop the keyboard up
let cur = null; // the page on screen (null while the next one loads)
let pending = null; // the place being gone back to, until it is reached or you scroll, tap or type
let caret = null; // [line, column, fingerprint] of the last edit's caret
let edited = false;
let saveT = 0;
let doneT = 0;

history.scrollRestoration = 'manual';

const read = () => { try { return JSON.parse(LS.get('places', '{}')) || {}; } catch { return {}; } };
function write(all) {
  const keys = Object.keys(all);
  if (keys.length > MAX) for (const k of keys.sort((a, b) => all[a].t - all[b].t).slice(0, keys.length - MAX)) delete all[k];
  LS.set('places', JSON.stringify(all));
}
export const forgetPlaces = () => LS.set('places', null);
export const hasPlace = (slug) => !!read()[slug];
export function movePlace(from, to) {
  const all = read();
  if (!all[from]) return;
  all[to] = all[from];
  delete all[from];
  write(all);
}

const print = (s) => { let n = 5381; for (let i = 0; i < s.length && i < 200; i++) n = ((n * 33) ^ s.charCodeAt(i)) >>> 0; return n; };
const EMPTY = print('');
const blks = () => [...view.querySelectorAll('.note .blk')];
const textOf = (el) => el.querySelector('.txt')?.textContent || '';
const isCode = () => ED.kind === 'code';

// the line that was at `i`, looked for nearby if lines were added or removed
function find(i, fp, n, text) {
  i = Math.max(0, Math.min(i, n - 1));
  if (fp === EMPTY || print(text(i)) === fp) return i;
  for (let d = 1; d < 500; d++) {
    if (i - d >= 0 && print(text(i - d)) === fp) return i - d;
    if (i + d < n && print(text(i + d)) === fp) return i + d;
  }
  return i;
}

// ---- remembering

function where() {
  const y = Math.round(scrollY);
  if (y < 4) return { y: 0 };
  if (isCode()) {
    const at = ED.topLine();
    if (!at) return { y, r: y / document.documentElement.scrollHeight }; // wrapped lines: a share of the page
    return at.i < 0 ? { y } : { y, i: at.i, o: Math.round(at.o), f: print(ED.lines()[at.i] || '') };
  }
  const els = blks();
  let a = 0;
  let z = els.length - 1;
  while (a < z) { const m = (a + z) >> 1; if (els[m].getBoundingClientRect().bottom > 0) z = m; else a = m + 1; }
  if (!els[a]) return { y };
  const top = els[a].getBoundingClientRect().top;
  return a === 0 && top > 0 ? { y } : { y, i: a, o: Math.round(top), f: print(textOf(els[a])) };
}
function whereCaret() {
  const s = ED.saveSel?.();
  if (!s) return caret;
  if (isCode()) {
    const before = S.doc.text.slice(0, s.e).split('\n');
    const i = before.length - 1;
    return [i, before[i].length, print(ED.lines()[i] || '')];
  }
  const els = blks();
  const i = els.findIndex((el) => el.dataset.id === s.id);
  return i < 0 ? caret : [i, s.off, print(textOf(els[i]))];
}
export function remember() {
  clearTimeout(saveT);
  if (!cur || pending || !ED || !S.doc || S.rev != null || S.slug !== cur) return;
  const rec = where();
  if (edited) caret = whereCaret();
  if (caret) rec.c = caret;
  const all = read();
  if (!rec.y && !rec.c) { if (!all[cur]) return; delete all[cur]; } else all[cur] = { ...rec, t: Date.now() };
  write(all);
}
const soon = () => { if (!cur || pending) return; clearTimeout(saveT); saveT = setTimeout(remember, 250); };
addEventListener('scroll', soon, { passive: true });
document.addEventListener('input', (e) => { if (e.target.closest?.('.cedin, .note .blk')) { edited = true; soon(); } }, true);
for (const ev of ['keyup', 'mouseup']) document.addEventListener(ev, () => { if (edited) soon(); }, true);
addEventListener('pagehide', remember);
document.addEventListener('visibilitychange', () => { if (document.hidden) remember(); });

// ---- going back to it

// another page is about to be shown (nav.js, main.js)
export function arrive(slug, hash = '') {
  clearTimeout(saveT);
  clearTimeout(doneT);
  cur = null;
  const rec = S.rev == null ? read()[slug] : null;
  caret = rec?.c || null;
  edited = !!caret;
  pending = rec && !hash ? { ...rec } : null;
}
// your own scroll, tap or key press always wins
for (const ev of ['wheel', 'touchstart', 'pointerdown', 'keydown']) addEventListener(ev, () => { pending = null; }, { passive: true, capture: true });

function target(p) {
  if (!p.y) return 0;
  if (p.r) return p.r * document.documentElement.scrollHeight;
  if (p.i == null) return p.y;
  if (isCode()) {
    const L = ED.lines();
    return ED.lineY(find(p.i, p.f, L.length, (i) => L[i])) + p.o;
  }
  const els = blks();
  if (!els.length) return p.y;
  p.el = p.el?.isConnected ? p.el : els[find(p.i, p.f, els.length, (i) => textOf(els[i]))];
  return p.el.getBoundingClientRect().top + scrollY - p.o;
}
function settle() {
  if (!pending || !ED) return;
  const y = Math.max(0, target(pending));
  if (Math.abs(y - scrollY) > 1) scrollTo(0, y);
}
function putCaret([i, col, fp]) {
  const a = document.activeElement;
  if (TOUCH || !ED.editable || isTodoPage() || (a && a !== document.body)) return; // to-do pages: typing goes to "Add a task"
  if (isCode()) {
    const L = ED.lines();
    const at = find(i, fp, L.length, (n) => L[n]);
    let p = Math.min(col, L[at].length);
    for (let n = 0; n < at; n++) p += L[n].length + 1;
    ED.restoreSel({ s: p, e: p });
  } else {
    const els = blks();
    const el = els[find(i, fp, els.length, (n) => textOf(els[n]))];
    if (el) ED.restoreSel({ id: el.dataset.id, off: Math.min(col, textOf(el).length) });
  }
}
// the page was just drawn (render.js); it is drawn twice when it opens: from the local copy, then live
export function drawn() {
  cur = S.slug;
  ED.fit?.();
  if (!pending) return;
  const p = pending;
  if (p.c && !S.doc?.local && ED.editable) { putCaret(p.c); p.c = null; }
  settle();
  let frames = 12; // heights settle over a few frames (fonts, colours, far-away lines)
  const again = () => { if (pending !== p) return; settle(); if (--frames) requestAnimationFrame(again); };
  requestAnimationFrame(again);
  clearTimeout(doneT);
  doneT = setTimeout(() => { if (pending === p) pending = null; }, S.doc && !S.doc.local ? 1500 : 6000);
}
view.addEventListener('load', settle, true); // an image above arrived
