// Pop-ups: modal(), the rendered preview, page settings, and the right-click menu.
import { status, view } from './layout.js';
import { $, S, ago, api, copy, enc, h, svg, toast } from './core.js';
import { langLabel } from './lang.js';
import { LIVE, canEdit, currentText, onSaved } from './live.js';
import { ED, banner, kbd, renderCode, renderMd } from './render.js';
import { TERM } from './terminal.js';

export function closeOverlays() {
  document.querySelectorAll('.modal-back').forEach((m) => m.remove());
  closeCtx();
}
export function modal(title, body, { wide = true } = {}) {
  closeOverlays();
  const close = () => { document.removeEventListener('keydown', onKey, true); back.classList.add('out'); setTimeout(() => back.remove(), 130); };
  const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };
  const box = h('div', { class: 'modal' + (wide ? ' wide' : ''), role: 'dialog', 'aria-label': title },
    h('div', { class: 'modal-head' }, h('span', null, title), h('button', { class: 'pal-x', title: 'close (esc)', onclick: () => close() }, '×')),
    h('div', { class: 'modal-body' }, body));
  const back = h('div', { class: 'modal-back', onmousedown: (e) => { if (e.target === back) close(); } }, box);
  document.body.append(back);
  document.addEventListener('keydown', onKey, true);
  return { close, box };
}

// The rendered view of a code page, only when asked for.
export function openPreview() {
  const text = currentText();
  const lang = S.doc?.lang || S.page?.meta?.l || 'text';
  let body;
  if (lang === 'markdown' || lang === 'md') body = renderMd(text);
  else if (lang === 'html') body = h('iframe', { class: 'pv-frame', sandbox: '', srcdoc: text, title: 'html preview' });
  else if (lang === 'svg' || (lang === 'xml' && /<svg[\s>]/.test(text))) {
    body = h('div', { class: 'pv-img' }, h('img', { src: URL.createObjectURL(new Blob([text], { type: 'image/svg+xml' })), alt: 'svg preview' }));
  } else if (lang === 'csv') body = csvTable(text);
  else if (lang === 'json') {
    let pretty = text;
    try { pretty = JSON.stringify(JSON.parse(text), null, 2); } catch (e) { body = h('div', { class: 'banner red' }, 'invalid JSON: ' + e.message); }
    body = h('div', null, body, renderCode(pretty, 'json'));
  } else body = renderCode(text, lang);
  modal(`preview · ${langLabel(lang)} · ~/${S.slug}`, body);
}
export function csvTable(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length && rows.length < 2000; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (ch !== '\r') cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [head = [], ...rest] = rows;
  return h('div', { class: 'prose' }, h('div', { class: 'tablewrap' }, h('table', null,
    h('thead', null, h('tr', null, head.map((c) => h('th', null, c)))),
    h('tbody', null, rest.map((r) => h('tr', null, head.map((_, k) => h('td', null, r[k] ?? ''))))))));
}

export function openSettings() {
  const m = S.page?.meta || {};
  const title = h('input', { type: 'text', value: m.t || '', placeholder: 'display title (optional)' });
  const vis = h('select', null, [['public', 'public: anyone, no login'], ['common', 'common: any logged-in user'], ['private', 'private: only you']].map(([v, label]) => h('option', { value: v }, label)));
  vis.value = m.v || S.defaultVis;
  const exp = h('select', null, h('option', { value: 'keep' }, m.x ? `expires ${ago(m.x)}` : 'no expiry'),
    [['never', 'never expire'], ['10m', '10 minutes'], ['1h', '1 hour'], ['1d', '1 day'], ['1w', '1 week'], ['30d', '30 days']].map(([v, l]) => h('option', { value: v }, l)));
  const burn = h('input', { type: 'checkbox' });
  burn.checked = !!m.b;
  // A custom link for this page, made by one of your other Workers (the shortener: bunnxr.com/name).
  // The server says which services are connected; the page remembers "service:name" (meta.k).
  const curKey = m.k || '';
  const [curProv, ...curRest] = curKey.split(':');
  const curName = curKey ? curRest.join(':') : '';
  const curRaw = !!curKey && m.km === 'raw';
  const curSel = curKey ? curProv + (curRaw ? '|raw' : '') : '';
  const linkSel = h('select', null, h('option', { value: '' }, 'none: the normal address only'));
  const linkName = h('input', { type: 'text', value: curName, placeholder: S.slug.split('/').pop().replace(/[^a-z0-9._-]/g, '-').replace(/^[^a-z0-9]+|\.+$/g, '') || 'name', spellcheck: 'false', autocomplete: 'off', maxlength: '64', 'aria-label': 'link name' });
  const linkHost = h('span', { class: 'linkhost' });
  const linkCopy = h('button', { class: 'btn', type: 'button', onclick: () => copy(linkHost.textContent + linkName.value.trim(), 'link copied') }, 'copy');
  const linkRow = h('div', { class: 'linkrow', hidden: true }, linkHost, linkName, linkCopy);
  const linkHint = h('div', { class: 'edhint', hidden: true });
  let hosts = {};
  const syncLink = () => {
    const on = !!linkSel.value;
    linkRow.hidden = !on;
    linkHost.textContent = on ? (hosts[linkSel.value.split('|')[0]] || '') + '/' : '';
    if (on) { linkHost.textContent = 'https://' + linkHost.textContent; linkCopy.hidden = linkName.value.trim() !== curName || linkSel.value !== curSel; }
    linkHint.hidden = !linkSel.value.endsWith('|raw');
    if (!linkHint.hidden) linkHint.textContent = 'serves this page\'s raw text from that address: public to read, and only you can edit it';
  };
  linkSel.addEventListener('change', () => { syncLink(); if (linkSel.value) linkName.focus(); });
  linkName.addEventListener('input', syncLink);
  api('links').then((r) => {
    for (const p of r.providers || []) {
      hosts[p.id] = p.host;
      linkSel.append(h('option', { value: p.id }, `${p.host}/…  (${p.label}, opens the page)`), h('option', { value: p.id + '|raw' }, `${p.host}/…  (${p.label}, serves the raw file)`));
    }
    if (curKey && hosts[curProv]) linkSel.value = curSel;
    syncLink();
    if (!(r.providers || []).length) { linkHint.hidden = false; linkHint.textContent = 'no link service is connected (the SHORTENER binding in wrangler.toml)'; }
  }).catch(() => {});
  let dlg;
  const saveBtn = h('button', { class: 'btn primary', onclick: async () => {
    const body = { title: title.value.trim(), visibility: vis.value, burn: burn.checked };
    if (exp.value !== 'keep') body.expires = exp.value;
    // only when the link changed, so saving other settings never touches the shortener
    const wantProv = linkSel.value.split('|')[0], wantRaw = linkSel.value.endsWith('|raw');
    const wantKey = linkSel.value ? `${wantProv}:${linkName.value.trim().toLowerCase().replace(/^\/+/, '')}` : '';
    if (linkSel.value && !linkName.value.trim()) return toast('type a name for the link, like "xyz"', 'err');
    if (wantKey !== curKey || (wantKey && wantRaw !== curRaw)) { body.link = wantKey ? linkName.value.trim() : ''; body.linker = wantProv || curProv; body.linkRaw = wantRaw; }
    try {
      const r = await api('pages/' + enc(S.slug), { method: 'PUT', json: body });
      onSaved({ meta: r.meta });
      toast('settings saved', 'ok');
      dlg.close();
    } catch (e) { toast(e.message, 'err'); }
  } }, 'save');
  dlg = modal(`settings · ~/${S.slug}`, h('div', { class: 'settings' },
    h('label', null, h('span', null, 'title'), title),
    h('label', null, h('span', null, 'visibility'), vis),
    h('label', null, h('span', null, 'expiry'), exp),
    h('label', { class: 'cb' }, burn, h('span', null, 'burn after the first read')),
    h('label', null, h('span', null, 'custom link'), linkSel),
    linkRow,
    linkHint,
    h('div', { class: 'row' }, saveBtn)), { wide: false });
  title.focus();
}

export let ctxEl = null;
export function closeCtx() {
  const el = ctxEl;
  ctxEl = null;
  if (!el) return;
  el.classList.add('out');
  setTimeout(() => el.remove(), 110);
}
export function showCtx(x, y, items, cls = '') {
  closeCtx();
  ctxEl = h('div', { class: 'ctxmenu ' + cls, role: 'menu' },
    items.map((it) => (it === '-' ? h('hr') : h('button', {
      role: 'menuitem', class: it[3] ? 'on' : '',
      onmousedown: (e) => e.preventDefault(),
      onclick: () => { closeCtx(); it[2](); },
    }, h('span', null, (it[3] ? '✓ ' : '') + it[0]), it[1] ? h('kbd', null, it[1]) : null))));
  document.body.append(ctxEl);
  const r = ctxEl.getBoundingClientRect();
  ctxEl.style.left = Math.min(x, innerWidth - r.width - 8) + 'px';
  // 'up' menus open above the point (the status bar is at the bottom)
  ctxEl.style.top = (cls.includes('up') ? Math.max(8, y - r.height - 4) : Math.min(y, innerHeight - r.height - 8)) + 'px';
}
document.addEventListener('mousedown', (e) => { if (ctxEl && !ctxEl.contains(e.target)) closeCtx(); });
// close on page scroll, but not when scrolling inside the menu itself (the language list)
window.addEventListener('scroll', (e) => { if (ctxEl && !ctxEl.contains(e.target)) closeCtx(); }, true);
window.addEventListener('blur', closeCtx);

export function startEdit() {
  if (canEdit() && ED) return ED.focus();
  if (S.rev != null) return toast('this is an old revision. Run "restore" or open the latest', 'err');
  if (S.page?.meta?.b) return toast('burn-after-read pages are read-only. Run "set burn off" to edit', 'err');
  if (!S.token && S.slug !== 'index') {
    TERM.open();
    TERM.print('edit: log in to edit this page (the main page is open to everyone). Run `login`', 'warn');
    return;
  }
  if (LIVE.st.status !== 'live') return toast('connecting… try again in a second');
}
