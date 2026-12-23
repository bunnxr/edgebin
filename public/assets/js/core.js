// Shared state (S), DOM helper h(), icons, formatting, slugs, the JSON api() client, page list, clipboard, toasts and the local page cache.
import { cmd } from './registry.js';
import { HOMES } from '../doc.js';

export const $ = (s, el = document) => el.querySelector(s);
export const boot = (() => {
  try { return JSON.parse(document.getElementById('boot')?.textContent || '{}'); } catch { return {}; }
})();
export const LS = {
  get(k, d = null) { try { const v = localStorage.getItem('eb.' + k); return v === null ? d : v; } catch { return d; } },
  set(k, v) { try { v === null ? localStorage.removeItem('eb.' + k) : localStorage.setItem('eb.' + k, v); } catch {} },
};

export const S = {
  site: boot.site || 'bunnxr',
  hljsUrl: boot.hljs || '',
  maxUploadMB: boot.maxUploadMB || 25,
  guestUploadMB: boot.guestUploadMB ?? 12,
  defaultVis: boot.defaultVis || 'common',
  liveOn: boot.live !== false && 'WebSocket' in window,
  token: LS.get('token', ''),
  user: LS.get('user', ''),
  slug: boot.slug || 'index',
  rev: boot.rev ?? null,
  page: boot.page || null,
  doc: null, // the live document from the room: { kind, lang, v, epoch, blocks | text }
  notFound: !!boot.notFound,
  needAuth: !!boot.needAuth,
  burnGate: !!boot.burnGate,
  burned: false,
  invalid: boot.slug === null,
  loading: false,
  pages: null,
  pagesAt: 0,
  images: null,
  wrap: LS.get('nowrap') !== '1', // word wrap, on unless turned off with `wrap`
};
document.documentElement.classList.toggle('nowrap', !S.wrap);

export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'html') el.innerHTML = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false) continue;
    el.append(k.nodeType ? k : document.createTextNode(String(k)));
  }
  return el;
}

export const IC = {
  home: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  newpage: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M12 12v6M9 15h6"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  tasks: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="m8.5 12.5 2.5 2.5 4.5-5"/>',
  history: '<circle cx="6" cy="5" r="2.6"/><circle cx="6" cy="19" r="2.6"/><circle cx="18" cy="8" r="2.6"/><path d="M6 7.6v8.8"/><path d="M18 10.6c0 3.4-2.4 4.4-6 4.4-3 0-6 .2-6 1.4"/>',
  term: '<path d="m4 17 6-5-6-5M12 19h8"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  page: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 13h8M8 17h5"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/>',
  cmd: '<path d="m4 17 6-5-6-5M12 19h8"/>',
  all: '<path d="m12 2 10 6-10 6L2 8z"/><path d="m2 16 10 6 10-6"/><path d="m2 12 10 6 10-6"/>',
};
export function svg(name) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.innerHTML = IC[name];
  return s;
}

// Your own folder ('' for a guest or someone without one), and your own to-do page in it (the `todo` command, quick capture).
// People and their folders are listed in doc.js (HOMES).
export const myHome = () => (S.token && HOMES[S.user]) || '';
export const todoPage = () => (HOMES[S.user] ? HOMES[S.user] + '/todo' : 'todo');
// to-do pages: any page with "todo" in its name (history, important flag, drag to reorder)
export const isTodoSlug = (slug) => /todo/i.test(slug || '');
// Is the page on screen a to-do page? Its type is "to-do list", or (older pages) a plain note with "todo" in its name.
export function isTodoPage() {
  const l = S.doc?.lang || S.page?.meta?.l;
  return l === 'todo' || (isTodoSlug(S.slug) && (!l || l === 'md' || l === 'note'));
}
export const enc = (slug) => slug.split('/').map(encodeURIComponent).join('/');
export const isMd = (l) => !l || l === 'md' || l === 'markdown' || l === 'note' || l === 'todo';
// a column in the terminal: as wide as n digits, so rows line up in every font (the spaces are for copying the text)
export const pad = (s, n) => h('span', { class: 'col', style: `min-width:${n}ch` }, String(s).padEnd(n));
export const fmtSize = (n) => (n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB');
export function dur(s) {
  s = Math.round(s);
  if (s < 60) return s + 's';
  if (s < 3600) return Math.round(s / 60) + 'm';
  if (s < 86400) return Math.round(s / 3600) + 'h';
  if (s < 86400 * 60) return Math.round(s / 86400) + 'd';
  return Math.round(s / 86400 / 30) + 'mo';
}
export function ago(ms) {
  if (!ms) return '-';
  const s = (Date.now() - ms) / 1000;
  if (s < 0) return 'in ' + dur(-s);
  return s < 30 ? 'just now' : dur(s) + ' ago';
}
export const fmtDate = (ms) => (ms ? new Date(ms).toLocaleString() : '-');

export function normSlug(input) {
  let s = String(input || '').trim().toLowerCase().replace(/\s+/g, '-').replace(/\/{2,}/g, '/').replace(/^\/+|\/+$/g, '');
  if (!s || s.length > 100 || !/^[a-z0-9][a-z0-9._\-/]*$/.test(s)) return null;
  const segs = s.split('/');
  if (segs.some((x) => !x || x.startsWith('.'))) return null;
  if (['api', 'raw', 'i', 'assets', '_', 'shell.html', 'robots.txt', 'favicon.ico'].includes(segs[0])) return null;
  return s;
}
export function parseRef(ref) {
  ref = String(ref || '').replace(/^~\/?/, '') || 'index';
  const at = ref.lastIndexOf('@');
  let rev = null;
  if (at > 0) {
    const r = ref.slice(at + 1);
    if (!/^\d+$/.test(r)) return { slug: null, rev: null };
    rev = Number(r);
    ref = ref.slice(0, at);
  }
  return { slug: normSlug(ref), rev };
}
export const urlFor = (slug, rev = null) => '/' + (slug === 'index' && rev == null ? '' : enc(slug) + (rev != null ? '@' + rev : ''));
export const rawUrl = (slug = S.slug, rev = S.rev) => '/raw/' + enc(slug) + (rev != null ? '@' + rev : '');
export function randomSlug(n = 6) {
  const a = 'abcdefghijkmnpqrstuvwxyz23456789';
  return Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => a[b % a.length]).join('');
}
export const guestId = () => {
  let g = LS.get('gid');
  if (!g) LS.set('gid', (g = randomSlug(4)));
  return g;
};
export const canUpload = () => !!S.token || (S.slug === 'index' && S.guestUploadMB > 0);
export const uploadCap = () => (S.token ? S.maxUploadMB : S.guestUploadMB);

export async function api(path, { method = 'GET', json, body, headers = {} } = {}) {
  const hd = { ...headers };
  if (S.token) hd.authorization = 'Bearer ' + S.token;
  if (json !== undefined) {
    hd['content-type'] = 'application/json';
    body = JSON.stringify(json);
  }
  // this page's text may already be on its way (theme.js asked for it before the app loaded); good for one use
  const early = window.ebEarly?.path === path && method === 'GET' ? window.ebEarly.res : null;
  if (early) window.ebEarly = null;
  const r = (early && (await early.catch(() => null))) || (await fetch('/api/' + path, { method, headers: hd, body }));
  const ct = r.headers.get('content-type') || '';
  const data = ct.includes('json') ? await r.json().catch(() => null) : await r.text();
  if (!r.ok) {
    const e = new Error((data && data.error) || `${r.status} ${r.statusText}`);
    e.status = r.status;
    throw e;
  }
  return data;
}

export async function getPages(force = false) {
  if (!force && S.pages && Date.now() - S.pagesAt < 30000) return S.pages;
  try {
    const d = await api('pages');
    S.pages = d.pages;
    S.pagesAt = Date.now();
  } catch {
    S.pages = S.pages || [];
  }
  return S.pages;
}
export function touchPages(info) {
  if (!S.pages) return;
  S.pages = S.pages.filter((p) => p.slug !== info.slug);
  if (!info.deleted) S.pages.unshift(info);
}
export const infoFrom = (slug, m) => ({ slug, title: m.t || '', lang: m.l || 'md', vis: m.v, rev: m.r, updated: m.u, size: m.s, expires: m.x, burn: !!m.b, author: m.a || '' });

export async function copy(text, what = 'copied') {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const t = h('textarea', null, text);
    document.body.append(t);
    t.select();
    document.execCommand('copy');
    t.remove();
  }
  toast(what, 'ok');
}

export function toast(msg, type = '') {
  const t = h('div', { class: 'toast ' + type }, msg);
  $('.toasts').append(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 180); }, type === 'err' ? 5000 : 2600);
}

// Pages that need a login (common and private) you opened while logged in, kept on this device only so they still open with no connection
// (read as a fallback when the network fails, never for the instant view). Wiped when you log out.
export const PRIV = {
  get(slug) {
    try { return JSON.parse(LS.get('pdoc:' + slug, 'null')); } catch { return null; }
  },
  put(slug, page) {
    if (!S.token || !page || page.meta?.v === 'public' || page.meta?.b || (page.content || '').length > 300000) return;
    LS.set('pdoc:' + slug, JSON.stringify({ page, at: Date.now() }));
    let idx = [];
    try { idx = JSON.parse(LS.get('pdocs', '[]')) || []; } catch {}
    idx = [slug, ...idx.filter((s) => s !== slug)];
    for (const old of idx.slice(20)) LS.set('pdoc:' + old, null);
    LS.set('pdocs', JSON.stringify(idx.slice(0, 20)));
  },
  clear() {
    try { for (const s of JSON.parse(LS.get('pdocs', '[]')) || []) LS.set('pdoc:' + s, null); } catch {}
    LS.set('pdocs', null);
  },
};

// Local copy of each page you've opened, so navigating back is instant (the room then sends
// the live version). Only public pages are cached here; the rest need a login (PRIV above).
export const CACHE = {
  get(slug) {
    try {
      const d = JSON.parse(LS.get('doc:' + slug, 'null'));
      if (d && d.page?.meta?.v !== 'public') { LS.set('doc:' + slug, null); return null; } // a copy from before common pages needed a login
      return d;
    } catch { return null; }
  },
  put(slug, page) {
    if (!page || page.meta?.v !== 'public' || page.meta?.b || (page.content || '').length > 300000) return;
    LS.set('doc:' + slug, JSON.stringify({ page, at: Date.now() }));
    let idx = [];
    try { idx = JSON.parse(LS.get('docs', '[]')) || []; } catch {}
    idx = [slug, ...idx.filter((s) => s !== slug)];
    for (const old of idx.slice(40)) LS.set('doc:' + old, null);
    LS.set('docs', JSON.stringify(idx.slice(0, 40)));
  },
  drop(slug) { LS.set('doc:' + slug, null); },
};
