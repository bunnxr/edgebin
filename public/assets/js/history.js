// The versions of a page. The clock button in the header lists them (what changed, who, when, lines added and removed);
// picking one opens /page@7: the page itself, read-only, with what that version removed in red and added in green, one
// column like a diff on GitHub. A script shows the changed parts with a few lines around them (the bands unfold the
// rest); a note is drawn as the note it is, with the changed lines tinted.
import * as DOC from '../doc.js';
import { countDiff, diffList } from '../diff.js';
import { S, ago, api, enc, fmtDate, h, toast, urlFor } from './core.js';
import { colourLines } from './lang.js';
import { go } from './nav.js';
import { mountNote } from './note.js';
import { PAL } from './palette.js';
import { modal } from './popups.js';
import { shortcut } from './registry.js';
import { TERM } from './terminal.js';

const AROUND = 3; // unchanged lines shown on each side of a change
const byClaude = (v) => !!(v.claude || v.z) || v.author === 'claude' || v.a === 'claude';
const who = (v) => (byClaude(v) ? 'Claude' : v.author || v.a || 'guest');
const what = (v) => v.summary || v.y || ((v.rev || v.r) === 1 ? 'Created the page' : byClaude(v) ? 'Changed by Claude (no summary)' : 'Edited by hand');

// "+8 -1" and five squares, split like the change is
function stat(add, del) {
  if (add === undefined) return null;
  const all = add + del;
  const g = !all ? 0 : all <= 5 ? add : Math.min(del ? 4 : 5, Math.max(add ? 1 : 0, Math.round((add / all) * 5)));
  const r = !all ? 0 : all <= 5 ? del : 5 - g;
  return h('span', { class: 'vstat', title: `${add} line${add === 1 ? '' : 's'} added, ${del} removed` },
    h('b', { class: 'a' }, '+' + add), h('b', { class: 'd' }, '-' + del),
    h('span', { class: 'sq', 'aria-hidden': 'true' }, Array.from({ length: 5 }, (_, i) => h('i', { class: i < g ? 'a' : i < g + r ? 'd' : '' }))));
}

// ---------------------------------------------------------------- the list
export async function openHistory() {
  const slug = S.slug;
  const body = h('div', { class: 'vlist' }, h('div', { class: 'dim' }, 'loading…'));
  const win = modal(`versions · ${slug}`, body, { wide: false });
  let list;
  try {
    list = (await api('history/' + enc(slug))).revisions;
  } catch (e) {
    return body.replaceChildren(h('div', { class: 'banner red' }, 'could not load the versions: ' + e.message));
  }
  const open = (v) => { win.close(); go(`${slug}@${v.rev}`); };
  const shown = S.rev;
  body.replaceChildren(...list.map((v) => h('a', { class: 'vrow' + (v.rev === shown ? ' on' : ''), href: urlFor(slug, v.rev), onclick: (e) => { if (e.ctrlKey || e.metaKey) return; e.preventDefault(); open(v); } },
    h('span', { class: 'vsum' }, what(v)),
    stat(v.added, v.removed),
    h('span', { class: 'vby' }, h('span', { class: byClaude(v) ? 'cl' : '' }, who(v)), ` · version ${v.rev}${v.current ? ' (now)' : ''} · `, h('span', { title: fmtDate(v.updated) }, ago(v.updated))))));
  const rows = [...body.children];
  let cur = Math.max(0, list.findIndex((v) => v.rev === shown));
  const mark = (scroll) => rows.forEach((r, i) => { r.classList.toggle('kbd-sel', i === cur); if (scroll && i === cur) r.scrollIntoView({ block: 'nearest' }); });
  mark(shown != null);
  const onKey = (e) => {
    if (!body.isConnected) return document.removeEventListener('keydown', onKey, true);
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); cur = Math.max(0, Math.min(rows.length - 1, cur + (e.key === 'ArrowDown' ? 1 : -1))); mark(true); }
    else if (e.key === 'Enter') { e.preventDefault(); document.removeEventListener('keydown', onKey, true); open(list[cur]); }
  };
  document.addEventListener('keydown', onKey, true);
}

// ---------------------------------------------------------------- one version, in the page
export function versionView(p) {
  const slug = S.slug;
  const m = p.meta;
  const rev = m.r;
  const latest = m.latest || rev;
  const nums = h('span');
  const step = (n, label, tip) => h('button', { class: 'btn', disabled: n < 1 || n > latest, title: tip, onclick: () => go(`${slug}@${n}`) }, label);
  const head = h('div', { class: 'vhead' },
    h('div', { class: 'vh-text' },
      h('div', { class: 'vh-sum' }, what(m)),
      h('div', { class: 'vby' }, h('span', { class: byClaude(m) ? 'cl' : '' }, who(m)), ` · version ${rev} of ${latest} · `, h('span', { title: fmtDate(m.u) }, ago(m.u)), nums)),
    h('div', { class: 'vh-act' },
      step(rev - 1, '← older', 'the version before (left arrow)'),
      step(rev + 1, 'newer →', 'the version after (right arrow)'),
      S.token && !p.current ? h('button', { class: 'btn', title: 'make the page what it was at this version (the current text stays in the list)', onclick: (e) => restore(slug, p, e.currentTarget) }, 'restore') : null,
      h('button', { class: 'btn primary', title: 'back to the page (esc)', onclick: () => go(slug) }, 'close')));
  const body = h('div', { class: 'vbody' }, h('div', { class: 'skel', 'aria-label': 'loading' }, h('i', { style: 'width:92%' }), h('i', { style: 'width:78%' }), h('i', { style: 'width:62%' })));
  const root = h('div', { class: 'version' }, head, body);
  before(slug, rev).then((old) => {
    const note = DOC.isNoteLang(m.l) && (!old || DOC.isNoteLang(old.meta.l));
    const gone = !old && rev > 1;
    const r = gone ? { el: h('div', { class: 'banner' }, 'the version before this one is not kept any more, so there is nothing to compare it with') } : note ? noteDiff(old?.content ?? null, p.content, m.l) : codeDiff(old?.content ?? null, p.content, m.l);
    if (r.count) nums.replaceChildren(' · ', stat(...r.count));
    body.replaceChildren(r.el);
    r.shown?.();
  }).catch((e) => body.replaceChildren(h('div', { class: 'banner red' }, 'could not load the version before: ' + e.message)));
  return root;
}
async function before(slug, rev) {
  if (rev <= 1) return null;
  try { return await api(`pages/${enc(slug)}@${rev - 1}`); } catch (e) { if (e.status === 404) return null; throw e; }
}
async function restore(slug, p, btn) {
  btn.disabled = true;
  try {
    const r = await api('pages/' + enc(slug), { method: 'PUT', json: { content: p.content, lang: p.meta.l, summary: `Restored version ${p.meta.r}` } });
    toast(r.unchanged ? 'the page already has exactly this text' : `restored version ${p.meta.r}`, 'ok');
    go(slug);
  } catch (e) {
    btn.disabled = false;
    toast(e.message, 'err');
  }
}

// ---- which words changed inside a line that was rewritten
const words = (s) => s.match(/\s+|[\w$]+|[^\w\s$]/g) || [];
function wordMarks(a, b) {
  if (a.length > 2000 || b.length > 2000) return null;
  const A = words(a);
  const B = words(b);
  const del = [];
  const add = [];
  let i = 0;
  let j = 0;
  let x = 0;
  let y = 0;
  let same = 0;
  const len = (L, at, n) => { let c = 0; for (let k = at; k < at + n; k++) c += L[k].length; return c; };
  for (const [t, n] of diffList(A, B, 400)) {
    if (t === '-') { const c = len(A, i, n); del.push([x, x + c]); x += c; i += n; }
    else if (t === '+') { const c = len(B, j, n); add.push([y, y + c]); y += c; j += n; }
    else { const c = len(A, i, n); for (let k = i; k < i + n; k++) if (A[k].trim()) same += A[k].length; x += c; y += c; i += n; j += n; }
  }
  return same < 0.4 * Math.max(a.trim().length, b.trim().length) ? null : { del, add }; // mostly different: the line colour says it all
}
function markText(el, ranges) {
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walk.nextNode()) nodes.push(walk.currentNode);
  let at = 0;
  for (const n of nodes) {
    const s = at;
    const text = n.data;
    at += text.length;
    const hit = ranges.filter(([a, b]) => a < at && b > s);
    if (!hit.length) continue;
    const parts = [];
    let c = 0;
    for (const [a, b] of hit) {
      const from = Math.max(0, a - s);
      const to = Math.min(text.length, b - s);
      parts.push(text.slice(c, from), h('mark', { class: 'w' }, text.slice(from, to)));
      c = to;
    }
    parts.push(text.slice(c));
    n.replaceWith(...parts.filter((q) => q !== ''));
  }
}

// ---- a script
const split = (t) => { if (t == null) return []; const L = t.split('\n'); if (L.length > 1 && L[L.length - 1] === '') L.pop(); return L; };
function codeDiff(oldText, newText, lang) {
  const A = split(oldText);
  const B = split(newText);
  const steps = diffList(A, B, 3000);
  const rows = []; // { t, a, b, marks }: line numbers count from 0
  let i = 0;
  let j = 0;
  steps.forEach(([t, n], at) => {
    const pair = t === '-' && steps[at + 1]?.[0] === '+' ? Math.min(n, steps[at + 1][1]) : 0;
    for (let k = 0; k < n; k++) {
      if (t === ' ') rows.push({ t, a: i++, b: j++ });
      else if (t === '-') { rows.push({ t, a: i, mate: k < pair ? j + k : -1 }); i++; }
      else rows.push({ t, b: j++ });
    }
  });
  const added = new Map();
  for (const r of rows) {
    if (r.t === '-' && r.mate >= 0) { const w = wordMarks(A[r.a], B[r.mate]); if (w) { r.marks = w.del; added.set(r.mate, w.add); } }
    else if (r.t === '+') r.marks = added.get(r.b);
  }
  const count = countDiff(steps, A, B);
  if (steps.every(([t]) => t === ' ')) return { count, el: h('div', { class: 'banner' }, 'the text did not change in this version (only the page type or the end of the file)') };

  let colA = null; // coloured lines, once highlight.js is there
  let colB = null;
  const drawn = [];
  const paint = (r) => {
    const html = r.t === '-' ? colA?.[r.a] : colB?.[r.b];
    if (html === undefined) r.td.textContent = r.t === '-' ? A[r.a] : B[r.b];
    else r.td.innerHTML = html;
    if (r.marks?.length) markText(r.td, r.marks);
  };
  const CLS = { ' ': '', '+': 'add', '-': 'del' };
  const line = (r) => {
    r.td = h('td', { class: 'lc' });
    paint(r);
    drawn.push(r);
    return h('tr', { class: CLS[r.t] },
      h('td', { class: 'n', 'data-n': r.a === undefined ? '' : r.a + 1 }), h('td', { class: 'n', 'data-n': r.b === undefined ? '' : r.b + 1 }),
      h('td', { class: 's', 'data-s': r.t }), r.td);
  };
  // the blue band between two changed parts: where the next part is, and the function it is in; click to unfold
  const band = (from, to) => {
    const next = rows.slice(to, rows.findIndex((r, k) => k >= to && gap.has(k)) >>> 0);
    let text = '';
    if (next.length) {
      const f = next[0];
      const na = next.filter((r) => r.t !== '+').length;
      const nb = next.filter((r) => r.t !== '-').length;
      let fn = '';
      for (let k = to - 1; k >= 0 && !fn; k--) if (rows[k].t !== '+' && /^[A-Za-z_$]/.test(A[rows[k].a])) fn = A[rows[k].a].trim().slice(0, 100);
      text = `@@ -${na ? f.a + 1 : 0},${na} +${nb ? (f.b ?? next.find((r) => r.b !== undefined).b) + 1 : 0},${nb} @@ ${fn}`;
    }
    const n = to - from;
    const tip = `show ${n} unchanged line${n === 1 ? '' : 's'}`;
    const tr = h('tr', { class: 'band', title: tip },
      h('td', { colspan: 2 }, h('button', { 'aria-label': tip, onclick: () => tr.replaceWith(...rows.slice(from, to).map(line)) }, '↕')),
      h('td', { colspan: 2 }, text || `${n} more line${n === 1 ? '' : 's'}`));
    tr.addEventListener('click', (e) => { if (!e.target.closest('button')) tr.querySelector('button').click(); });
    return tr;
  };
  const near = new Uint8Array(rows.length);
  rows.forEach((r, k) => { if (r.t !== ' ') near.fill(1, Math.max(0, k - AROUND), k + AROUND + 1); });
  const gap = new Set(); // rows where a folded part starts
  for (let k = 0; k < rows.length; k++) if (!near[k] && (k === 0 || near[k - 1])) gap.add(k);
  const body = h('tbody');
  for (let k = 0; k < rows.length;) {
    if (!gap.has(k)) { body.append(line(rows[k++])); continue; }
    let to = k;
    while (to < rows.length && !near[to]) to++;
    body.append(band(k, to));
    k = to;
  }
  Promise.all([count[1] ? colourLines(A.join('\n'), lang) : null, colourLines(B.join('\n'), lang)]).then(([a, b]) => {
    if (!a && !b) return;
    colA = a;
    colB = b;
    drawn.forEach(paint);
  });
  return { count, el: h('div', { class: 'vdiff' + (S.wrap ? ' wrap' : '') }, h('table', null, body)) };
}

// ---- a note: the page as it looks, removed and added lines in place
function noteDiff(oldText, newText, lang) {
  const parse = (t) => (t == null ? [] : lang === 'todo' ? DOC.toTodoBlocks(DOC.parseNote(t)) : DOC.parseNote(t));
  const key = ({ id, ...b }) => JSON.stringify(b);
  const A = parse(oldText);
  const B = parse(newText);
  const steps = diffList(A.map(key), B.map(key), 3000);
  const blocks = [];
  const tint = new Map();
  const pairs = [];
  let i = 0;
  let j = 0;
  steps.forEach(([t, n], at) => {
    if (t === '-' && steps[at + 1]?.[0] === '+') for (let k = 0; k < Math.min(n, steps[at + 1][1]); k++) pairs.push([A[i + k], B[j + k]]);
    for (let k = 0; k < n; k++) {
      const b = { ...(t === '-' ? A[i] : B[j]), id: DOC.newId() };
      if (t === '-') A[i].at = b.id; else if (t === '+') B[j].at = b.id;
      if (t !== '+') i++;
      if (t !== '-') j++;
      blocks.push(b);
      if (t !== ' ') tint.set(b.id, t === '+' ? 'vadd' : 'vdel');
    }
  });
  const blank = (b) => b.t === 'p' && !String(b.x || '').trim();
  const count = countDiff(steps, A, B, blank);
  const ed = mountNote({ kind: 'note', lang, blocks }, false);
  const els = new Map([...ed.el.querySelectorAll('.blk')].map((el) => [el.dataset.id, el]));
  // colour the text, not the empty lines around it: those at the start or end of a change stay plain (a removed one is left out).
  // Between two changed lines they keep the colour, so the block stays whole; and if only empty lines changed, they are all there is to show
  if (blocks.some((b) => tint.has(b.id) && !blank(b))) {
    const plain = (b) => { if (tint.get(b.id) === 'vdel') els.get(b.id).style.display = 'none'; tint.delete(b.id); };
    for (let from = 0; from < blocks.length; from++) {
      if (!tint.has(blocks[from].id)) continue;
      let to = from;
      while (to + 1 < blocks.length && tint.has(blocks[to + 1].id)) to++;
      const next = to;
      while (from <= to && blank(blocks[from])) plain(blocks[from++]);
      while (to > from && blank(blocks[to])) plain(blocks[to--]);
      from = next;
    }
  }
  for (const [id, cls] of tint) els.get(id)?.classList.add(cls);
  const txt = (b) => els.get(b.at)?.querySelector(':scope > .txt');
  for (const [a, b] of pairs) {
    const x = txt(a);
    const y = txt(b);
    if (!x || !y || a.t === 'code' || b.t === 'code') continue; // code blocks are recoloured later, which would drop the marks
    const w = wordMarks(x.textContent, y.textContent);
    if (w) { markText(x, w.del); markText(y, w.add); }
  }
  ed.el.classList.add('vnote');
  const first = [...tint.keys()][0];
  return {
    count, el: tint.size ? ed.el : h('div', null, h('div', { class: 'banner' }, 'the text did not change in this version'), ed.el),
    shown() { const r = els.get(first)?.getBoundingClientRect(); if (r && r.bottom > innerHeight * 0.8) scrollTo(0, scrollY + r.top - innerHeight / 3); },
  };
}

// ---- keys while a version is open
document.addEventListener('keydown', (e) => {
  if (S.rev == null || !document.querySelector('.version') || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
  if (document.querySelector('.modal-back, .ctxmenu') || PAL.isOpen() || TERM.isOpen() || document.activeElement?.matches('input, textarea, select, [contenteditable="true"]')) return;
  const m = S.page?.meta;
  if (e.key === 'Escape') { e.preventDefault(); go(S.slug); }
  else if (e.key === 'ArrowLeft' && m?.r > 1) { e.preventDefault(); go(`${S.slug}@${m.r - 1}`); }
  else if (e.key === 'ArrowRight' && m?.latest > m?.r) { e.preventDefault(); go(`${S.slug}@${m.r + 1}`); }
});

shortcut('Versions', 'up / down', 'In the versions window: choose a version, then enter to see what it changed');
shortcut('Versions', 'left / right', 'While a version is open: the one before / after it (esc goes back to the page)');
