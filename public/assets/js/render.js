// Rendering a page: render(), the page head (language picker, presence chips, actions), read-only markdown/code views, #L line links, startEdit().
import * as DOC from '../doc.js';
import { $, S, ago, boot, copy, fmtDate, fmtSize, h, isMd, rawUrl, toast, urlFor } from './core.js';
import { LANG_OPTS, detectLang, hlName, langLabel, loadHljs, splitHtmlLines } from './lang.js';
import { top, updateBrand, view } from './layout.js';
import { LIVE, canEdit, currentText } from './live.js';
import { go, loadPage } from './nav.js';
import { mountNote } from './note.js';
import { mountCode } from './code.js';
import { closeCtx, openPreview, openSettings, startEdit } from './popups.js';
import { updateStatus } from './status.js';
import { TERM } from './terminal.js';

export let ED = null; // the mounted editor / viewer
export let headEl = null;

export function render() {
  ED?.destroy?.();
  ED = null;
  closeCtx();
  document.body.classList.toggle('wide', false);
  view.replaceChildren();
  updateBrand();
  if (S.invalid) {
    view.append(h('div', { class: 'empty' }, h('div', { class: 'big' }, 'invalid page name'), 'names: a-z 0-9 . _ - and / for sub-pages'));
    updateStatus();
    return;
  }
  headEl = pageHead();
  view.append(headEl);

  if (S.burnGate) {
    view.append(h('div', { class: 'empty' },
      h('div', { class: 'big' }, `~/${S.slug} will self-destruct after you read it.`),
      h('div', null, 'once revealed it is deleted from the server. '),
      h('p', null, h('button', { class: 'btn primary', onclick: async () => { await loadPage({ reveal: true }); render(); } }, 'reveal & burn'))));
    return updateStatus();
  }
  if (S.needAuth) {
    view.append(h('div', { class: 'empty' },
      h('div', { class: 'big' }, `~/${S.slug} is private.`),
      h('div', null, 'open the terminal and run ', h('span', { class: 'prompt' }, 'login'), ' to view it.'),
      h('p', null, h('button', { class: 'btn', onclick: () => { TERM.open(); TERM.run('login'); } }, 'login'))));
    return updateStatus();
  }
  const p = S.page;
  if (S.burned) view.append(banner('red', 'burn-after-read: this paste has just been deleted from the server. copy it now if you need it.'));
  if (p && !p.current) {
    view.append(banner('blue', `viewing rev ${p.meta.r} of ${p.meta.latest} · `, linkBtn('go to latest', () => go(S.slug)),
      S.token ? [' · ', linkBtn('restore this revision', () => TERM.open() || TERM.run('restore ' + p.meta.r))] : null,
      ' · ', linkBtn('diff with latest', () => { TERM.open(); TERM.run('diff ' + p.meta.r); })));
  }
  if (p && (!p.current || p.meta?.b || S.burned)) {
    view.append(isMd(p.meta.l) && p.meta.l !== 'markdown' ? renderMd(p.content) : renderCode(p.content, p.meta.l));
    if (p.meta?.b && S.token && p.current) view.append(h('div', { class: 'edhint' }, 'burn-after-read pages are read-only here · run ', h('span', { class: 'prompt' }, 'set burn off'), ' to edit it live'));
    return updateStatus();
  }

  const doc = S.doc || localDoc();
  if (!doc) {
    if (S.loading) view.append(h('div', { class: 'loading' }, h('span', { class: 'cursor' })));
    else view.append(notFoundEl());
    return updateStatus();
  }
  if (S.notFound && !canEdit() && !(doc.local && (S.token || S.slug === 'index'))) {
    view.append(notFoundEl());
    return updateStatus();
  }
  const editable = canEdit();
  ED = doc.kind === 'note' ? mountNote(doc, editable) : mountCode(doc, editable);
  if (doc.kind === 'code') document.body.classList.add('wide');
  view.append(ED.el);
  ED.showPeers?.();
  updateStatus();
}

// Before the room answers, show what we have (boot data or the local copy) read-only.
export function localDoc() {
  const p = S.page;
  if (p && p.current && p.content != null) {
    const lang = p.meta?.l || 'md';
    return DOC.isNoteLang(lang)
      ? { kind: 'note', lang, blocks: DOC.parseNote(p.content), local: true }
      : { kind: 'code', lang, text: p.content, local: true };
  }
  if (!p && S.notFound && (S.token || S.slug === 'index') && LIVE.st.status !== 'off') return { kind: 'note', lang: 'md', blocks: [], local: true };
  return null;
}

export function notFoundEl() {
  const isIndex = S.slug === 'index';
  return h('div', { class: 'empty' },
    h('div', { class: 'big' }, `~/${S.slug}: no such page`),
    S.token
      ? h('div', null, kbd('ctrl+k'), ' to open another page · ', kbd('`'), ' terminal')
      : h('div', null, isIndex ? 'connecting…' : ['this page is empty. ', kbd('`'), ' then ', h('span', { class: 'prompt' }, 'login'), ' to create it · ', kbd('ctrl+k'), ' to search pages']),
    h('div', { style: 'margin-top:14px' }, h('span', { class: 'prompt' }, '$ '), h('span', { class: 'cursor' })));
}

export function crumbs(slug) {
  const segs = slug.split('/');
  const out = [h('span', { class: 'tilde' }, '~')];
  segs.forEach((seg, i) => {
    const path = segs.slice(0, i + 1).join('/');
    out.push(h('span', { class: 'sep' }, '/'), h('a', { href: urlFor(path), onclick: (e) => { if (e.ctrlKey || e.metaKey) return; e.preventDefault(); go(path); } }, seg));
  });
  return h('div', { class: 'crumbs' }, out);
}

export function langControl(lang) {
  if (!canEdit()) return h('span', { class: 'lang' }, langLabel(lang));
  const sel = h('select', { class: 'langsel', title: 'language — sets the editor and colouring' },
    LANG_OPTS.map(([v, l]) => h('option', { value: v }, l)));
  if (!LANG_OPTS.some(([v]) => v === lang)) sel.prepend(h('option', { value: lang }, lang));
  sel.value = lang;
  sel.addEventListener('change', async () => {
    const v = sel.value;
    sel.value = lang;
    if (v === 'detect') {
      const got = await detectLang(currentText());
      if (!got) return toast('nothing to detect yet', 'err');
      if (got === 'text' && S.doc?.kind === 'note') return toast('looks like plain notes — keeping note');
      if (got === lang) return toast(`looks like ${langLabel(got)} already`);
      toast(`detected ${langLabel(got)}`, 'ok');
      return LIVE.setLang(got);
    }
    LIVE.setLang(v);
  });
  return sel;
}

export function peersEl() {
  const me = LIVE.st.me;
  const seen = new Map();
  for (const p of LIVE.st.peers) {
    const k = p.name;
    if (!seen.has(k)) seen.set(k, { ...p, n: 0, you: false });
    const e = seen.get(k);
    e.n++;
    if (me && p.cid === me.cid) e.you = true;
  }
  const list = [...seen.values()].sort((a, b) => (b.you ? 1 : 0) - (a.you ? 1 : 0));
  if (!list.length) return null;
  return h('div', { class: 'peers', title: 'people on this page right now' },
    list.map((p) => h('span', { class: 'peer' + (p.you ? ' you' : ''), style: `--pc:${p.color}`, title: p.edit ? 'can edit' : 'viewing' },
      h('i'), p.name + (p.you ? ' (you)' : '') + (p.n > 1 ? ` ×${p.n}` : ''))));
}
export function showPeers() {
  const old = headEl?.querySelector('.peers');
  const n = peersEl();
  if (old && n) old.replaceWith(n);
  else if (old) old.remove();
  else if (n && headEl) headEl.querySelector('.meta')?.after(n);
  ED?.showPeers?.();
}

export function pageHead() {
  const p = S.page;
  const m = p?.meta;
  const lang = S.doc?.lang || m?.l || 'md';
  const live = S.rev == null && !m?.b && !S.burned;
  const meta = h('div', { class: 'meta' },
    live && (S.doc || m) ? langControl(lang) : m ? h('span', null, langLabel(m.l)) : null,
    m ? h('span', null, 'rev ' + m.r) : null,
    m ? h('span', null, fmtSize(m.s || 0)) : null,
    m ? h('span', { class: 'vis-' + m.v }, m.v) : null,
    m ? h('span', { title: fmtDate(m.u) }, (m.a ? m.a + ' · ' : '') + ago(m.u)) : null,
    m?.x ? h('span', { class: 'exp', title: fmtDate(m.x) }, 'expires ' + ago(m.x)) : null,
    m?.b ? h('span', { class: 'exp' }, 'burn-after-read') : null);
  const isCode = live && S.doc?.kind === 'code';
  const actions = p && S.burned
    ? h('div', { class: 'actions' }, h('button', { onclick: () => copy(p.content, 'content copied') }, 'copy'))
    : p || S.doc
    ? h('div', { class: 'actions' },
        isCode ? h('button', { class: 'pv', onclick: () => openPreview(), title: 'rendered preview (alt+p)' }, 'preview') : null,
        p ? h('a', { href: rawUrl(), target: '_blank' }, 'raw') : null,
        h('button', { onclick: () => copy(p && !p.current ? p.content : currentText(), 'content copied') }, 'copy'),
        p ? h('button', { onclick: () => { TERM.open(); TERM.run('history'); } }, 'history') : null,
        S.token && p?.current && S.slug !== 'index' ? h('button', { onclick: () => openSettings() }, 'settings') : null)
    : null;
  return h('div', { class: 'pagehead' }, crumbs(S.slug), meta, live ? peersEl() : null, actions);
}
export function updateHead() {
  if (!headEl || !headEl.isConnected) return;
  const n = pageHead();
  headEl.replaceWith(n);
  headEl = n;
}

export const kbd = (k) => h('kbd', null, k);
export const banner = (cls, ...kids) => h('div', { class: 'banner ' + cls }, ...kids);
export const linkBtn = (label, fn) => h('button', { onclick: fn }, label);

export function renderMd(src) {
  const el = h('article', { class: 'prose', html: window.MD ? MD.render(src) : '' });
  if (!window.MD) el.append(h('pre', null, src));
  const blocks = [...el.querySelectorAll('pre.codeblock')];
  for (const pre of blocks) {
    const code = pre.querySelector('code');
    const lang = code.dataset.lang;
    if (lang) pre.append(h('span', { class: 'lang-tag' }, lang));
    pre.append(h('button', { class: 'copybtn', onclick: () => copy(code.textContent, 'code copied') }, 'copy'));
  }
  const todo = blocks.map((pre) => pre.querySelector('code')).filter((c) => hlName(c.dataset.lang));
  if (todo.length) {
    loadHljs().then((hl) => {
      if (!hl) return;
      for (const c of todo) {
        const L = hlName(c.dataset.lang);
        if (!hl.getLanguage(L)) continue;
        try { c.innerHTML = hl.highlight(c.textContent, { language: L, ignoreIllegals: true }).value; } catch {}
      }
    });
  }
  return el;
}

export function renderCode(src, lang) {
  const lines = src.split('\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  const tbody = h('tbody');
  const cells = [];
  lines.forEach((line, i) => {
    const lc = h('td', { class: 'lc' }, line);
    cells.push(lc);
    tbody.append(h('tr', { id: 'L' + (i + 1) }, h('td', { class: 'ln', 'data-n': i + 1 }), lc));
  });
  const el = h('div', { class: 'codeview' + (S.wrap ? ' wrap' : '') }, h('table', null, tbody));
  let anchor = null;
  tbody.addEventListener('click', (e) => {
    const td = e.target.closest('td.ln');
    if (!td) return;
    const n = Number(td.dataset.n);
    const hash = e.shiftKey && anchor ? `#L${Math.min(anchor, n)}-L${Math.max(anchor, n)}` : `#L${n}`;
    if (!e.shiftKey) anchor = n;
    history.replaceState(null, '', location.pathname + hash);
    applyHash(false);
  });
  const L = hlName(lang);
  if (L && src.length < 500000) {
    loadHljs().then((hl) => {
      if (!hl || !hl.getLanguage(L)) return;
      let html;
      try { html = hl.highlight(lines.join('\n'), { language: L, ignoreIllegals: true }).value; } catch { return; }
      const out = splitHtmlLines(html);
      cells.forEach((td, i) => { td.innerHTML = out[i] ?? ''; });
    });
  }
  return el;
}

export function applyHash(scroll) {
  const m = location.hash.match(/^#L(\d+)(?:-L(\d+))?$/);
  view.querySelectorAll('tr.hl').forEach((r) => r.classList.remove('hl'));
  if (!m) {
    if (scroll && location.hash.length > 1) document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView();
    return;
  }
  const a = Number(m[1]);
  const b = Number(m[2] || m[1]);
  if (ED?.gotoLines) return ED.gotoLines(a, b);
  for (let i = a; i <= b; i++) document.getElementById('L' + i)?.classList.add('hl');
  if (scroll) document.getElementById('L' + a)?.scrollIntoView({ block: 'center' });
}
