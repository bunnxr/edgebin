// edgebin UI — live note / code editor, command palette (ctrl+k) and terminal (`).
//
// Every current page is a live document: the browser keeps a WebSocket to the page's room
// (a Durable Object) and edits show up for everyone as they type, with presence.
//   * notes (lang "md"): a block editor with checklists, inline images and a right-click
//     format menu; stored as markdown
//   * code (any other lang): a highlighted editor; the rendered preview opens on demand

// doc.js is shared with the Worker; import it with the same ?v= so caches stay in step
const DOC = await import('./doc.js' + new URL(import.meta.url).search);

// ------------------------------------------------------------------ basics
const $ = (s, el = document) => el.querySelector(s);
const boot = (() => {
  try { return JSON.parse(document.getElementById('boot')?.textContent || '{}'); } catch { return {}; }
})();
const LS = {
  get(k, d = null) { try { const v = localStorage.getItem('eb.' + k); return v === null ? d : v; } catch { return d; } },
  set(k, v) { try { v === null ? localStorage.removeItem('eb.' + k) : localStorage.setItem('eb.' + k, v); } catch {} },
};

const S = {
  site: boot.site || 'bunnxr',
  hljsUrl: boot.hljs || '',
  maxUploadMB: boot.maxUploadMB || 25,
  guestUploadMB: boot.guestUploadMB ?? 12,
  defaultVis: boot.defaultVis || 'unlisted',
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
  wrap: LS.get('wrap') === '1',
};
let ED = null; // the mounted editor / viewer

function h(tag, attrs, ...kids) {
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

const IC = {
  home: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  newpage: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M12 12v6M9 15h6"/>',
  term: '<path d="m4 17 6-5-6-5M12 19h8"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/>',
  page: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 13h8M8 17h5"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/>',
  cmd: '<path d="m4 17 6-5-6-5M12 19h8"/>',
  all: '<path d="m12 2 10 6-10 6L2 8z"/><path d="m2 16 10 6 10-6"/><path d="m2 12 10 6 10-6"/>',
};
function svg(name) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.innerHTML = IC[name];
  return s;
}

const enc = (slug) => slug.split('/').map(encodeURIComponent).join('/');
const isMd = (l) => !l || l === 'md' || l === 'markdown' || l === 'note';
const fmtSize = (n) => (n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB');
function dur(s) {
  s = Math.round(s);
  if (s < 60) return s + 's';
  if (s < 3600) return Math.round(s / 60) + 'm';
  if (s < 86400) return Math.round(s / 3600) + 'h';
  if (s < 86400 * 60) return Math.round(s / 86400) + 'd';
  return Math.round(s / 86400 / 30) + 'mo';
}
function ago(ms) {
  if (!ms) return '—';
  const s = (Date.now() - ms) / 1000;
  if (s < 0) return 'in ' + dur(-s);
  return s < 30 ? 'just now' : dur(s) + ' ago';
}
const fmtDate = (ms) => (ms ? new Date(ms).toLocaleString() : '—');

function normSlug(input) {
  let s = String(input || '').trim().toLowerCase().replace(/\s+/g, '-').replace(/\/{2,}/g, '/').replace(/^\/+|\/+$/g, '');
  if (!s || s.length > 100 || !/^[a-z0-9][a-z0-9._\-/]*$/.test(s)) return null;
  const segs = s.split('/');
  if (segs.some((x) => !x || x.startsWith('.'))) return null;
  if (['api', 'raw', 'i', 'assets', '_', 'shell.html', 'robots.txt', 'favicon.ico'].includes(segs[0])) return null;
  return s;
}
function parseRef(ref) {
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
const urlFor = (slug, rev = null) => '/' + (slug === 'index' && rev == null ? '' : enc(slug) + (rev != null ? '@' + rev : ''));
const rawUrl = (slug = S.slug, rev = S.rev) => '/raw/' + enc(slug) + (rev != null ? '@' + rev : '');
function randomSlug(n = 6) {
  const a = 'abcdefghijkmnpqrstuvwxyz23456789';
  return Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => a[b % a.length]).join('');
}
const guestId = () => {
  let g = LS.get('gid');
  if (!g) LS.set('gid', (g = randomSlug(4)));
  return g;
};
const canUpload = () => !!S.token || (S.slug === 'index' && S.guestUploadMB > 0);
const uploadCap = () => (S.token ? S.maxUploadMB : S.guestUploadMB);

async function api(path, { method = 'GET', json, body, headers = {} } = {}) {
  const hd = { ...headers };
  if (S.token) hd.authorization = 'Bearer ' + S.token;
  if (json !== undefined) {
    hd['content-type'] = 'application/json';
    body = JSON.stringify(json);
  }
  const r = await fetch('/api/' + path, { method, headers: hd, body });
  const ct = r.headers.get('content-type') || '';
  const data = ct.includes('json') ? await r.json().catch(() => null) : await r.text();
  if (!r.ok) {
    const e = new Error((data && data.error) || `${r.status} ${r.statusText}`);
    e.status = r.status;
    throw e;
  }
  return data;
}

async function getPages(force = false) {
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
function touchPages(info) {
  if (!S.pages) return;
  S.pages = S.pages.filter((p) => p.slug !== info.slug);
  if (!info.deleted) S.pages.unshift(info);
}
const infoFrom = (slug, m) => ({ slug, title: m.t || '', lang: m.l || 'md', vis: m.v, rev: m.r, updated: m.u, size: m.s, expires: m.x, burn: !!m.b, author: m.a || '' });

async function copy(text, what = 'copied') {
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

function toast(msg, type = '') {
  const t = h('div', { class: 'toast ' + type }, msg);
  $('.toasts').append(t);
  setTimeout(() => t.remove(), type === 'err' ? 5000 : 2600);
}

// Local copy of each page you've opened, so navigating back is instant (the room then sends
// the live version). Private pages are never cached.
const CACHE = {
  get(slug) {
    try { return JSON.parse(LS.get('doc:' + slug, 'null')); } catch { return null; }
  },
  put(slug, page) {
    if (!page || page.meta?.v === 'private' || page.meta?.b || (page.content || '').length > 300000) return;
    LS.set('doc:' + slug, JSON.stringify({ page, at: Date.now() }));
    let idx = [];
    try { idx = JSON.parse(LS.get('docs', '[]')) || []; } catch {}
    idx = [slug, ...idx.filter((s) => s !== slug)];
    for (const old of idx.slice(40)) LS.set('doc:' + old, null);
    LS.set('docs', JSON.stringify(idx.slice(0, 40)));
  },
  drop(slug) { LS.set('doc:' + slug, null); },
};

// ------------------------------------------------------------------ languages & highlighting
let hljsP = null;
function loadHljs() {
  if (window.hljs) return Promise.resolve(window.hljs);
  if (!S.hljsUrl) return Promise.resolve(null);
  return (hljsP ||= new Promise((res) => {
    const s = h('script', { src: S.hljsUrl, async: true, crossorigin: 'anonymous' });
    s.onload = () => res(window.hljs || null);
    s.onerror = () => res(null);
    document.head.append(s);
  }));
}
const HL_ALIAS = { md: 'markdown', sh: 'bash', zsh: 'bash', py: 'python', js: 'javascript', ts: 'typescript', rs: 'rust', rb: 'ruby', yml: 'yaml', ps1: 'powershell', kt: 'kotlin', toml: 'ini', conf: 'nginx', 'c++': 'cpp', 'c#': 'csharp', cs: 'csharp', svg: 'xml', note: 'markdown' };
const FROM_HL = { python: 'py', javascript: 'js', typescript: 'ts', bash: 'sh', shell: 'sh', csharp: 'cs', plaintext: 'text', 'php-template': 'php', 'python-repl': 'py' };
const hlName = (l) => (['text', 'txt', 'plain', 'csv', ''].includes(l || '') ? null : HL_ALIAS[l] || l);

const LANG_OPTS = [
  ['md', 'note'], ['detect', '⟲ detect language'], ['text', 'plain text'], ['markdown', 'markdown'],
  ['sh', 'shell'], ['js', 'javascript'], ['ts', 'typescript'], ['py', 'python'], ['go', 'go'], ['rust', 'rust'],
  ['json', 'json'], ['yaml', 'yaml'], ['toml', 'toml'], ['ini', 'ini'], ['html', 'html'], ['css', 'css'], ['scss', 'scss'],
  ['sql', 'sql'], ['c', 'c'], ['cpp', 'c++'], ['cs', 'c#'], ['java', 'java'], ['kotlin', 'kotlin'], ['swift', 'swift'],
  ['php', 'php'], ['ruby', 'ruby'], ['lua', 'lua'], ['perl', 'perl'], ['r', 'r'], ['graphql', 'graphql'], ['xml', 'xml'],
  ['svg', 'svg'], ['dockerfile', 'dockerfile'], ['nginx', 'nginx'], ['makefile', 'makefile'], ['diff', 'diff'],
  ['powershell', 'powershell'], ['csv', 'csv'],
];
const langLabel = (l) => (LANG_OPTS.find(([v]) => v === l)?.[1] || l || 'note').replace(/^⟲ /, '');

// Guess the language of some text: cheap signatures first, then highlight.js's auto-detection.
async function detectLang(text, minRelevance = 6) {
  const t = String(text || '').trim();
  if (!t) return null;
  const first = t.split('\n', 1)[0];
  if (/^#!.*\b(bash|sh|zsh)\b/.test(first)) return 'sh';
  if (/^#!.*python/.test(first)) return 'py';
  if (/^#!.*node/.test(first)) return 'js';
  if (/^<\?php/.test(t)) return 'php';
  if (/^<!doctype html|^<html[\s>]/i.test(t)) return 'html';
  if (/^<svg[\s>]/i.test(t)) return 'svg';
  if (/^<\?xml/.test(t)) return /<svg[\s>]/.test(t) ? 'svg' : 'xml';
  if (/^[[{]/.test(t)) { try { JSON.parse(t); return 'json'; } catch {} }
  if (/^FROM\s+\S+/im.test(t) && /^(RUN|CMD|COPY|ENTRYPOINT|WORKDIR)\s/m.test(t)) return 'dockerfile';
  if (/^(diff --git |--- \S|@@ -\d)/m.test(t) && /^[+-]/m.test(t)) return 'diff';
  const sig = signatureLang(t);
  if (sig) return sig;
  const hl = await loadHljs();
  if (!hl) return null;
  const subset = [...new Set(LANG_OPTS.map(([v]) => hlName(v)).filter(Boolean))].filter((l) => hl.getLanguage(l));
  const r = hl.highlightAuto(t.slice(0, 30000), subset);
  // highlight.js alone is easily fooled on short snippets: insist on a clear winner
  if (!r.language || r.relevance < minRelevance || (r.secondBest && r.relevance - r.secondBest.relevance < 3)) return 'text';
  return FROM_HL[r.language] || r.language;
}

// Weighted tell-tale patterns for common languages; the best score wins if it's convincing.
const SIGS = {
  py: [[/^\s*def \w+\(.*\):\s*$/m, 4], [/^\s*(from \w[\w.]* )?import \w/m, 2], [/^\s*class \w+(\(.*\))?:\s*$/m, 3], [/\bself\./, 2], [/^if __name__ == ['"]__main__['"]:/m, 5], [/\bprint\(/, 1], [/^\s*(elif|except|with) .*:\s*$/m, 3], [/\bf"[^"]*\{/, 2], [/:\s*$\n\s{2,}\S/m, 1]],
  js: [[/\b(const|let) \w+\s*=/, 2], [/=>\s*[{(\w]/, 2], [/\bfunction\s*\w*\s*\(/, 2], [/\bconsole\.\w+\(/, 3], [/\brequire\(['"]/, 3], [/\b(module\.exports|export (default|const|function))\b/, 3], [/\bdocument\.|window\./, 2], [/;\s*$/m, 1]],
  ts: [[/:\s*(string|number|boolean|void|any|unknown)\b/, 3], [/\binterface \w+\s*\{/, 4], [/\btype \w+\s*=/, 3], [/<\w+>\(/, 1], [/\b(public|private|readonly) \w+:/, 2]],
  go: [[/^package \w+/m, 5], [/\bfunc (\(\w+ \*?\w+\) )?\w+\(/, 4], [/:=/, 2], [/\bfmt\.\w+\(/, 3], [/^import \(/m, 3]],
  rust: [[/\bfn \w+\(/, 3], [/\blet mut\b/, 4], [/\b(impl|pub fn|use std::)\b/, 3], [/\w+!\(/, 2], [/->\s*\w+/, 1], [/::\w+/, 1]],
  c: [[/^#include\s*[<"]/m, 4], [/\bint main\s*\(/, 3], [/\bprintf\s*\(/, 2], [/\b(malloc|sizeof)\b/, 2]],
  cpp: [[/^#include\s*<(iostream|vector|string|map)>/m, 5], [/\bstd::/, 4], [/\bcout\s*<</, 3], [/\btemplate\s*</, 3]],
  java: [[/\bpublic (static )?(class|void|interface)\b/, 4], [/\bSystem\.out\.print/, 5], [/\b(private|protected) \w+ \w+;/, 2], [/^import java\./m, 5]],
  cs: [[/^using System/m, 5], [/\bnamespace \w+/, 3], [/\bConsole\.Write/, 5], [/\bpublic (async )?(Task|void|string|int)\b/, 2]],
  php: [[/\$\w+\s*=/, 2], [/\bfunction \w+\(\$/, 3], [/\becho\b/, 1], [/->\w+\(/, 1]],
  ruby: [[/^\s*def \w+[^:]*$/m, 2], [/^\s*end\s*$/m, 3], [/\bputs\b/, 3], [/\bdo \|\w+\|/, 4], [/^require ['"]/m, 3], [/@\w+\s*=/, 1]],
  sh: [[/^\s*(sudo |apt(-get)? |brew |npm |npx |pip |git |cd |ls |echo |export |curl |docker |kubectl |systemctl |chmod |mkdir )/m, 3], [/^\s*(fi|done|esac)\s*$/m, 4], [/\$\{?\w+\}?/, 1], [/^\s*if \[\[? /m, 4], [/\s&&\s|\s\|\s/, 1], [/^\$ /m, 3]],
  powershell: [[/\b(Get|Set|New|Remove|Write)-\w+/, 5], [/\$\w+\s*=\s*/, 1], [/-\w+ \$\w+/, 1]],
  sql: [[/\bSELECT\b[\s\S]+\bFROM\b/, 5], [/^\s*select\s+[\w*.,\s]+\s+from\s+\w+/im, 4], [/\b(INSERT INTO|UPDATE \w+ SET|CREATE TABLE|DELETE FROM)\b/i, 5], [/\bWHERE\b/, 1], [/\b(JOIN|GROUP BY|ORDER BY)\b/, 2]],
  css: [[/^\s*[.#]?[\w-]+(\s*[,>+~]?\s*[.#]?[\w-]+)*\s*\{\s*$/m, 2], [/^\s*[\w-]+\s*:\s*[^;{}]+;\s*$/m, 2], [/@media|@import|!important/, 3]],
  yaml: [[/^[\w-]+:\s*$/m, 2], [/^\s+[\w-]+:\s+\S/m, 1], [/^\s*-\s+[\w-]+:\s/m, 3], [/^---\s*$/m, 1]],
  html: [[/<\/?(div|span|p|a|body|head|script|style|ul|li|table)\b[^>]*>/i, 4]],
  lua: [[/\blocal \w+\s*=/, 3], [/\bfunction \w+[.:]\w+\(/, 3], [/^\s*end\s*$/m, 1], [/\bthen\b/, 2]],
  kotlin: [[/\bfun \w+\(/, 4], [/\bval \w+\s*[:=]/, 3], [/\bprintln\(/, 1]],
  swift: [[/\bfunc \w+\(/, 2], [/\bvar \w+\s*:\s*\w+/, 2], [/\bguard let\b|\bif let\b/, 4], [/^import (Foundation|SwiftUI|UIKit)/m, 5]],
  nginx: [[/\b(server|location)\s+[^{]*\{/, 3], [/\b(listen|server_name|proxy_pass|root)\s+[^;]+;/, 4]],
  ini: [[/^\[[\w .-]+\]\s*$/m, 3], [/^\w[\w.-]*\s*=\s*.+$/m, 1]],
};
function signatureLang(t) {
  const sample = t.slice(0, 20000);
  if (sample.split('\n').length < 2 && sample.length < 40) return null;
  let best = null;
  let bestScore = 0;
  let second = 0;
  for (const [lang, pats] of Object.entries(SIGS)) {
    let s = 0;
    for (const [re, w] of pats) if (re.test(sample)) s += w;
    if (s > bestScore) { second = bestScore; bestScore = s; best = lang; }
    else if (s > second) second = s;
  }
  // a few languages are supersets of others
  if (best === 'js' && (SIGS.ts.some(([re]) => re.test(sample)))) best = 'ts';
  if (best === 'c' && /\bstd::|#include\s*<(iostream|vector|string)>/.test(sample)) best = 'cpp';
  return bestScore >= 5 && bestScore - second >= 2 ? best : null;
}

function splitHtmlLines(html) {
  const out = [];
  const stack = [];
  let cur = '';
  const re = /(<span[^>]*>)|(<\/span>)|(\n)|([^<\n]+)/g;
  let m;
  while ((m = re.exec(html))) {
    if (m[1]) { stack.push(m[1]); cur += m[1]; }
    else if (m[2]) { stack.pop(); cur += m[2]; }
    else if (m[3]) { out.push(cur + '</span>'.repeat(stack.length)); cur = stack.join(''); }
    else cur += m[4];
  }
  out.push(cur);
  return out;
}

// ------------------------------------------------------------------ layout
const app = $('#app');
const view = h('main', { id: 'view' });
const status = h('footer', { class: 'status' });
const brand = h('a', { class: 'brand', href: '/', onclick: (e) => { if (e.ctrlKey || e.metaKey) return; e.preventDefault(); go('index'); } }, S.site);
const userBtn = h('button', { class: 'ib user', title: 'login / whoami', onclick: () => { TERM.open(); TERM.run(S.token ? 'whoami' : 'login'); } }, svg('user'));
const top = h('header', { class: 'top' },
  brand,
  h('nav', { class: 'icons' },
    h('button', { class: 'ib', title: 'home (g)', onclick: () => go('index') }, svg('home')),
    h('button', { class: 'ib', title: 'open page (ctrl+k)', onclick: () => PAL.open('pages') }, svg('search')),
    h('button', { class: 'ib', title: 'new page (n)', onclick: () => PAL.open('new') }, svg('newpage')),
    h('button', { class: 'ib', title: 'terminal (`)', onclick: () => TERM.toggle() }, svg('term')),
    h('button', { class: 'ib', title: 'edit (e)', onclick: () => startEdit() }, svg('edit')),
    userBtn,
  ),
);
const filePick = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true });
filePick.addEventListener('change', () => { uploadFiles([...filePick.files]); filePick.value = ''; });
app.append(top, view, status, h('div', { class: 'toasts' }), filePick);

// The main page always shows the site name; other pages show their own name.
function pageName() {
  return S.page?.meta?.t || S.slug;
}
function updateBrand() {
  const home = S.slug === 'index' && S.rev == null;
  brand.textContent = home ? S.site : pageName() + (S.rev != null ? '@' + S.rev : '');
  brand.title = home ? 'home' : `~/${S.slug} · ${S.site}`;
  document.title = home ? S.site : `${pageName()} · ${S.site}`;
}

// ------------------------------------------------------------------ navigation
async function go(ref, { push = true, hash = '' } = {}) {
  const { slug, rev } = parseRef(ref);
  if (!slug) return toast('invalid page name: ' + ref, 'err');
  closeOverlays();
  Object.assign(S, { slug, rev, page: null, doc: null, notFound: false, needAuth: false, burnGate: false, burned: false, invalid: false, loading: true });
  if (push) history.pushState(null, '', urlFor(slug, rev) + hash);
  const cached = rev == null ? CACHE.get(slug) : null;
  if (cached?.page) { S.page = cached.page; S.loading = false; }
  render(); // instant from the local copy when there is one
  window.scrollTo(0, 0);
  LIVE.connect(rev == null ? slug : null);
  await loadPage();
  S.loading = false;
  if (S.slug !== slug || S.rev !== rev) return;
  if (!S.doc) render(); // the room's welcome may have arrived first; it wins
  else updateHead();
  if (S.page?.meta?.b || S.needAuth) LIVE.connect(null);
  if (hash) applyHash(true);
}

async function loadPage({ reveal = false } = {}) {
  const slug = S.slug;
  const rev = S.rev;
  try {
    // burn-after-read pages are only fetched when the reader asks (or when you're the owner)
    if (S.burnGate && !reveal && !S.token) return;
    const d = await api('pages/' + enc(slug) + (rev != null ? '@' + rev : ''));
    if (S.slug !== slug || S.rev !== rev) return;
    if (S.doc && d.current) {
      S.page = { ...(S.page || {}), slug, meta: S.page?.meta || d.meta, current: true };
    } else S.page = { slug: d.slug, content: d.content, meta: d.meta, current: d.current };
    if (S.page.meta.b && !S.token) S.burned = true;
    S.needAuth = S.burnGate = S.notFound = false;
    if (d.current && !d.meta.b) CACHE.put(slug, { slug, content: d.content, meta: d.meta, current: true });
  } catch (e) {
    if (S.slug !== slug) return;
    if (e.status === 404) {
      if (!S.doc) { S.notFound = true; S.page = null; }
      S.needAuth = false;
      S.burnGate = false;
      CACHE.drop(slug);
    } else toast(e.message, 'err');
  }
}

window.addEventListener('popstate', () => {
  const ref = decodeURIComponent(location.pathname.slice(1)) || 'index';
  go(ref, { push: false, hash: location.hash });
});

// ------------------------------------------------------------------ live connection
const LIVE = (() => {
  const st = { ready: false, edit: false, me: null, peers: [], v: 0, epoch: null, pending: [], inflight: false, queue: [], had: false, status: 'off' };
  let ws = null;
  let slug = null;
  let retry = 0;
  let rT = 0;
  let pingT = 0;
  let curT = 0;
  let lastCur = null;
  let lastSeen = 0;

  function connect(s) {
    disconnect();
    slug = s;
    Object.assign(st, { ready: false, edit: false, peers: [], pending: [], inflight: false, queue: [], had: false, epoch: null, v: 0 });
    if (!s || !S.liveOn) { st.status = 'off'; updateStatus(); return; }
    open();
  }
  function disconnect() {
    clearTimeout(rT);
    clearInterval(pingT);
    if (ws) {
      const w = ws;
      ws = null;
      try { w.close(1000, 'bye'); } catch {}
    }
    st.ready = false;
  }
  function reconnect() {
    const s = slug;
    disconnect();
    slug = s;
    if (s) open();
  }
  function open() {
    clearTimeout(rT);
    st.status = st.had ? 'offline' : 'connecting';
    st.ready = false;
    updateStatus();
    const sock = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/api/live/' + enc(slug));
    ws = sock;
    sock.onopen = () => { if (ws === sock) sock.send(JSON.stringify({ t: 'hello', token: S.token || '', gid: guestId() })); };
    sock.onmessage = (e) => {
      if (ws !== sock) return;
      lastSeen = Date.now();
      if (e.data === 'pong') return;
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      onMsg(m);
    };
    sock.onclose = (e) => {
      if (ws !== sock) return;
      ws = null;
      st.ready = false;
      clearInterval(pingT);
      if (e.code === 4003) {
        st.status = 'off';
        if (!S.token) { S.needAuth = true; S.page = null; S.doc = null; render(); }
        return;
      }
      if (e.code === 4004) { st.status = 'off'; updateStatus(); return; }
      st.status = 'offline';
      updateStatus();
      rT = setTimeout(open, Math.min(10000, 400 * 2 ** retry++));
    };
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && slug && !ws) { retry = 0; open(); }
  });
  window.addEventListener('online', () => { if (slug && !ws) { retry = 0; open(); } });

  function send(m) {
    if (ws && ws.readyState === 1 && st.ready) { ws.send(JSON.stringify(m)); return true; }
    return false;
  }

  function onMsg(m) {
    switch (m.t) {
      case 'welcome':
        retry = 0;
        st.ready = true;
        st.status = 'live';
        st.me = m.you;
        st.edit = !!m.you.edit;
        st.peers = m.peers || [];
        clearInterval(pingT);
        lastSeen = Date.now();
        // heartbeat: a connection that silently died (sleep, network switch) is replaced
        pingT = setInterval(() => {
          if (!ws || ws.readyState !== 1) return;
          if (Date.now() - lastSeen > 50000) {
            const dead = ws;
            dead.onclose({ code: 1006 });
            try { dead.close(); } catch {}
            return;
          }
          ws.send('ping');
        }, 20000);
        if (S.token && !m.you.user) logoutLocal('saved token was rejected — logged out');
        adopt(m, true);
        break;
      case 'snap':
        adopt(m, false);
        break;
      case 'resync':
        st.pending = [];
        st.inflight = false;
        adopt(m, false);
        break;
      case 'ack':
        st.pending.shift();
        st.inflight = false;
        st.v = m.v;
        pump();
        break;
      case 'op': {
        let r = m.o;
        for (let k = 0; k < st.pending.length; k++) {
          const r0 = r;
          r = DOC.xform(r0, st.pending[k], true);
          st.pending[k] = DOC.xform(st.pending[k], r0, false);
        }
        st.v = m.v;
        if (S.doc?.kind === 'code') {
          S.doc.text = DOC.applyOp(S.doc.text, r);
          ED?.remoteOp?.(r);
          movePeers([r]);
          changedSoon();
        }
        break;
      }
      case 'bset':
      case 'bdel':
        if (S.doc?.kind === 'note') {
          if (ED?.remote) ED.remote(m);
          else applyBlockMsg(S.doc.blocks, m);
          changedSoon();
        }
        break;
      case 'peers':
        st.peers = m.peers || [];
        showPeers();
        updateStatus();
        break;
      case 'cur': {
        const p = st.peers.find((x) => x.cid === m.cid);
        if (p) { p.cur = m.cur; ED?.showPeers?.(); }
        break;
      }
      case 'saved':
        onSaved(m);
        break;
      case 'gone': {
        const msg = m.reason === 'moved' && m.to ? `this page moved to ~/${m.to}` : `~/${S.slug} was ${m.reason}`;
        toast(msg);
        setTimeout(() => go(m.to || S.slug, { push: !!m.to }), 30);
        break;
      }
      case 'err':
        toast(m.msg, 'err');
        break;
    }
  }

  // A full document from the room. On a reconnect, edits made while offline are replayed.
  function adopt(m, welcome) {
    const doc = m.doc;
    const local = S.doc;
    // keystrokes still waiting in the editor's debounce go out now, and stay on screen
    const flushed = ED?.flushAll?.() || [];
    if (!welcome && doc.kind === 'note') for (const f of flushed) applyBlockMsg(doc.blocks, f);
    if (welcome && st.had && local && !local.local) {
      if (doc.kind === 'code' && local.kind === 'code' && local.text !== doc.text && st.pending.length) {
        st.pending = DOC.diffOps(doc.text, local.text);
        st.inflight = false;
        doc.text = local.text;
      } else if (doc.kind === 'note' && local.kind === 'note' && st.queue.length) {
        if (doc.epoch === st.epoch) {
          for (const q of st.queue) applyBlockMsg(doc.blocks, q);
        } else {
          doc.blocks = local.blocks;
          st.queue = [{ t: 'replace', blocks: local.blocks.map(cleanBlock) }];
        }
      }
    }
    st.v = doc.v;
    st.epoch = doc.epoch;
    st.had = true;
    const sel = ED?.saveSel?.();
    S.doc = doc;
    S.loading = false;
    if (m.exists) {
      S.page = { slug: S.slug, content: null, meta: m.meta || S.page?.meta || {}, current: true };
      S.notFound = false;
    } else {
      S.page = null;
      S.notFound = true;
    }
    render();
    if (sel) ED?.restoreSel?.(sel);
    // replay offline edits
    if (st.queue.length) {
      const q = st.queue;
      st.queue = [];
      for (const msg of q) send(msg);
    }
    pump();
    changedSoon();
  }

  // ---- code: OT client (one op in flight; the rest wait, transformed as remote ops arrive)
  function localOps(ops) {
    for (const o of ops) {
      const last = st.pending[st.pending.length - 1];
      const merged = last && !(st.inflight && st.pending.length === 1) ? DOC.compose(last, o) : null;
      if (merged) st.pending[st.pending.length - 1] = merged;
      else st.pending.push(o);
    }
    pump();
  }
  function pump() {
    if (st.inflight || !st.pending.length || !st.ready || S.doc?.kind !== 'code') return;
    if (send({ t: 'op', v: st.v, o: st.pending[0] })) st.inflight = true;
  }

  // ---- notes: per-block upserts; queued while offline
  const cleanBlock = (b) => {
    const o = { ...b };
    delete o._up;
    delete o._local;
    return o;
  };
  function sendBlock(b, after) {
    if (b._up) return null;
    delete b._local;
    const m = { t: 'bset', b: cleanBlock(b), after: after || null };
    if (!send(m)) st.queue.push(m);
    return m;
  }
  function sendDel(id) {
    const m = { t: 'bdel', id };
    if (!send(m)) st.queue.push(m);
  }

  function cursor(cur) {
    const key = JSON.stringify(cur);
    if (key === lastCur) return;
    lastCur = key;
    clearTimeout(curT);
    curT = setTimeout(() => send({ t: 'cur', cur }), 120);
  }
  function save() {
    if (!send({ t: 'save' })) toast('offline — your edits will save when the connection is back', 'err');
  }
  function setLang(lang) {
    if (!send({ t: 'lang', lang })) toast('offline — try again in a moment', 'err');
  }
  const unsent = () => st.pending.length > 0 || st.queue.length > 0;

  return { st, connect, reconnect, send, localOps, sendBlock, sendDel, cursor, save, setLang, unsent };
})();

function applyBlockMsg(blocks, m) {
  if (m.t === 'bdel') {
    const i = blocks.findIndex((b) => b.id === m.id);
    if (i >= 0) blocks.splice(i, 1);
  } else if (m.t === 'bset') {
    const i = blocks.findIndex((b) => b.id === m.b.id);
    if (i >= 0) blocks[i] = m.b;
    else {
      const a = m.after ? blocks.findIndex((b) => b.id === m.after) : -1;
      if (m.after && a < 0) blocks.push(m.b);
      else blocks.splice(a + 1, 0, m.b);
    }
  }
}

function onSaved(m) {
  if (S.page) S.page.meta = m.meta;
  else S.page = { slug: S.slug, content: null, meta: m.meta, current: true };
  S.notFound = false;
  touchPages(infoFrom(S.slug, m.meta));
  if (m.checkpoint) toast(m.unchanged ? `no changes since rev ${m.meta.r}` : `saved ~/${S.slug} · rev ${m.meta.r}`, 'ok');
  updateHead();
  updateStatus();
  updateBrand();
  changedSoon();
}

function movePeers(ops) {
  for (const p of LIVE.st.peers) {
    if (!p.cur || p.cur.p == null) continue;
    for (const o of ops) { p.cur.p = DOC.xpos(p.cur.p, o); p.cur.e = DOC.xpos(p.cur.e ?? p.cur.p, o); }
  }
  ED?.showPeers?.();
}

const canEdit = () => LIVE.st.ready && LIVE.st.edit && !!S.doc && !S.doc.local && S.rev == null && !S.burned;
const currentText = () => (S.doc ? (S.doc.kind === 'note' ? DOC.serializeNote(S.doc.blocks) : S.doc.text) : S.page?.content || '');

let cacheT = 0;
function changedSoon() {
  clearTimeout(cacheT);
  cacheT = setTimeout(() => {
    if (S.rev != null || !S.page?.meta) return;
    CACHE.put(S.slug, { slug: S.slug, content: currentText(), meta: { ...S.page.meta, l: S.doc?.lang || S.page.meta.l }, current: true });
  }, 1200);
}

// ------------------------------------------------------------------ rendering
let headEl = null;

function render() {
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
function localDoc() {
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

function notFoundEl() {
  const isIndex = S.slug === 'index';
  return h('div', { class: 'empty' },
    h('div', { class: 'big' }, `~/${S.slug}: no such page`),
    S.token
      ? h('div', null, kbd('ctrl+k'), ' to open another page · ', kbd('`'), ' terminal')
      : h('div', null, isIndex ? 'connecting…' : ['this page is empty. ', kbd('`'), ' then ', h('span', { class: 'prompt' }, 'login'), ' to create it · ', kbd('ctrl+k'), ' to search pages']),
    h('div', { style: 'margin-top:14px' }, h('span', { class: 'prompt' }, '$ '), h('span', { class: 'cursor' })));
}

function crumbs(slug) {
  const segs = slug.split('/');
  const out = [h('span', { class: 'tilde' }, '~')];
  segs.forEach((seg, i) => {
    const path = segs.slice(0, i + 1).join('/');
    out.push(h('span', { class: 'sep' }, '/'), h('a', { href: urlFor(path), onclick: (e) => { if (e.ctrlKey || e.metaKey) return; e.preventDefault(); go(path); } }, seg));
  });
  return h('div', { class: 'crumbs' }, out);
}

function langControl(lang) {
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

function peersEl() {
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
function showPeers() {
  const old = headEl?.querySelector('.peers');
  const n = peersEl();
  if (old && n) old.replaceWith(n);
  else if (old) old.remove();
  else if (n && headEl) headEl.querySelector('.meta')?.after(n);
  ED?.showPeers?.();
}

function pageHead() {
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
function updateHead() {
  if (!headEl || !headEl.isConnected) return;
  const n = pageHead();
  headEl.replaceWith(n);
  headEl = n;
}

const kbd = (k) => h('kbd', null, k);
const banner = (cls, ...kids) => h('div', { class: 'banner ' + cls }, ...kids);
const linkBtn = (label, fn) => h('button', { onclick: fn }, label);

function renderMd(src) {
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

function renderCode(src, lang) {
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

function applyHash(scroll) {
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

// ------------------------------------------------------------------ caret helpers
const PLAIN = (() => {
  const d = document.createElement('div');
  try { d.contentEditable = 'plaintext-only'; } catch { return 'true'; }
  return d.contentEditable === 'plaintext-only' ? 'plaintext-only' : 'true';
})();
function caretOffset(root) {
  const sel = getSelection();
  if (!sel.rangeCount) return 0;
  const r = sel.getRangeAt(0);
  if (!root.contains(r.startContainer)) return 0;
  const pre = document.createRange();
  pre.selectNodeContents(root);
  pre.setEnd(r.startContainer, r.startOffset);
  return pre.toString().length;
}
function setCaret(root, off) {
  const sel = getSelection();
  const r = document.createRange();
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let left = off;
  let n;
  while ((n = w.nextNode())) {
    if (left <= n.length) {
      r.setStart(n, left);
      r.collapse(true);
      sel.removeAllRanges();
      sel.addRange(r);
      return;
    }
    left -= n.length;
  }
  r.selectNodeContents(root);
  r.collapse(off <= 0);
  sel.removeAllRanges();
  sel.addRange(r);
}
const collapsed = () => { const s = getSelection(); return s.rangeCount > 0 && s.isCollapsed; };
const atStart = (root) => collapsed() && caretOffset(root) === 0;
const atEnd = (root) => collapsed() && caretOffset(root) >= root.textContent.length;
function caretRect() {
  const sel = getSelection();
  if (!sel.rangeCount) return null;
  const r = sel.getRangeAt(0).cloneRange();
  r.collapse(true);
  return r.getClientRects()[0] || null;
}
function lineHeight(el) {
  const v = parseFloat(getComputedStyle(el).lineHeight);
  return Number.isFinite(v) ? v : 24;
}
function onFirstLine(el) {
  const rc = caretRect();
  if (!rc) return true;
  return rc.top - el.getBoundingClientRect().top < lineHeight(el) * 0.8;
}
function onLastLine(el) {
  const rc = caretRect();
  if (!rc) return true;
  return el.getBoundingClientRect().bottom - rc.bottom < lineHeight(el) * 0.8;
}
function insertText(el, text) {
  el.focus();
  if (document.execCommand('insertText', false, text)) return; // keeps undo, fires input
  if (el.setRangeText) {
    el.setRangeText(text, el.selectionStart, el.selectionEnd, 'end');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }
}
const safeSrc = (u) => (/^(https?:\/\/|\/(?!\/)|blob:)/i.test(String(u || '')) ? u : '');

// DOM (inside a note block) -> inline markdown. Only the formatting the menu can make is kept.
function codeSpan(t) {
  if (!t) return '';
  const ticks = (t.match(/`+/g) || []).reduce((a, r) => Math.max(a, r.length), 0);
  const f = '`'.repeat(ticks + 1);
  const pad = t.startsWith('`') || t.endsWith('`') ? ' ' : '';
  return f + pad + t + pad + f;
}
const wrapMark = (s, mk) => {
  const m = s.match(/^(\s*)([\s\S]*?)(\s*)$/);
  return m[2] ? m[1] + mk + m[2] + mk + m[3] : s;
};
function toInline(node) {
  let out = '';
  for (const n of node.childNodes) {
    if (n.nodeType === 3) {
      out += DOC.escInline(n.nodeValue.replace(/ /g, ' ').replace(/​/g, ''));
      continue;
    }
    if (n.nodeType !== 1 || n.classList.contains('peer-tag')) continue;
    const tag = n.tagName;
    if (tag === 'BR') { out += '\n'; continue; }
    if (tag === 'IMG') {
      const src = safeSrc(n.getAttribute('src'));
      if (src && !src.startsWith('blob:')) out += `![${(n.getAttribute('alt') || '').replace(/[[\]]/g, '')}](${src})`;
      continue;
    }
    if (tag === 'CODE') { out += codeSpan(n.textContent); continue; }
    if (tag === 'A') {
      const href = n.getAttribute('href') || '';
      if (n.dataset.wiki) out += n.textContent === n.dataset.wiki ? `[[${n.dataset.wiki}]]` : `[[${n.dataset.wiki}|${n.textContent}]]`;
      else if (n.textContent === href) out += href;
      else {
        const label = toInline(n);
        out += label ? `[${label}](${href.replace(/[\s()]/g, encodeURIComponent)})` : '';
      }
      continue;
    }
    let inner = toInline(n);
    if (tag === 'DIV' || tag === 'P') {
      out += (out && !out.endsWith('\n') ? '\n' : '') + inner;
      continue;
    }
    const st = n.style || {};
    const deco = (st.textDecorationLine || st.textDecoration || '') + '';
    if (tag === 'B' || tag === 'STRONG' || /^(bold|[6-9]00)$/.test(st.fontWeight)) inner = wrapMark(inner, '**');
    if (tag === 'I' || tag === 'EM' || st.fontStyle === 'italic') inner = wrapMark(inner, '_');
    if (tag === 'U' || /underline/.test(deco)) inner = wrapMark(inner, '++');
    if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL' || /line-through/.test(deco)) inner = wrapMark(inner, '~~');
    if (tag === 'MARK') inner = wrapMark(inner, '==');
    out += inner;
  }
  return out;
}
const inlineHtml = (x) => (window.MD ? MD.inline(x || '') : MD.esc(x || ''));
const preText = (pre) => (pre.querySelector('br,div') ? pre.innerText : pre.textContent);

// ------------------------------------------------------------------ note editor
// block types offered when you right-click a line without selecting text
const NOTE_TOOLS = [
  ['p', 'Text'], ['todo', 'Checklist'], ['li', 'Bullet list'], ['ol', 'Numbered list'], ['h1', 'Heading'],
  ['h2', 'Subheading'], ['quote', 'Quote'], ['code', 'Code block'], ['hr', 'Divider'], ['img', 'Image'],
];
const LISTY = new Set(['li', 'ol', 'todo']);

function mountNote(doc, editable) {
  const blocks = doc.blocks;
  const byId = new Map(blocks.map((b) => [b.id, b]));
  const els = new Map();
  const timers = new Map();
  let lastFocus = null;
  let pickAt = null;

  const list = h('div', { class: 'blocks' });
  const root = h('div', { class: 'note' + (editable ? ' editable' : '') });
  root.append(list);

  const idx = (id) => blocks.findIndex((b) => b.id === id);
  const prevId = (id) => { const i = idx(id); return i > 0 ? blocks[i - 1].id : null; };
  const nextOf = (id) => blocks[idx(id) + 1] || null;
  const prevOf = (id) => blocks[idx(id) - 1] || null;
  const txtOf = (el) => el?.querySelector(':scope > .txt, :scope > pre.txt');

  function textEl(b) {
    const d = h('div', { class: 'txt', contenteditable: editable ? 'true' : 'false', spellcheck: editable ? 'true' : 'false' });
    d.innerHTML = inlineHtml(b.x);
    d.classList.toggle('empty', !d.textContent);
    return d;
  }
  function make(b) {
    const el = h('div', { class: `blk t-${b.t}${b.c ? ' done' : ''}${b._up ? ' uploading' : ''}`, 'data-id': b.id });
    if (b.n) el.style.setProperty('--ind', b.n);
    switch (b.t) {
      case 'todo': {
        const cb = h('input', { type: 'checkbox', tabindex: '-1', 'aria-label': 'done' });
        cb.checked = !!b.c;
        cb.disabled = !editable;
        el.append(cb, textEl(b));
        break;
      }
      case 'li': el.append(h('span', { class: 'bul', 'aria-hidden': 'true' }), textEl(b)); break;
      case 'ol': el.append(h('span', { class: 'num', 'aria-hidden': 'true' }), textEl(b)); break;
      case 'code': {
        const pre = h('pre', { class: 'txt code', contenteditable: editable ? PLAIN : 'false', spellcheck: 'false' });
        pre.textContent = b.x || '';
        el.append(pre, h('span', { class: 'lang-tag' }, b.l || ''),
          h('button', { class: 'copybtn', tabindex: '-1', onclick: () => copy(byId.get(b.id)?.x || '', 'code copied') }, 'copy'));
        paintCode(pre, b.l);
        break;
      }
      case 'img': {
        el.tabIndex = editable ? 0 : -1;
        const src = safeSrc(b.s);
        el.append(h('img', { src, alt: b.a || '', loading: 'lazy', decoding: 'async', draggable: 'false' }));
        if (editable) {
          el.append(h('div', { class: 'imgtools' },
            src && !src.startsWith('blob:') ? h('a', { href: src, target: '_blank', rel: 'noopener' }, 'open') : null,
            h('button', { onclick: () => removeBlock(b.id, 'next') }, 'remove')));
        }
        break;
      }
      case 'hr':
        el.tabIndex = editable ? 0 : -1;
        el.append(h('hr'));
        break;
      case 'raw': {
        const rv = h('div', { class: 'rawview prose', html: window.MD ? MD.render(b.x || '') : '', title: editable ? 'click to edit' : null });
        const pre = h('pre', { class: 'txt rawsrc', contenteditable: editable ? PLAIN : 'false', spellcheck: 'false', hidden: true });
        pre.textContent = b.x || '';
        if (editable) rv.addEventListener('click', () => { rv.hidden = true; pre.hidden = false; pre.focus(); });
        pre.addEventListener('blur', () => { rv.innerHTML = window.MD ? MD.render(preText(pre)) : ''; rv.hidden = false; pre.hidden = true; });
        el.append(rv, pre);
        break;
      }
      default:
        el.append(textEl(b));
    }
    return el;
  }
  function paintCode(pre, lang) {
    const L = hlName(lang);
    if (!L || document.activeElement === pre) return;
    loadHljs().then((hl) => {
      if (!hl || !hl.getLanguage(L) || document.activeElement === pre || !pre.isConnected) return;
      try { pre.innerHTML = hl.highlight(pre.textContent, { language: L, ignoreIllegals: true }).value; } catch {}
    });
  }
  function renumber() {
    let cnt = [];
    for (const b of blocks) {
      const n = b.n || 0;
      if (b.t === 'ol') {
        cnt.length = n + 1;
        cnt[n] = (cnt[n] || 0) + 1;
        const s = els.get(b.id)?.querySelector('.num');
        if (s) s.textContent = cnt[n] + '.';
      } else if (LISTY.has(b.t)) { cnt.length = n + 1; cnt[n] = 0; }
      else cnt = [];
    }
    root.classList.toggle('blank', blocks.length === 1 && blocks[0].t === 'p' && !blocks[0].x);
  }
  function place(el, afterId) {
    const a = afterId ? els.get(afterId) : null;
    if (a) a.after(el);
    else if (afterId === null || afterId === undefined) list.prepend(el);
    else list.append(el);
  }

  for (const b of blocks) {
    const el = make(b);
    els.set(b.id, el);
    list.append(el);
  }
  // Always leave a line to type on at the end (after an image, divider or code block too).
  // It's local-only until you type in it, and dropped if someone else's text arrives first.
  function ensureTail() {
    if (!editable) return;
    const last = blocks[blocks.length - 1];
    if (last && DOC.TEXTY.has(last.t)) return;
    const b = { id: DOC.newId(), t: 'p', x: '', _local: true };
    blocks.push(b);
    byId.set(b.id, b);
    const el = make(b);
    els.set(b.id, el);
    list.append(el);
  }
  ensureTail();
  renumber();

  // ---- local edits -> room
  function read(b) {
    const el = els.get(b.id);
    if (!el) return;
    if (b.t === 'code' || b.t === 'raw') b.x = preText(txtOf(el));
    else if (DOC.TEXTY.has(b.t)) b.x = toInline(txtOf(el)).replace(/\n$/, '');
  }
  function commit(id, now = false) {
    clearTimeout(timers.get(id));
    const run = () => {
      timers.delete(id);
      const b = byId.get(id);
      if (!b) return null;
      read(b);
      changedSoon();
      return LIVE.sendBlock(b, prevId(id));
    };
    if (now) return run();
    timers.set(id, setTimeout(run, 200));
    return null;
  }
  const flushTimer = (id) => { if (timers.has(id)) commit(id, true); };

  function insertAfter(b, afterId, { send = true } = {}) {
    const i = afterId ? idx(afterId) : -1;
    blocks.splice(i + 1, 0, b);
    byId.set(b.id, b);
    const el = make(b);
    els.set(b.id, el);
    place(el, afterId ?? null);
    if (send) LIVE.sendBlock(b, afterId);
    renumber();
    return el;
  }
  function removeBlock(id, focusTo = null) {
    const i = idx(id);
    if (i < 0) return;
    const neighbour = focusTo === 'next' ? blocks[i + 1] || blocks[i - 1] : blocks[i - 1] || blocks[i + 1];
    clearTimeout(timers.get(id));
    timers.delete(id);
    blocks.splice(i, 1);
    byId.delete(id);
    els.get(id)?.remove();
    els.delete(id);
    LIVE.sendDel(id);
    if (!blocks.length) {
      const p = { id: DOC.newId(), t: 'p', x: '' };
      insertAfter(p, null, { send: false });
      focusBlock(p.id, 0);
    } else if (focusTo && neighbour) focusBlock(neighbour.id, focusTo === 'next' ? 0 : 'end');
    ensureTail();
    renumber();
    changedSoon();
  }
  function remake(b, caret = null) {
    const old = els.get(b.id);
    const el = make(b);
    old.replaceWith(el);
    els.set(b.id, el);
    renumber();
    if (caret !== null) focusBlock(b.id, caret);
    return el;
  }
  function setType(b, t, caret = null) {
    flushTimer(b.id);
    read(b);
    if (t === b.t) return;
    const wasCode = b.t === 'code' || b.t === 'raw';
    if (t === 'code') { b.x = wasCode ? b.x : DOC.unescInline(b.x || ''); b.l = b.l || ''; }
    else if (wasCode && DOC.TEXTY.has(t)) b.x = DOC.escInline(b.x || '');
    b.t = t;
    if (t === 'todo') b.c = !!b.c;
    else delete b.c;
    if (LISTY.has(t)) b.n = b.n || 0;
    else delete b.n;
    if (t !== 'code') delete b.l;
    remake(b, caret ?? 'end');
    LIVE.sendBlock(b, prevId(b.id));
    changedSoon();
  }
  function indent(b, d) {
    const n = Math.max(0, Math.min(6, (b.n || 0) + d));
    if (n === (b.n || 0)) return;
    flushTimer(b.id);
    b.n = n;
    els.get(b.id).style.setProperty('--ind', n);
    renumber();
    LIVE.sendBlock(b, prevId(b.id));
  }
  function focusBlock(id, where = 'end') {
    const el = els.get(id);
    const b = byId.get(id);
    if (!el || !b) return;
    if (b.t === 'img' || b.t === 'hr') { el.focus(); return; }
    let t = txtOf(el);
    if (b.t === 'raw') {
      el.querySelector('.rawview').hidden = true;
      t.hidden = false;
    }
    t.focus();
    setCaret(t, where === 'end' ? t.textContent.length : where === 'start' ? 0 : where);
  }

  // The block toolbar: change the current block, or add a new one.
  function tool(t) {
    if (!editable) return;
    const cur = lastFocus && byId.get(lastFocus) ? byId.get(lastFocus) : blocks[blocks.length - 1];
    if (t === 'img') {
      pickAt = cur?.id || null;
      filePick.click();
      return;
    }
    if (t === 'hr') {
      const hr = { id: DOC.newId(), t: 'hr' };
      insertAfter(hr, cur?.id || null);
      const p = { id: DOC.newId(), t: 'p', x: '' };
      insertAfter(p, hr.id, { send: false });
      focusBlock(p.id, 0);
      return;
    }
    if (!cur || cur.t === 'img' || cur.t === 'hr') {
      const b = { id: DOC.newId(), t, x: '' };
      if (t === 'todo') b.c = false;
      if (LISTY.has(t)) b.n = 0;
      if (t === 'code') b.l = '';
      insertAfter(b, cur?.id || null);
      focusBlock(b.id, 0);
      return;
    }
    setType(cur, cur.t === t && t !== 'p' ? 'p' : t);
  }

  // Enter splits the block at the caret. In lists and checklists the new block continues the
  // list; on an empty item it ends the list.
  function onEnter(b, el, txt) {
    const text = txt.textContent.replace(/ /g, ' ');
    if (b.t === 'p') {
      const fence = text.match(/^```([\w+#.-]*)$/);
      if (fence) {
        b.x = '';
        b.l = fence[1];
        txt.textContent = '';
        setType(b, 'code', 0);
        return;
      }
      if (/^\s*(---|\*\*\*|___)\s*$/.test(text)) {
        txt.textContent = '';
        setType(b, 'hr');
        const p = { id: DOC.newId(), t: 'p', x: '' };
        insertAfter(p, b.id, { send: false });
        focusBlock(p.id, 0);
        return;
      }
    }
    if ((LISTY.has(b.t) || b.t === 'quote') && !text.trim()) {
      if (b.n) return indent(b, -1);
      return setType(b, 'p', 0);
    }
    flushTimer(b.id);
    const cont = LISTY.has(b.t) || b.t === 'quote' ? b.t : 'p';
    const nb = { id: DOC.newId(), t: cont, x: '' };
    if (cont === 'todo') nb.c = false;
    if (LISTY.has(cont)) nb.n = b.n || 0;
    if (text && atStart(txt)) {
      // caret at the very start: open a new empty block above
      insertAfter(nb, prevId(b.id));
      return;
    }
    const sel = getSelection();
    const r = sel.getRangeAt(0);
    r.deleteContents();
    const tail = document.createRange();
    tail.selectNodeContents(txt);
    tail.setStart(r.startContainer, r.startOffset);
    const tmp = document.createElement('div');
    tmp.append(tail.extractContents());
    nb.x = toInline(tmp).replace(/\n$/, '');
    read(b);
    txt.classList.toggle('empty', !txt.textContent);
    LIVE.sendBlock(b, prevId(b.id));
    insertAfter(nb, b.id);
    focusBlock(nb.id, 0);
    changedSoon();
  }

  function onBackspace(b, el, txt) {
    if (b.t !== 'p') {
      if (LISTY.has(b.t) && b.n) return indent(b, -1);
      return setType(b, 'p', 0);
    }
    const prev = prevOf(b.id);
    if (!prev) return;
    if (prev.t === 'img' || prev.t === 'hr') { removeBlock(prev.id); focusBlock(b.id, 0); return; }
    if (prev.t === 'code' || prev.t === 'raw') {
      if (!txt.textContent) removeBlock(b.id);
      focusBlock(prev.id, 'end');
      return;
    }
    mergeInto(prev, b);
  }
  function onDelete(b) {
    const next = nextOf(b.id);
    if (!next) return;
    if (next.t === 'img' || next.t === 'hr') { removeBlock(next.id); focusBlock(b.id, 'end'); return; }
    if (!DOC.TEXTY.has(next.t)) return;
    mergeInto(b, next);
  }
  // append block `b`'s text to `into` and drop `b`
  function mergeInto(into, b) {
    flushTimer(into.id);
    flushTimer(b.id);
    const t1 = txtOf(els.get(into.id));
    const t2 = txtOf(els.get(b.id));
    const off = t1.textContent.length;
    if (t1.lastChild?.nodeName === 'BR') t1.lastChild.remove();
    while (t2.firstChild) t1.append(t2.firstChild);
    t1.normalize();
    read(into);
    t1.classList.toggle('empty', !t1.textContent);
    LIVE.sendBlock(into, prevId(into.id));
    removeBlock(b.id);
    t1.focus();
    setCaret(t1, off);
  }

  // "# ", "- ", "1. ", "[] ", "> " at the start of a block turn it into that block type
  const SHORT = { '#': 'h1', '##': 'h2', '###': 'h3', '-': 'li', '*': 'li', '+': 'li', '1.': 'ol', '[]': 'todo', '[ ]': 'todo', '-[]': 'todo', '- []': 'todo', '[x]': 'todo', '>': 'quote' };
  function shortcut(b, txt) {
    if (b.t !== 'p' && !(b.t === 'li' && /^\[[ x]?\]$/.test(txt.textContent))) return false;
    const sel = getSelection();
    if (!sel.rangeCount || !sel.isCollapsed) return false;
    const off = caretOffset(txt);
    const before = txt.textContent.slice(0, off).replace(/ /g, ' ');
    const t = SHORT[before];
    if (!t || (b.t === 'li' && t !== 'todo')) return false;
    const r = document.createRange();
    r.setStart(txt, 0);
    r.setEnd(sel.anchorNode, sel.anchorOffset);
    r.deleteContents();
    if (t === 'todo') b.c = before === '[x]';
    setType(b, t, 0);
    return true;
  }

  function codeKeys(e, b, el, pre) {
    const mod = e.ctrlKey || e.metaKey;
    if (e.key === 'Enter' && !mod && !e.shiftKey) {
      e.preventDefault();
      const t = preText(pre);
      if (b.t === 'code' && atEnd(pre) && t.endsWith('\n')) {
        // Enter on an empty last line leaves the code block
        pre.textContent = t.replace(/\n$/, '');
        commit(b.id, true);
        const p = { id: DOC.newId(), t: 'p', x: '' };
        insertAfter(p, b.id, { send: false });
        focusBlock(p.id, 0);
        return;
      }
      const line = t.slice(0, caretOffset(pre)).split('\n').pop();
      document.execCommand('insertText', false, '\n' + (line.match(/^[ \t]*/)?.[0] || ''));
      return;
    }
    if (e.key === 'Tab') { e.preventDefault(); document.execCommand('insertText', false, '  '); return; }
    if (e.key === 'Escape' || (e.key === 'ArrowDown' && atEnd(pre)) || (e.key === 'ArrowRight' && atEnd(pre))) {
      e.preventDefault();
      const next = nextOf(b.id);
      if (next) focusBlock(next.id, 0);
      else { const p = { id: DOC.newId(), t: 'p', x: '' }; insertAfter(p, b.id, { send: false }); focusBlock(p.id, 0); }
      return;
    }
    if ((e.key === 'ArrowUp' || e.key === 'ArrowLeft') && atStart(pre)) {
      const prev = prevOf(b.id);
      if (prev) { e.preventDefault(); focusBlock(prev.id, 'end'); }
      return;
    }
    if (e.key === 'Backspace' && atStart(pre) && !preText(pre)) { e.preventDefault(); setType(b, 'p', 0); }
  }

  if (editable) {
    list.addEventListener('input', (e) => {
      const el = e.target.closest('.blk');
      if (!el) return;
      const t = e.target.closest('.txt');
      if (t) t.classList.toggle('empty', !t.textContent);
      commit(el.dataset.id);
    });
    list.addEventListener('change', (e) => {
      if (e.target.type !== 'checkbox') return;
      const el = e.target.closest('.blk');
      const b = byId.get(el?.dataset.id);
      if (!b) return;
      flushTimer(b.id);
      b.c = e.target.checked;
      el.classList.toggle('done', b.c);
      LIVE.sendBlock(b, prevId(b.id));
      changedSoon();
    });
    list.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      const el = e.target.closest('.blk');
      const b = el && byId.get(el.dataset.id);
      if (!b) return;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (mod && k === 's') { e.preventDefault(); flushAll(); LIVE.save(); return; }
      if (b.t === 'img' || b.t === 'hr') {
        if (e.target !== el) return;
        if (e.key === 'Backspace' || e.key === 'Delete') { e.preventDefault(); removeBlock(b.id, e.key === 'Delete' ? 'next' : 'prev'); }
        else if (e.key === 'Enter') { e.preventDefault(); const p = { id: DOC.newId(), t: 'p', x: '' }; insertAfter(p, b.id, { send: false }); focusBlock(p.id, 0); }
        else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') { const p = prevOf(b.id); if (p) { e.preventDefault(); focusBlock(p.id, 'end'); } }
        else if (e.key === 'ArrowDown' || e.key === 'ArrowRight') { const n = nextOf(b.id); if (n) { e.preventDefault(); focusBlock(n.id, 0); } }
        return;
      }
      const txt = e.target.closest('.txt');
      if (!txt) return;
      if (b.t === 'code' || b.t === 'raw') return codeKeys(e, b, el, txt);
      if (mod && !e.shiftKey && !e.altKey && (k === 'b' || k === 'i' || k === 'u')) { e.preventDefault(); fmt({ b: 'bold', i: 'italic', u: 'underline' }[k]); return; }
      if (mod && e.shiftKey && k === 'x') { e.preventDefault(); fmt('strikeThrough'); return; }
      if (mod && e.key === 'Enter' && b.t === 'todo') {
        e.preventDefault();
        const cb = el.querySelector('input');
        cb.checked = !cb.checked;
        cb.dispatchEvent(new Event('change', { bubbles: true }));
        return;
      }
      if (e.key === 'Enter' && (!e.shiftKey || !['p', 'quote'].includes(b.t))) { e.preventDefault(); onEnter(b, el, txt); return; }
      if (e.key === 'Backspace' && atStart(txt)) { e.preventDefault(); onBackspace(b, el, txt); return; }
      if (e.key === 'Delete' && atEnd(txt)) { e.preventDefault(); onDelete(b); return; }
      if (e.key === 'Tab') {
        e.preventDefault();
        if (LISTY.has(b.t)) indent(b, e.shiftKey ? -1 : 1);
        else if (!e.shiftKey) document.execCommand('insertText', false, '  ');
        return;
      }
      if (e.key === ' ' && !mod && shortcut(b, txt)) { e.preventDefault(); return; }
      if (e.key === 'ArrowUp' && onFirstLine(txt)) { const p = prevOf(b.id); if (p) { e.preventDefault(); focusBlock(p.id, 'end'); } return; }
      if (e.key === 'ArrowDown' && onLastLine(txt)) { const n = nextOf(b.id); if (n) { e.preventDefault(); focusBlock(n.id, 0); } return; }
      if (e.key === 'ArrowLeft' && atStart(txt)) { const p = prevOf(b.id); if (p) { e.preventDefault(); focusBlock(p.id, 'end'); } return; }
      if (e.key === 'ArrowRight' && atEnd(txt)) { const n = nextOf(b.id); if (n) { e.preventDefault(); focusBlock(n.id, 0); } }
    });
    list.addEventListener('focusin', (e) => {
      const el = e.target.closest('.blk');
      if (!el) return;
      lastFocus = el.dataset.id;
      LIVE.cursor({ b: lastFocus });
    });
    list.addEventListener('focusout', (e) => {
      const el = e.target.closest('.blk');
      const b = el && byId.get(el.dataset.id);
      if (b?.t === 'code') { flushTimer(b.id); setTimeout(() => paintCode(txtOf(el), b.l), 0); }
      if (!list.contains(e.relatedTarget)) setTimeout(() => { if (!list.contains(document.activeElement)) LIVE.cursor(null); }, 0);
    });
    list.addEventListener('paste', (e) => {
      const el = e.target.closest('.blk');
      const b = el && byId.get(el.dataset.id);
      const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
      if (files.length) {
        e.preventDefault();
        insertImages(files, b ? insertionPoint(b) : blocks[blocks.length - 1]?.id || null);
        return;
      }
      const text = (e.clipboardData?.getData('text/plain') || '').replace(/\r\n?/g, '\n');
      if (!b || !text) return;
      e.preventDefault();
      if (b.t === 'code' || b.t === 'raw' || !text.includes('\n')) {
        document.execCommand('insertText', false, text);
        return;
      }
      pasteBlocks(text, b);
    });
    list.addEventListener('contextmenu', (e) => {
      const sel = getSelection();
      const txt = e.target.closest('.txt');
      const blk = e.target.closest('.blk');
      // no text selected: right-click turns the line into a checklist, heading, list…
      if (blk && (!txt || sel.isCollapsed || !txt.contains(sel.anchorNode))) {
        if (txt?.matches('pre')) return;
        e.preventDefault();
        lastFocus = blk.dataset.id;
        const cur = byId.get(lastFocus)?.t;
        showCtx(e.clientX, e.clientY, [
          ...NOTE_TOOLS.filter(([t]) => t !== 'img' && t !== 'hr').map(([t, label]) => [label, { todo: '[] ', li: '- ', ol: '1. ', h1: '# ', h2: '## ', quote: '> ', code: '```' }[t] || '', () => tool(t), cur === t]),
          '-',
          ['Image…', '', () => tool('img')],
          ['Divider', '', () => tool('hr')],
        ]);
        return;
      }
      if (!txt || txt.matches('pre') || sel.isCollapsed || !txt.contains(sel.anchorNode)) return;
      e.preventDefault();
      const on = (c) => { try { return document.queryCommandState(c); } catch { return false; } };
      showCtx(e.clientX, e.clientY, [
        ['Bold', 'ctrl+b', () => fmt('bold'), on('bold')],
        ['Italic', 'ctrl+i', () => fmt('italic'), on('italic')],
        ['Underline', 'ctrl+u', () => fmt('underline'), on('underline')],
        ['Strikethrough', 'ctrl+shift+x', () => fmt('strikeThrough'), on('strikeThrough')],
        ['Code', '', () => wrapSel('code')],
        ['Highlight', '', () => wrapSel('mark')],
        '-',
        ['Clear formatting', '', () => { fmt('removeFormat'); unwrapAll(txt, 'code, mark'); }],
        '-',
        ['Copy', 'ctrl+c', () => document.execCommand('copy')],
      ]);
    });
    list.addEventListener('dragover', (e) => { if (e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); list.classList.add('drag'); } });
    list.addEventListener('dragleave', (e) => { if (!list.contains(e.relatedTarget)) list.classList.remove('drag'); });
    list.addEventListener('drop', (e) => {
      list.classList.remove('drag');
      const files = [...(e.dataTransfer?.files || [])].filter((f) => f.type.startsWith('image/'));
      if (!files.length) return;
      e.preventDefault();
      e.stopPropagation();
      const el = e.target.closest('.blk');
      let at = el ? el.dataset.id : blocks[blocks.length - 1]?.id || null;
      if (el && e.clientY < el.getBoundingClientRect().top + el.offsetHeight / 2) at = prevId(el.dataset.id);
      insertImages(files, at);
    });
  }
  list.addEventListener('click', (e) => {
    const a = e.target.closest('a');
    if (!a || !list.contains(a) || a.closest('.imgtools')) return;
    if (editable && !(e.ctrlKey || e.metaKey) && a.closest('.txt')) { e.preventDefault(); return; }
    const href = a.getAttribute('href') || '';
    if (a.classList.contains('wiki') || (href.startsWith('/') && !href.startsWith('//') && !href.startsWith('/i/') && !href.startsWith('/raw/'))) {
      e.preventDefault();
      go(decodeURIComponent(href.slice(1)) || 'index');
    } else if (editable) {
      e.preventDefault();
      window.open(href, '_blank', 'noopener');
    }
  });

  // where pasted/dropped images go: split the block at the caret when it's mid-text
  function insertionPoint(b) {
    if (!DOC.TEXTY.has(b.t)) return b.id;
    const txt = txtOf(els.get(b.id));
    if (!txt.textContent.trim()) return prevId(b.id); // goes above the empty line you're on
    if (!txt.contains(getSelection().anchorNode) || atEnd(txt)) return b.id;
    if (atStart(txt)) return prevId(b.id);
    const cont = LISTY.has(b.t) || b.t === 'quote' ? b.t : 'p';
    const sel = getSelection();
    const r = sel.getRangeAt(0);
    r.deleteContents();
    const tail = document.createRange();
    tail.selectNodeContents(txt);
    tail.setStart(r.startContainer, r.startOffset);
    const tmp = document.createElement('div');
    tmp.append(tail.extractContents());
    const nb = { id: DOC.newId(), t: cont, x: toInline(tmp).replace(/\n$/, '') };
    if (cont === 'todo') nb.c = false;
    if (LISTY.has(cont)) nb.n = b.n || 0;
    flushTimer(b.id);
    read(b);
    LIVE.sendBlock(b, prevId(b.id));
    insertAfter(nb, b.id);
    return b.id;
  }

  // Images appear right where they were pasted, at once (local preview), and are shared with
  // everyone as soon as the upload finishes.
  function insertImages(files, at) {
    if (!canUpload()) { TERM.open(); TERM.print('upload: login required', 'err'); return; }
    let last = at;
    for (const f of files) {
      if (!f.type.startsWith('image/')) { toast(`${f.name}: not an image`, 'err'); continue; }
      if (f.size > uploadCap() * 1048576) { toast(`${f.name}: larger than ${uploadCap()} MB`, 'err'); continue; }
      const name = f.name && f.name !== 'image.png' ? f.name : `paste-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}.png`;
      const b = { id: DOC.newId(), t: 'img', s: URL.createObjectURL(f), a: name.replace(/\.[a-z0-9]+$/i, ''), _up: true };
      insertAfter(b, last, { send: false });
      last = b.id;
      uploadImage(f, name).then((r) => {
        const cur = byId.get(b.id);
        if (!cur) return;
        URL.revokeObjectURL(cur.s);
        cur.s = r.path;
        delete cur._up;
        remake(cur);
        LIVE.sendBlock(cur, prevId(cur.id));
        changedSoon();
        toast(`added ${name} · ${fmtSize(r.size)}`, 'ok');
      }).catch((err) => {
        if (byId.has(b.id)) removeBlock(b.id);
        toast(`upload failed: ${err.message}`, 'err');
      });
    }
    if (last === at) return;
    const next = nextOf(last);
    if (next && DOC.TEXTY.has(next.t)) focusBlock(next.id, 0);
    else {
      const p = { id: DOC.newId(), t: 'p', x: '' };
      insertAfter(p, last, { send: false });
      focusBlock(p.id, 0);
    }
  }

  // Multi-line paste: code becomes a highlighted code block (or the whole page, if it's
  // empty); anything else is read as markdown, so pasted checklists stay checklists.
  async function pasteBlocks(text, b) {
    const empty = blocks.every((x) => x.t === 'p' && !x.x);
    const lang = await detectLang(text, 10);
    const code = lang && lang !== 'text' && lang !== 'markdown';
    const nbs = code ? [{ id: DOC.newId(), t: 'code', l: lang, x: text.replace(/\n$/, '') }] : DOC.parseNote(text);
    if (!nbs.length) return;
    flushTimer(b.id);
    read(b);
    const replace = b.t === 'p' && !b.x;
    let at = replace ? prevId(b.id) : insertionPoint(b);
    for (const nb of nbs) {
      insertAfter(nb, at);
      at = nb.id;
    }
    if (replace && byId.has(b.id)) removeBlock(b.id);
    if (code && empty) {
      toast(`looks like ${langLabel(lang)} — switched this page to ${langLabel(lang)}`, 'ok');
      LIVE.setLang(lang);
      return;
    }
    if (code) toast(`pasted as ${langLabel(lang)} code`);
    focusBlock(at, 'end');
    changedSoon();
  }

  function flushAll() {
    return [...timers.keys()].map((id) => commit(id, true)).filter(Boolean);
  }

  // ---- remote edits
  function remote(m) {
    if (m.t === 'bdel') {
      const el = els.get(m.id);
      const hadFocus = el?.contains(document.activeElement);
      const i = idx(m.id);
      if (i < 0) return;
      const neighbour = blocks[i - 1] || blocks[i + 1];
      clearTimeout(timers.get(m.id));
      timers.delete(m.id);
      blocks.splice(i, 1);
      byId.delete(m.id);
      el?.remove();
      els.delete(m.id);
      if (hadFocus && neighbour) focusBlock(neighbour.id, 'end');
      ensureTail();
      renumber();
      showPeersHere();
      return;
    }
    const nb = m.b;
    const cur = byId.get(nb.id);
    if (!cur) {
      for (const b of blocks.filter((x) => x._local && !x.x && !timers.has(x.id))) {
        if (els.get(b.id)?.contains(document.activeElement)) continue;
        blocks.splice(idx(b.id), 1);
        byId.delete(b.id);
        els.get(b.id)?.remove();
        els.delete(b.id);
      }
      const a = m.after ? idx(m.after) : -1;
      if (m.after && a < 0) blocks.push(nb);
      else blocks.splice(a + 1, 0, nb);
      byId.set(nb.id, nb);
      const el = make(nb);
      els.set(nb.id, el);
      if (m.after && a < 0) list.append(el);
      else place(el, m.after || null);
      ensureTail();
      renumber();
      showPeersHere();
      return;
    }
    const el = els.get(nb.id);
    const focused = el && el.contains(document.activeElement);
    if (focused && timers.has(nb.id)) return; // you're typing here; your version is about to win
    const sameShape = cur.t === nb.t && DOC.TEXTY.has(nb.t);
    for (const k of Object.keys(cur)) delete cur[k];
    Object.assign(cur, nb);
    if (focused && sameShape) {
      const t = txtOf(el);
      const off = caretOffset(t);
      t.innerHTML = inlineHtml(cur.x);
      t.classList.toggle('empty', !t.textContent);
      setCaret(t, off);
      el.classList.toggle('done', !!cur.c);
      const cb = el.querySelector('input[type=checkbox]');
      if (cb) cb.checked = !!cur.c;
      el.style.setProperty('--ind', cur.n || 0);
    } else if (focused && (cur.t === 'code' || cur.t === 'raw')) {
      const t = txtOf(el);
      const off = caretOffset(t);
      t.textContent = cur.x || '';
      setCaret(t, off);
    } else remake(cur);
    ensureTail();
    renumber();
    showPeersHere();
  }

  function showPeersHere() {
    list.querySelectorAll('.peer-tag').forEach((n) => n.remove());
    list.querySelectorAll('.blk.peered').forEach((n) => { n.classList.remove('peered'); n.style.removeProperty('--pc'); });
    for (const p of LIVE.st.peers) {
      if (p.cid === LIVE.st.me?.cid || !p.cur?.b) continue;
      const el = els.get(p.cur.b);
      if (!el) continue;
      el.classList.add('peered');
      el.style.setProperty('--pc', p.color);
      el.append(h('span', { class: 'peer-tag', style: `--pc:${p.color}` }, p.name));
    }
  }

  function saveSel() {
    const a = document.activeElement;
    const el = a && list.contains(a) ? a.closest('.blk') : null;
    if (!el) return null;
    const t = txtOf(el);
    return { id: el.dataset.id, off: t && t.contains(a) ? caretOffset(t) : 0 };
  }
  function restoreSel(s) {
    if (s && els.has(s.id) && editable) focusBlock(s.id, s.off);
  }
  function focus() {
    const b = (lastFocus && byId.get(lastFocus)) || blocks[blocks.length - 1];
    if (b) focusBlock(b.id, 'end');
  }
  function insertFiles(files) {
    const at = pickAt !== null ? pickAt : lastFocus && byId.get(lastFocus) ? insertionPoint(byId.get(lastFocus)) : blocks[blocks.length - 1]?.id || null;
    pickAt = null;
    insertImages(files, at);
  }

  return {
    kind: 'note', el: root, editable, remote, showPeers: showPeersHere, saveSel, restoreSel, focus, insertFiles, flushAll,
    destroy: () => { flushAll(); },
    hasPending: () => timers.size > 0,
  };
}

// Formatting the selection (right-click menu and ctrl+b / i / u / shift+x).
function fmt(cmd) {
  document.execCommand('styleWithCSS', false, false);
  document.execCommand(cmd, false, null);
}
function wrapSel(tag) {
  const sel = getSelection();
  if (!sel.rangeCount || sel.isCollapsed) return;
  const r = sel.getRangeAt(0);
  const base = r.commonAncestorContainer.nodeType === 1 ? r.commonAncestorContainer : r.commonAncestorContainer.parentElement;
  const txt = base.closest('.txt');
  if (!txt) return;
  const inside = base.closest(tag);
  if (inside && txt.contains(inside)) inside.replaceWith(...inside.childNodes);
  else {
    const w = document.createElement(tag);
    const frag = r.extractContents();
    if (tag === 'code') w.textContent = frag.textContent;
    else w.append(frag);
    r.insertNode(w);
    const nr = document.createRange();
    nr.selectNodeContents(w);
    sel.removeAllRanges();
    sel.addRange(nr);
  }
  txt.dispatchEvent(new Event('input', { bubbles: true }));
}
// unwrap the matching elements that touch the selection
function unwrapAll(root, sel) {
  const s = getSelection();
  root.querySelectorAll(sel).forEach((n) => { if (s.containsNode(n, true)) n.replaceWith(...n.childNodes); });
  root.dispatchEvent(new Event('input', { bubbles: true }));
}

// ------------------------------------------------------------------ code editor
function mountCode(doc, editable) {
  const ta = h('textarea', { spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off', autocorrect: 'off', 'aria-label': 'code editor', readonly: !editable, wrap: S.wrap ? 'soft' : 'off' });
  ta.value = doc.text || '';
  const code = h('code');
  const hl = h('pre', { class: 'chl', 'aria-hidden': 'true' }, code);
  const gutter = h('pre', { class: 'gutter', title: 'click a line number to link to it' });
  const marks = h('div', { class: 'pmarks' });
  const inner = h('div', { class: 'cedin' }, hl, ta);
  const box = h('div', { class: 'ced' + (S.wrap ? ' wrap' : '') + (editable ? '' : ' ro') }, gutter, inner, marks);
  const root = h('div', { class: 'codewrap' }, box);
  let last = ta.value;
  let lang = doc.lang;
  let raf = 0;
  let lines = -1;
  let lh = 21.6;
  let padTop = 14;

  function paint() {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      const t = ta.value;
      const L = hlName(lang);
      let html = null;
      if (L && window.hljs && t.length < 300000 && hljs.getLanguage(L)) {
        try { html = hljs.highlight(t, { language: L, ignoreIllegals: true }).value; } catch {}
      }
      code.innerHTML = (html ?? MD.esc(t)) + '\n';
      const n = t.split('\n').length;
      if (n !== lines) {
        lines = n;
        let s = '';
        for (let i = 1; i <= n; i++) s += i + '\n';
        gutter.textContent = s;
      }
      // no box: the editor grows with its content and the page scrolls, like a note
      const keep = window.scrollY;
      inner.style.height = '0px';
      inner.style.height = Math.max(ta.scrollHeight, 3 * lh) + 'px';
      window.scrollTo(window.scrollX, keep);
      if (S.wrap) hl.style.paddingRight = parseFloat(getComputedStyle(ta).paddingRight) + ta.offsetWidth - ta.clientWidth + 'px';
      sync();
    });
  }
  function sync() {
    hl.scrollTop = ta.scrollTop;
    hl.scrollLeft = ta.scrollLeft;
    gutter.scrollTop = ta.scrollTop;
    placeMarks();
  }
  if (hlName(lang) && !window.hljs) loadHljs().then(paint);
  ta.addEventListener('scroll', sync);
  requestAnimationFrame(() => {
    lh = parseFloat(getComputedStyle(ta).lineHeight) || lh;
    padTop = parseFloat(getComputedStyle(ta).paddingTop) || padTop;
    paint();
  });

  let curT = 0;
  const sendCursor = () => {
    clearTimeout(curT);
    curT = setTimeout(() => { if (document.activeElement === ta) LIVE.cursor({ p: ta.selectionStart, e: ta.selectionEnd }); }, 60);
  };
  if (editable) {
    ta.addEventListener('input', () => {
      const now = ta.value;
      const ops = DOC.diffOps(last, now);
      last = now;
      doc.text = now;
      if (ops.length) { LIVE.localOps(ops); movePeers(ops); }
      paint();
      sendCursor();
      changedSoon();
    });
    ['keyup', 'mouseup', 'focus'].forEach((ev) => ta.addEventListener(ev, sendCursor));
    ta.addEventListener('blur', () => LIVE.cursor(null));
    ta.addEventListener('keydown', (e) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); LIVE.save(); return; }
      if (e.altKey && e.key.toLowerCase() === 'p') { e.preventDefault(); openPreview(); return; }
      if (e.key === 'Escape') { ta.blur(); return; }
      if (e.key === 'Tab') {
        e.preventDefault();
        const v = ta.value;
        const s = ta.selectionStart;
        const en = ta.selectionEnd;
        const ls = v.lastIndexOf('\n', s - 1) + 1;
        if (s === en && !e.shiftKey) return insertText(ta, '  ');
        const le = v.indexOf('\n', en - (en > s && v[en - 1] === '\n' ? 1 : 0));
        const end = le === -1 ? v.length : le;
        const block = v.slice(ls, end);
        const out = e.shiftKey ? block.replace(/^ {1,2}/gm, '') : block.replace(/^/gm, '  ');
        ta.setSelectionRange(ls, end);
        insertText(ta, out);
        ta.setSelectionRange(ls, ls + out.length);
        return;
      }
      if (e.key === 'Enter' && !mod && !e.shiftKey) {
        const v = ta.value;
        const s = ta.selectionStart;
        const ls = v.lastIndexOf('\n', s - 1) + 1;
        const ind = v.slice(ls, s).match(/^[ \t]*/)[0];
        if (!ind) return;
        e.preventDefault();
        insertText(ta, '\n' + ind);
      }
    });
    ta.addEventListener('paste', (e) => {
      const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
      if (files.length) { e.preventDefault(); uploadFiles(files); return; }
      if (!ta.value.trim() && (lang === 'text' || lang === 'txt')) {
        const text = e.clipboardData?.getData('text/plain') || '';
        setTimeout(() => detectLang(text, 10).then((l) => {
          if (l && l !== 'text' && l !== lang) { toast(`detected ${langLabel(l)}`, 'ok'); LIVE.setLang(l); }
        }), 0);
      }
    });
  }
  gutter.addEventListener('click', (e) => {
    const r = gutter.getBoundingClientRect();
    const n = Math.floor((e.clientY - r.top + gutter.scrollTop - padTop) / lh) + 1;
    if (n < 1 || n > lines) return;
    const m = location.hash.match(/^#L(\d+)/);
    const hash = e.shiftKey && m ? `#L${Math.min(+m[1], n)}-L${Math.max(+m[1], n)}` : `#L${n}`;
    history.replaceState(null, '', location.pathname + hash);
    applyHash(false);
  });

  function lineStart(n) {
    let p = 0;
    for (let i = 1; i < n && p !== -1; i++) p = ta.value.indexOf('\n', p) + (p === -1 ? 0 : 1) || -1;
    return Math.max(0, p);
  }
  function gotoLines(a, b) {
    const s = lineStart(a);
    let e = lineStart(b + 1) - 1;
    if (e < s) e = ta.value.length;
    ta.focus({ preventScroll: true });
    ta.setSelectionRange(s, e);
    const y = inner.getBoundingClientRect().top + window.scrollY + padTop + (a - 1) * lh;
    window.scrollTo(0, Math.max(0, y - innerHeight / 3));
    sync();
  }

  function placeMarks() {
    marks.replaceChildren();
    if (S.wrap) return;
    for (const p of LIVE.st.peers) {
      if (p.cid === LIVE.st.me?.cid || p.cur?.p == null) continue;
      const line = ta.value.slice(0, Math.min(p.cur.p, ta.value.length)).split('\n').length;
      const y = padTop + (line - 1) * lh - ta.scrollTop;
      if (y < -lh || y > ta.clientHeight) continue;
      marks.append(h('div', { class: 'pmark', style: `top:${y}px;height:${lh}px;--pc:${p.color}` }, h('span', null, p.name)));
    }
  }

  function remoteOp(o) {
    const s = ta.selectionStart;
    const e = ta.selectionEnd;
    const st = ta.scrollTop;
    if (DOC.isIns(o)) ta.setRangeText(o.i, o.p, o.p, 'preserve');
    else ta.setRangeText('', o.p, o.p + o.d, 'preserve');
    if (document.activeElement === ta) ta.setSelectionRange(DOC.xpos(s, o), DOC.xpos(e, o));
    ta.scrollTop = st;
    last = ta.value;
    paint();
  }

  return {
    kind: 'code', el: root, editable, remoteOp, gotoLines,
    showPeers: placeMarks,
    saveSel: () => (document.activeElement === ta ? { s: ta.selectionStart, e: ta.selectionEnd, top: ta.scrollTop } : null),
    restoreSel: (x) => { if (!x || !editable) return; ta.focus({ preventScroll: true }); ta.setSelectionRange(Math.min(x.s, ta.value.length), Math.min(x.e, ta.value.length)); sync(); },
    focus: () => ta.focus(),
    insertText: (t) => insertText(ta, t),
    setWrap: (on) => { box.classList.toggle('wrap', on); ta.setAttribute('wrap', on ? 'soft' : 'off'); hl.style.paddingRight = ''; paint(); },
    destroy: () => cancelAnimationFrame(raf),
  };
}

// ------------------------------------------------------------------ preview, settings, menus
function closeOverlays() {
  document.querySelectorAll('.modal-back').forEach((m) => m.remove());
  closeCtx();
}
function modal(title, body, { wide = true } = {}) {
  closeOverlays();
  const close = () => { back.remove(); document.removeEventListener('keydown', onKey, true); };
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
function openPreview() {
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
function csvTable(text) {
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

function openSettings() {
  const m = S.page?.meta || {};
  const title = h('input', { type: 'text', value: m.t || '', placeholder: 'display title (optional)' });
  const vis = h('select', null, ['public', 'unlisted', 'private'].map((v) => h('option', { value: v }, v)));
  vis.value = m.v || S.defaultVis;
  const exp = h('select', null, h('option', { value: 'keep' }, m.x ? `expires ${ago(m.x)}` : 'no expiry'),
    [['never', 'never expire'], ['10m', '10 minutes'], ['1h', '1 hour'], ['1d', '1 day'], ['1w', '1 week'], ['30d', '30 days']].map(([v, l]) => h('option', { value: v }, l)));
  const burn = h('input', { type: 'checkbox' });
  burn.checked = !!m.b;
  let dlg;
  const saveBtn = h('button', { class: 'btn primary', onclick: async () => {
    const body = { title: title.value.trim(), visibility: vis.value, burn: burn.checked };
    if (exp.value !== 'keep') body.expires = exp.value;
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
    h('div', { class: 'row' }, saveBtn)), { wide: false });
  title.focus();
}

let ctxEl = null;
function closeCtx() {
  ctxEl?.remove();
  ctxEl = null;
}
function showCtx(x, y, items) {
  closeCtx();
  ctxEl = h('div', { class: 'ctxmenu', role: 'menu' },
    items.map((it) => (it === '-' ? h('hr') : h('button', {
      role: 'menuitem', class: it[3] ? 'on' : '',
      onmousedown: (e) => e.preventDefault(),
      onclick: () => { closeCtx(); it[2](); },
    }, h('span', null, (it[3] ? '✓ ' : '') + it[0]), it[1] ? h('kbd', null, it[1]) : null))));
  document.body.append(ctxEl);
  const r = ctxEl.getBoundingClientRect();
  ctxEl.style.left = Math.min(x, innerWidth - r.width - 8) + 'px';
  ctxEl.style.top = Math.min(y, innerHeight - r.height - 8) + 'px';
}
document.addEventListener('mousedown', (e) => { if (ctxEl && !ctxEl.contains(e.target)) closeCtx(); });
window.addEventListener('scroll', closeCtx, true);
window.addEventListener('blur', closeCtx);

function startEdit() {
  if (canEdit() && ED) return ED.focus();
  if (S.rev != null) return toast('this is an old revision — use "restore" or open the latest', 'err');
  if (S.page?.meta?.b) return toast('burn-after-read pages are read-only — run "set burn off" to edit', 'err');
  if (!S.token && S.slug !== 'index') {
    TERM.open();
    TERM.print('edit: log in to edit this page (the main page is open to everyone) — run `login`', 'warn');
    return;
  }
  if (LIVE.st.status !== 'live') return toast('connecting… try again in a second');
}

// ------------------------------------------------------------------ images
const uploadImage = (f, name) => api('upload?name=' + encodeURIComponent(name), { method: 'POST', body: f, headers: { 'content-type': f.type } });

async function uploadFiles(files) {
  if (!canUpload()) {
    TERM.open();
    return TERM.print('upload: login required', 'err');
  }
  if (ED?.kind === 'note' && ED.editable) return ED.insertFiles(files);
  for (const f of files) {
    if (!f.type.startsWith('image/')) { toast(`${f.name}: not an image`, 'err'); continue; }
    if (f.size > uploadCap() * 1048576) { toast(`${f.name}: larger than ${uploadCap()} MB`, 'err'); continue; }
    const name = f.name && f.name !== 'image.png' ? f.name : `paste-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}.png`;
    try {
      const r = await uploadImage(f, name);
      if (ED?.kind === 'code' && ED.editable) {
        ED.insertText(r.url);
        toast(`uploaded ${name} · link inserted`, 'ok');
      } else {
        await copy(r.url, 'uploaded · link copied');
        TERM.print([h('span', { class: 'ok' }, 'uploaded '), h('a', { href: r.path, target: '_blank' }, r.url), h('span', { class: 'dim' }, `  ${fmtSize(r.size)}  ·  ${r.markdown}`)]);
      }
      S.images = null;
    } catch (e) {
      toast(`upload failed: ${e.message}`, 'err');
    }
  }
}

async function getImages(force = false) {
  if (!S.token) return [];
  if (!force && S.images) return S.images;
  try { S.images = (await api('images')).images; } catch (e) { toast(e.message, 'err'); S.images = []; }
  return S.images;
}

function useImage(img) {
  const md = `![${img.name.replace(/\.[a-z0-9]+$/i, '')}](${img.path})`;
  if (ED?.kind === 'note' && ED.editable) {
    fetch(img.path).then((r) => r.blob()).then((blob) => ED.insertFiles([new File([blob], img.name, { type: blob.type })])).catch(() => copy(md, 'markdown copied'));
  } else if (ED?.kind === 'code' && ED.editable) ED.insertText(location.origin + img.path);
  else copy(md, 'markdown copied');
}

// ------------------------------------------------------------------ status bar
function updateStatus() {
  const p = S.page;
  const m = p?.meta;
  const ls = LIVE.st.status;
  const mode = TERM.isOpen() ? 'TERM' : ls === 'live' ? (canEdit() ? 'LIVE' : 'VIEW') : ls === 'offline' ? 'OFFLINE' : ls === 'connecting' ? 'SYNC' : 'VIEW';
  const who = S.user || (S.token ? 'root' : '');
  status.replaceChildren(...[
    h('span', { class: 'mode m-' + mode.toLowerCase(), title: ls === 'offline' ? 'reconnecting… edits are kept and sent when back' : '' }, mode),
    h('span', null, '~/' + S.slug + (S.rev != null ? '@' + S.rev : '')),
    S.doc || m ? h('span', { class: 'hide-sm' }, langLabel(S.doc?.lang || m.l)) : null,
    m ? h('span', { class: 'hide-sm' }, 'rev ' + m.r) : null,
    m ? h('span', { class: 'hide-sm' }, m.v) : null,
    LIVE.st.peers.length > 1 ? h('span', { class: 'hide-sm' }, `${LIVE.st.peers.length} here`) : null,
    m?.x ? h('span', { class: 'hide-sm', style: 'color:var(--orange)' }, 'exp ' + ago(m.x)) : null,
    h('span', { class: 'grow' }),
    h('span', { class: 'r hide-sm click', onclick: () => PAL.open('pages') }, 'ctrl+k palette'),
    h('span', { class: 'r hide-sm click', onclick: () => TERM.toggle() }, '` terminal'),
    h('span', { class: 'r auth click' + (who ? ' on' : ''), onclick: () => { TERM.open(); TERM.run(S.token ? 'whoami' : 'login'); } }, who ? '● ' + who : '○ guest'),
  ].filter(Boolean));
  userBtn.classList.toggle('on', !!S.token);
  userBtn.title = who ? `logged in as ${who}` : 'login';
}

// ------------------------------------------------------------------ command palette
function fuzzy(q, s) {
  if (!q) return 1;
  q = q.toLowerCase();
  s = s.toLowerCase();
  const i = s.indexOf(q);
  if (i >= 0) return 1000 - i * 3 - s.length * 0.1;
  let si = 0;
  let score = 0;
  let last = -2;
  for (const ch of q) {
    const j = s.indexOf(ch, si);
    if (j < 0) return -1;
    score += j === last + 1 ? 6 : 1;
    last = j;
    si = j + 1;
  }
  return score - s.length * 0.05;
}

const PAL = (() => {
  let root, input, list, verb, hint, tabsEl;
  let tab = 'pages';
  let items = [];
  let sel = 0;
  const TABS = [['pages', 'Pages', 'page'], ['images', 'Images', 'image'], ['commands', 'Commands', 'cmd'], ['all', 'All', 'all']];
  const HINTS = {
    pages: 'Press Shift-Enter to create a new page with this exact name.',
    new: 'Enter creates the page with this name · leave it empty for a random id.',
    images: 'Enter inserts the image into the page (or copies its markdown).',
    commands: 'Enter runs the command · the same commands work in the terminal (`).',
    all: 'Search pages, images and commands · Shift-Enter creates a page.',
  };
  const VERBS = { pages: 'Open', new: 'New', images: 'Insert', commands: 'Run', all: 'Go' };

  function build() {
    input = h('input', { placeholder: 'Page', spellcheck: 'false', autocomplete: 'off' });
    list = h('ul', { class: 'pal-list' });
    verb = h('span', { class: 'pal-verb' }, 'Open');
    hint = h('div', { class: 'pal-hint' });
    tabsEl = h('div', { class: 'pal-tabs' }, TABS.map(([id, label, icon]) =>
      h('button', { class: 'pal-tab', 'data-tab': id, onclick: () => { setTab(id); input.focus(); } }, svg(icon), label)));
    const box = h('div', { class: 'pal', role: 'dialog' },
      h('div', { class: 'pal-in' }, svg('search'), verb, input, h('button', { class: 'pal-x', title: 'close (esc)', onclick: close }, '×')),
      tabsEl, hint, list);
    root = h('div', { class: 'pal-back', hidden: true, onmousedown: (e) => { if (e.target === root) close(); } }, box);
    document.body.append(root);
    input.addEventListener('input', () => { sel = 0; refresh(); });
    input.addEventListener('keydown', onKey);
  }

  function setTab(t) {
    tab = t;
    verb.textContent = VERBS[t];
    hint.textContent = HINTS[t];
    input.placeholder = t === 'images' ? 'Image' : t === 'commands' ? 'Command' : t === 'all' ? 'Anything' : 'Page';
    tabsEl.querySelectorAll('.pal-tab').forEach((b) => b.classList.toggle('on', b.dataset.tab === (t === 'new' ? 'pages' : t)));
    sel = 0;
    refresh();
    if ((t === 'images' || t === 'all') && S.token && !S.images) getImages().then(refresh);
  }

  async function open(t = 'pages', q = '') {
    if (!root) build();
    root.hidden = false;
    input.value = q;
    setTab(t);
    input.focus();
    await getPages(!S.pages);
    refresh();
  }
  function close() {
    if (!root || root.hidden) return;
    root.hidden = true;
  }
  const isOpen = () => root && !root.hidden;

  function pageItems() {
    return (S.pages || []).map((p) => ({
      key: p.slug + ' ' + p.title,
      label: p.slug === 'index' ? 'index (main page)' : p.slug,
      desc: p.title && p.title !== p.slug ? p.title : '',
      sub: `${p.vis === 'public' ? '' : p.vis + ' · '}${p.author ? p.author + ' · ' : ''}${ago(p.updated)}`,
      icon: 'page',
      run: () => go(p.slug),
    }));
  }
  function imageItems() {
    if (!S.token) return [{ key: '', label: 'login to browse images', icon: 'image', run: () => { TERM.open(); TERM.run('login'); } }];
    return (S.images || []).map((img) => ({
      key: img.name + ' ' + img.file,
      label: img.name,
      sub: `${fmtSize(img.size)} · ${img.by ? img.by + ' · ' : ''}${ago(img.uploaded)}`,
      thumb: img.path,
      run: () => useImage(img),
    }));
  }
  function cmdItems() {
    return Object.values(CMDS).filter((c) => c.pal && !c.alias).map((c) => ({
      key: c.name + ' ' + c.desc,
      label: c.name,
      desc: c.desc,
      sub: c.key || '',
      icon: 'cmd',
      run: () => TERM.run(c.name, { quiet: !c.prints }),
    }));
  }

  function refresh() {
    if (!root) return;
    const q = input.value.trim();
    let src;
    if (tab === 'new') {
      const slug = q ? normSlug(q) : null;
      src = [{ key: '', label: q ? (slug ? `create ~/${slug}` : 'invalid name') : 'create random page', icon: 'newpage', run: () => createPage(q) }];
      items = src;
    } else {
      src = tab === 'pages' ? pageItems() : tab === 'images' ? imageItems() : tab === 'commands' ? cmdItems() : [...pageItems(), ...cmdItems(), ...(S.token ? imageItems() : [])];
      items = src
        .map((it) => ({ it, s: fuzzy(q, it.key || it.label) }))
        .filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s)
        .slice(0, 120)
        .map((x) => x.it);
    }
    sel = Math.min(sel, Math.max(0, items.length - 1));
    list.replaceChildren(
      ...items.map((it, i) =>
        h('li', { class: 'pal-item' + (i === sel ? ' on' : ''), onmousemove: () => { if (sel !== i) { sel = i; mark(); } }, onclick: () => pick(i) },
          it.thumb ? h('img', { src: it.thumb, alt: '', loading: 'lazy' }) : svg(it.icon || 'page'),
          h('span', null, it.label),
          it.desc ? h('span', { class: 'desc' }, it.desc) : null,
          it.sub ? h('span', { class: 'sub' }, it.sub) : null)),
    );
    if (!items.length) {
      list.append(h('li', { class: 'pal-empty' },
        tab === 'pages' || tab === 'all'
          ? (q ? ['no match — ', h('kbd', null, 'shift+enter'), ` creates ~/${normSlug(q) || '?'}`] : S.pages ? 'no pages yet' : 'loading…')
          : tab === 'images' ? (S.images ? 'no images yet — paste one into a page' : 'loading…') : 'no match'));
    }
  }
  function mark() {
    [...list.children].forEach((li, i) => li.classList.toggle('on', i === sel));
    list.children[sel]?.scrollIntoView({ block: 'nearest' });
  }
  function pick(i) {
    const it = items[i];
    if (!it) return;
    close();
    it.run();
  }
  function onKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'n')) { e.preventDefault(); sel = Math.min(items.length - 1, sel + 1); mark(); }
    else if (e.key === 'ArrowUp' || (e.ctrlKey && e.key === 'p')) { e.preventDefault(); sel = Math.max(0, sel - 1); mark(); }
    else if (e.key === 'Enter' && e.shiftKey) {
      e.preventDefault();
      const q = input.value.trim();
      if (!q) return;
      close();
      createPage(q);
    } else if (e.key === 'Enter') { e.preventDefault(); pick(sel); }
    else if (e.key === 'Tab') {
      e.preventDefault();
      const ids = TABS.map((t) => t[0]);
      const cur = ids.indexOf(tab === 'new' ? 'pages' : tab);
      setTab(ids[(cur + (e.shiftKey ? ids.length - 1 : 1)) % ids.length]);
    }
  }
  return { open, close, isOpen, refresh };
})();

async function createPage(name) {
  const slug = name ? normSlug(name) : randomSlug();
  if (!slug) return toast('invalid page name — use a-z 0-9 . _ - /', 'err');
  await go(slug);
  if (!S.token && slug !== 'index') {
    TERM.open();
    TERM.print(`new: log in first to create ~/${slug}`, 'warn');
    return;
  }
  const tryFocus = (n) => { if (canEdit() && ED) ED.focus(); else if (n > 0) setTimeout(() => tryFocus(n - 1), 150); };
  tryFocus(20);
}

// ------------------------------------------------------------------ terminal
const CMDS = {};
function cmd(names, spec) {
  const [name, ...aliases] = names.split(' ');
  CMDS[name] = { ...spec, name };
  for (const a of aliases) CMDS[a] = { ...spec, name, alias: true };
}

const TERM = (() => {
  let root, out, input, ps1;
  let hist = [];
  try { hist = JSON.parse(LS.get('hist', '[]')) || []; } catch {}
  let hi = hist.length;
  let pending = null; // password prompt handler
  let greeted = false;

  function build() {
    out = h('div', { class: 'term-out' });
    ps1 = h('span', { class: 'ps1' });
    input = h('input', { spellcheck: 'false', autocomplete: 'off', autocapitalize: 'off', 'aria-label': 'terminal' });
    root = h('section', { class: 'term', hidden: true },
      h('div', { class: 'term-bar' }, h('span', { class: 'dots' }, h('i'), h('i'), h('i')), h('span', null, `${S.site} — sh`), h('button', { class: 'x', onclick: close }, 'esc ×')),
      out, h('div', { class: 'term-in' }, ps1, input));
    root.addEventListener('mousedown', (e) => { if (e.target === out || e.target === root) setTimeout(() => { if (!getSelection().toString()) input.focus(); }); });
    document.body.append(root);
    input.addEventListener('keydown', onKey);
  }
  function setPs1() {
    if (!ps1) return;
    if (pending) { ps1.replaceChildren(h('span', { class: 'd' }, pending.label)); return; }
    const who = S.user || (S.token ? 'root' : 'guest');
    ps1.replaceChildren(h('span', { class: 'u' + (S.token ? '' : ' g') }, who), '@', h('span', { class: 'h' }, S.site), ':', h('span', { class: 'd' }, '~/' + S.slug), S.token ? '#' : '$');
  }
  function open(focus = true) {
    if (!root) build();
    root.hidden = false;
    setPs1();
    if (!greeted) {
      greeted = true;
      const who = S.user || (S.token ? 'root' : '');
      print([h('span', { class: 'acc' }, S.site), h('span', { class: 'dim' }, who ? ` — hi ${who}. type ` : ' — type '), h('span', { class: 'ok' }, 'help'), h('span', { class: 'dim' }, ' for commands, tab to complete, esc to close')]);
      getPages();
    }
    if (focus) input.focus();
    updateStatus();
  }
  function close() {
    if (!root) return;
    root.hidden = true;
    pending = null;
    input.type = 'text';
    input.blur();
    updateStatus();
  }
  const isOpen = () => !!root && !root.hidden;
  const toggle = () => (isOpen() ? close() : open());

  function print(content, cls = '') {
    if (!root) build();
    if (root.hidden) open(false);
    const ln = h('div', { class: 'ln' + (cls ? ' ' + cls : '') });
    if (Array.isArray(content)) ln.append(...content.map((c) => (c && c.nodeType ? c : document.createTextNode(String(c ?? '')))));
    else if (content && content.nodeType) ln.append(content);
    else ln.textContent = String(content ?? '');
    out.append(ln);
    out.scrollTop = out.scrollHeight;
    return ln;
  }
  const io = {
    out: (x, cls) => print(x, cls),
    err: (x) => print(x, 'err'),
    ok: (x) => print(x, 'ok'),
    dim: (x) => print(x, 'dim'),
    link: (label, fn, cls = 'click') => h('span', { class: cls, onclick: fn }, label),
  };

  function tokenize(line) {
    const args = [];
    let cur = '';
    let q = null;
    let has = false;
    for (const ch of line) {
      if (q) { if (ch === q) q = null; else cur += ch; }
      else if (ch === '"' || ch === "'") { q = ch; has = true; }
      else if (/\s/.test(ch)) { if (cur || has) args.push(cur); cur = ''; has = false; }
      else cur += ch;
    }
    if (cur || has) args.push(cur);
    return args;
  }

  async function run(line, { quiet = false } = {}) {
    line = String(line).trim();
    if (!line) return;
    if (!quiet) {
      if (!isOpen()) open(false);
      setPs1();
      print([ps1.cloneNode(true), ' ', h('span', { class: 'cmd' }, line)]);
    }
    const [name, ...args] = tokenize(line);
    const c = CMDS[name];
    if (!c) return print(`${name}: command not found — try help`, 'err');
    if (c.auth && !S.token) return print(`${name}: login required (run: login)`, 'err');
    try {
      await c.run(args, io);
    } catch (e) {
      print(`${name}: ${e.message}`, 'err');
    }
    setPs1();
  }

  function complete() {
    const v = input.value;
    const parts = v.split(/\s+/);
    const last = parts[parts.length - 1];
    let cands;
    if (parts.length === 1) cands = Object.keys(CMDS).filter((n) => n.startsWith(last));
    else if (['rmimg'].includes(parts[0])) cands = (S.images || []).map((i) => i.file).filter((s) => s.startsWith(last));
    else if (parts[0] === 'set' && parts[1] === 'lang') cands = LANG_OPTS.map(([l]) => l).filter((l) => l !== 'detect' && l.startsWith(last));
    else cands = (S.pages || []).map((p) => p.slug).filter((s) => s.startsWith(last));
    if (!cands.length) return;
    if (cands.length === 1) {
      parts[parts.length - 1] = cands[0];
      input.value = parts.join(' ') + ' ';
      return;
    }
    let pre = cands[0];
    for (const c of cands) while (!c.startsWith(pre)) pre = pre.slice(0, -1);
    if (pre.length > last.length) {
      parts[parts.length - 1] = pre;
      input.value = parts.join(' ');
    } else print(cands.slice(0, 60).join('  '), 'dim');
  }

  async function onKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); close(); return; }
    if (e.key === 'Tab') { e.preventDefault(); if (!pending) complete(); return; }
    if (e.ctrlKey && e.key.toLowerCase() === 'l') { e.preventDefault(); out.replaceChildren(); return; }
    if (e.ctrlKey && e.key.toLowerCase() === 'c') {
      if (input.selectionStart !== input.selectionEnd) return;
      e.preventDefault();
      print([ps1.cloneNode(true), ' ', input.value + '^C']);
      input.value = '';
      if (pending) { pending = null; input.type = 'text'; setPs1(); }
      return;
    }
    if (e.key === 'ArrowUp' && !pending) { e.preventDefault(); if (hi > 0) { hi--; input.value = hist[hi] || ''; } return; }
    if (e.key === 'ArrowDown' && !pending) { e.preventDefault(); if (hi < hist.length) { hi++; input.value = hist[hi] || ''; } return; }
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const line = input.value;
    input.value = '';
    if (pending) {
      const p = pending;
      pending = null;
      input.type = 'text';
      print([h('span', { class: 'dim' }, p.label + ' '), '•'.repeat(Math.min(line.length, 24))]);
      await p.done(line);
      setPs1();
      return;
    }
    if (line.trim()) {
      if (hist[hist.length - 1] !== line) hist.push(line);
      hist = hist.slice(-200);
      hi = hist.length;
      LS.set('hist', JSON.stringify(hist));
    }
    if (!line.trim()) return print([ps1.cloneNode(true)]);
    await run(line);
  }

  function ask(label, done) {
    open();
    pending = { label, done };
    input.type = 'password';
    setPs1();
    input.focus();
  }

  return { open, close, toggle, isOpen, print, run, ask, setPs1, get input() { return input; } };
})();

// ------------------------------------------------------------------ commands
const pad = (s, n) => String(s).padEnd(n);
const pageLink = (slug, label = slug, hash = '') => h('span', { class: 'click', onclick: () => go(slug, { hash }) }, label);
const resolve = (arg) => {
  if (!arg || arg === '.') return { slug: S.slug, rev: S.rev };
  if (arg === '~' || arg === '/') return { slug: 'index', rev: null };
  if (arg === '..') return { slug: S.slug.includes('/') ? S.slug.split('/').slice(0, -1).join('/') : 'index', rev: null };
  const r = parseRef(arg);
  if (!r.slug) throw new Error(`invalid page name: ${arg}`);
  return r;
};
const refStr = (r) => r.slug + (r.rev != null ? '@' + r.rev : '');

cmd('help ?', {
  desc: 'list commands', pal: true, prints: true,
  run(_, io) {
    io.out([h('span', { class: 'acc' }, 'commands'), h('span', { class: 'dim' }, '  (page = name, name@rev, ~, ..)')]);
    for (const c of Object.values(CMDS)) {
      if (c.alias) continue;
      const aliases = Object.values(CMDS).filter((x) => x.alias && x.name === c.name).map((x) => Object.keys(CMDS).find((k) => CMDS[k] === x));
      io.out([h('span', { class: 'ok' }, pad(c.name, 9)), h('span', { class: 'cy' }, pad(c.usage || '', 22)), h('span', { class: 'dim' }, c.desc + (aliases.length ? `  (${aliases.join(', ')})` : ''))]);
    }
    io.out('');
    io.out([h('span', { class: 'acc' }, 'keys'), h('span', { class: 'dim' }, '  ctrl+k palette · ` terminal · e edit · n new · / search · g home · r raw · y copy link · h history · w wrap · ? help')]);
    io.out(h('span', { class: 'dim' }, '      notes: enter new item · "- " list · "[] " checklist · "# " heading · ``` code · right-click selected text to format'));
    io.out(h('span', { class: 'dim' }, '      everything saves live · ctrl+s saves a revision · alt+p preview (code) · paste or drop images'));
  },
});
cmd('ls ll', {
  usage: '[-l] [prefix]', desc: 'list pages', pal: true, prints: true,
  async run(args, io) {
    const long = args.some((a) => /^-[a-z]*l/.test(a));
    const prefix = args.find((a) => !a.startsWith('-')) || '';
    const pages = (await getPages(true)).filter((p) => p.slug.startsWith(prefix));
    if (!pages.length) return io.dim(prefix ? `no pages under ${prefix}` : 'no pages yet');
    if (!long) {
      const line = [];
      pages.forEach((p, i) => { if (i) line.push('  '); line.push(pageLink(p.slug)); });
      return io.out(line);
    }
    io.dim(`${pad('vis', 9)}${pad('lang', 9)}${pad('rev', 5)}${pad('size', 9)}${pad('by', 9)}${pad('updated', 10)}page`);
    for (const p of pages) {
      io.out([h('span', { class: p.vis === 'public' ? 'ok' : p.vis === 'private' ? 'err' : 'warn' }, pad(p.vis, 9)),
        pad(langLabel(p.lang), 9), pad(p.rev, 5), pad(fmtSize(p.size), 9), h('span', { class: 'cy' }, pad(p.author || '—', 9)), h('span', { class: 'dim' }, pad(ago(p.updated), 10)), pageLink(p.slug),
        p.title ? h('span', { class: 'dim' }, '  ' + p.title) : '', p.expires ? h('span', { class: 'warn' }, '  exp ' + ago(p.expires)) : '', p.burn ? h('span', { class: 'err' }, '  burn') : '']);
    }
    io.dim(`${pages.length} page${pages.length === 1 ? '' : 's'}`);
  },
});
CMDS.ll.run = (args, io) => CMDS.ls.run(['-l', ...args], io);

cmd('open cd', {
  usage: '<page>', desc: 'open a page',
  async run(args) {
    if (args[0] === '-') return history.back();
    await go(refStr(resolve(args[0] || '~')));
  },
});
cmd('home', { desc: 'go to the main page', pal: true, key: 'g', run: () => go('index') });
cmd('cat', {
  usage: '[page]', desc: 'print a page', prints: true,
  async run(args, io) {
    const r = resolve(args[0]);
    const here = r.slug === S.slug && r.rev == null && S.rev == null && S.doc;
    const content = here ? currentText() : (await api('pages/' + enc(r.slug) + (r.rev != null ? '@' + r.rev : ''))).content;
    const lines = content.split('\n');
    for (const l of lines.slice(0, 3000)) io.out(l);
    if (lines.length > 3000) io.dim(`… ${lines.length - 3000} more lines (use raw)`);
  },
});
cmd('new touch', { usage: '[name]', desc: 'create a page (random id if no name)', pal: true, key: 'n', run: (args) => createPage(args.join('-')) });
cmd('edit vi vim nano', {
  usage: '[page]', desc: 'edit the current or a named page', pal: true, key: 'e',
  async run(args) {
    if (args[0]) {
      const r = resolve(args[0]);
      if (r.slug !== S.slug || S.rev != null) return createPage(r.slug);
    }
    TERM.close();
    startEdit();
  },
});
cmd('save w', { desc: 'save a revision now (edits also save live)', key: 'ctrl+s', run: () => { ED?.flushAll?.(); LIVE.save(); } });
cmd('wq x', { desc: 'save a revision and close the terminal', key: '', run: () => { ED?.flushAll?.(); LIVE.save(); TERM.close(); } });
cmd('q', { usage: '[!]', desc: 'close the terminal', run: () => TERM.close() });
CMDS['q!'] = { ...CMDS.q, alias: true };
cmd('rm', {
  usage: '<page> [-f]', desc: 'delete a page and its history', auth: true, prints: true,
  async run(args, io) {
    const name = args.find((a) => !a.startsWith('-'));
    if (!name) return io.err('usage: rm <page> [-f]');
    const r = resolve(name);
    if (!args.includes('-f') && !confirm(`Delete ~/${r.slug} and all its revisions?`)) return io.dim('aborted');
    await api('pages/' + enc(r.slug), { method: 'DELETE' });
    touchPages({ slug: r.slug, deleted: true });
    CACHE.drop(r.slug);
    io.ok(`removed ~/${r.slug}`);
    if (r.slug === S.slug) go('index');
  },
});
async function moveOrCopy(kind, args, io) {
  if (!args.length) return io.err(`usage: ${kind === 'move' ? 'mv' : 'cp'} [from] <to>`);
  const from = args.length > 1 ? resolve(args[0]).slug : S.slug;
  const to = resolve(args[args.length - 1]).slug;
  const r = await api(kind, { method: 'POST', json: { from, to } });
  if (kind === 'move') { touchPages({ slug: from, deleted: true }); CACHE.drop(from); }
  touchPages(infoFrom(to, r.meta));
  io.ok(`${kind === 'move' ? 'moved' : 'copied'} ~/${from} → `);
  io.out(pageLink(to, '~/' + to));
  if (kind === 'move' && from === S.slug) go(to);
}
cmd('mv', { usage: '[from] <to>', desc: 'rename a page (keeps history)', auth: true, prints: true, run: (a, io) => moveOrCopy('move', a, io) });
cmd('cp', { usage: '[from] <to>', desc: 'duplicate a page', auth: true, prints: true, run: (a, io) => moveOrCopy('copy', a, io) });
cmd('history log', {
  usage: '[page]', desc: 'list revisions', pal: true, key: 'h', prints: true,
  async run(args, io) {
    const r = resolve(args[0]);
    const d = await api('history/' + enc(r.slug));
    io.dim(`history of ~/${r.slug}`);
    for (const v of d.revisions) {
      const target = v.current ? r.slug : `${r.slug}@${v.rev}`;
      io.out([
        io.link(pad('rev ' + v.rev, 9), () => go(target)),
        h('span', { class: 'dim' }, pad(fmtSize(v.size), 10) + pad(ago(v.updated), 12)),
        h('span', { class: 'cy' }, pad(v.author || '', 10)),
        v.current
          ? h('span', { class: 'ok' }, 'current')
          : h('span', null, io.link('diff', async () => { if (S.slug !== r.slug) await go(r.slug); TERM.run(`diff ${v.rev}`); })),
      ]);
    }
    if (d.revisions.length === 1) io.dim('no older revisions yet · ctrl+s in the editor saves one');
  },
});
cmd('restore', {
  usage: '<rev>', desc: 'restore an old revision of this page', auth: true, prints: true,
  async run(args, io) {
    const rev = Number(args[0] || S.page?.meta?.r);
    if (!rev) return io.err('usage: restore <rev>');
    const old = await api(`pages/${enc(S.slug)}@${rev}`);
    const r = await api('pages/' + enc(S.slug), { method: 'PUT', json: { content: old.content, lang: old.meta.l } });
    io.ok(`restored rev ${rev} as rev ${r.meta.r}`);
    go(S.slug);
  },
});
cmd('diff', {
  usage: '<rev> [rev2]', desc: 'diff a revision against latest (or rev2)', prints: true,
  async run(args, io) {
    const a = Number(args[0]);
    if (!a) return io.err('usage: diff <rev> [rev2]');
    const b = args[1] ? Number(args[1]) : null;
    const [da, db] = await Promise.all([api(`pages/${enc(S.slug)}@${a}`), api(`pages/${enc(S.slug)}` + (b ? '@' + b : ''))]);
    const d = diffLines(da.content.split('\n'), db.content.split('\n'));
    if (!d) return io.err('too large to diff here');
    io.out([h('span', { class: 'del' }, `--- ~/${S.slug}@${a}`)]);
    io.out([h('span', { class: 'add' }, `+++ ~/${S.slug}@${db.meta.r}`)]);
    const show = new Set();
    d.forEach(([t], i) => { if (t !== ' ') for (let k = i - 2; k <= i + 2; k++) show.add(k); });
    if (!show.size) return io.dim('no differences');
    let gap = false;
    d.forEach(([t, l], i) => {
      if (!show.has(i)) { if (!gap) io.dim('…'); gap = true; return; }
      gap = false;
      io.out(t + ' ' + l, t === '+' ? 'add' : t === '-' ? 'del' : 'dim');
    });
  },
});
function diffLines(a, b) {
  const n = a.length;
  const m = b.length;
  if (n * m > 6e6) return null;
  const W = m + 1;
  const dp = new Uint32Array((n + 1) * W);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i * W + j] = a[i] === b[j] ? dp[(i + 1) * W + j + 1] + 1 : Math.max(dp[(i + 1) * W + j], dp[i * W + j + 1]);
  const out = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push([' ', a[i]]); i++; j++; }
    else if (dp[(i + 1) * W + j] >= dp[i * W + j + 1]) out.push(['-', a[i++]]);
    else out.push(['+', b[j++]]);
  }
  while (i < n) out.push(['-', a[i++]]);
  while (j < m) out.push(['+', b[j++]]);
  return out;
}
cmd('grep find', {
  usage: '<text>', desc: 'search inside all pages', prints: true,
  async run(args, io) {
    const q = args.join(' ');
    if (q.length < 2) return io.err('usage: grep <text>');
    const d = await api('grep?q=' + encodeURIComponent(q));
    if (!d.hits.length) return io.dim('no matches');
    for (const hit of d.hits) {
      io.out([pageLink(hit.slug, hit.slug, hit.line ? '#L' + hit.line : ''), h('span', { class: 'dim' }, hit.line ? `:${hit.line}: ` : ': '), hit.text]);
    }
  },
});
cmd('raw', { usage: '[page]', desc: 'open raw text in a new tab', pal: true, key: 'r', run: (args) => { const r = resolve(args[0]); window.open(rawUrl(r.slug, r.rev), '_blank'); } });
cmd('preview', { desc: 'open the rendered preview of a code page', pal: true, key: 'alt+p', run: () => openPreview() });
cmd('detect', {
  desc: 'detect the language of this page and switch to it', pal: true, prints: true,
  async run(_, io) {
    const l = await detectLang(currentText());
    if (!l) return io.err('nothing to detect');
    io.ok(`looks like ${langLabel(l)}`);
    if (canEdit() && l !== (S.doc?.lang || '') && !(l === 'text' && S.doc?.kind === 'note')) LIVE.setLang(l);
  },
});
cmd('url share yank', {
  usage: '[page]', desc: 'copy the link to a page', pal: true, key: 'y',
  run: (args) => { const r = resolve(args[0]); copy(location.origin + urlFor(r.slug, r.rev), 'link copied'); },
});
cmd('dl download', { usage: '[page]', desc: 'download the page as a file', pal: true, run: (args) => { const r = resolve(args[0]); location.href = rawUrl(r.slug, r.rev) + '?dl'; } });
cmd('curl', {
  desc: 'show curl / CLI usage for this site', pal: true, prints: true,
  run(_, io) {
    const o = location.origin;
    const T = '-H "Authorization: Bearer $EDGEBIN_TOKEN"';
    io.dim('# read a page (curl gets plain text automatically)');
    io.out(`curl ${o}/${S.slug === 'index' ? '' : S.slug}`);
    io.dim('# new random paste from a file or a pipe');
    io.out(`curl ${T} --data-binary @notes.txt ${o}/`);
    io.out(`dmesg | curl ${T} --data-binary @- "${o}/?lang=text&exp=1d"`);
    io.dim('# create / replace a named page');
    io.out(`curl ${T} -T nginx.conf "${o}/configs/nginx?lang=nginx&vis=private"`);
    io.dim('# upload an image');
    io.out(`curl ${T} --data-binary @shot.png ${o}/api/upload`);
    io.dim('# or use bin/ebin from the repo:  echo hi | ebin   ·   ebin file.py   ·   ebin -n notes/todo todo.md');
  },
});
cmd('upload img', { desc: 'upload image(s)', pal: true, run: () => { if (!canUpload()) return TERM.print('upload: login required', 'err'); filePick.click(); } });
cmd('images', {
  desc: 'list uploaded images', pal: true, auth: true, prints: true,
  async run(_, io) {
    const imgs = await getImages(true);
    if (!imgs.length) return io.dim('no images yet');
    for (const i of imgs) {
      io.out([io.link(pad(i.file, 18), () => useImage(i)), h('span', { class: 'dim' }, pad(fmtSize(i.size), 10) + pad(ago(i.uploaded), 10)), h('span', { class: 'cy' }, pad(i.by || '', 9)), i.name, '  ', h('a', { href: i.path, target: '_blank' }, 'open')]);
    }
    io.dim(`${imgs.length} image(s) · click a name to ${canEdit() ? 'insert it' : 'copy its markdown'}`);
  },
});
cmd('rmimg', {
  usage: '<file>', desc: 'delete an uploaded image', auth: true, prints: true,
  async run(args, io) {
    if (!args[0]) return io.err('usage: rmimg <id.ext>');
    const file = args[0].replace(/^.*\/i\//, '');
    if (!confirm(`Delete image ${file}?`)) return io.dim('aborted');
    await api('images/' + encodeURIComponent(file), { method: 'DELETE' });
    S.images = null;
    io.ok('deleted ' + file);
  },
});
cmd('set', {
  usage: '<lang|vis|exp|burn|title> <v>', desc: 'change page settings', auth: true, prints: true,
  async run(args, io) {
    const [key, ...rest] = args;
    const val = rest.join(' ');
    const map = { lang: 'lang', vis: 'visibility', visibility: 'visibility', exp: 'expires', expire: 'expires', expires: 'expires', burn: 'burn', title: 'title' };
    if (!map[key] || (!val && key !== 'title')) return io.err('usage: set lang py | set vis public|unlisted|private | set exp 1h|1d|1w|never | set burn on|off | set title text');
    if (key === 'lang' && canEdit()) { LIVE.setLang(val === 'note' ? 'md' : val); return io.ok(`~/${S.slug}: lang = ${val}`); }
    if (!S.page && !S.doc) return io.err('no page here');
    const body = { [map[key]]: key === 'burn' ? ['on', 'true', '1', 'yes'].includes(val) : val };
    const r = await api('pages/' + enc(S.slug), { method: 'PUT', json: body });
    onSaved({ meta: r.meta });
    io.ok(`~/${S.slug}: ${key} = ${key.startsWith('exp') ? (r.meta.x ? 'expires ' + ago(r.meta.x) : 'never') : val || '(none)'}`);
    if (key === 'burn') go(S.slug, { push: false });
  },
});
cmd('stat info', {
  usage: '[page]', desc: 'show page details', prints: true,
  async run(args, io) {
    const r = resolve(args[0]);
    const here = r.slug === S.slug && S.page && r.rev === S.rev;
    const d = here ? { ...S.page, content: currentText() } : await api('pages/' + enc(r.slug) + (r.rev != null ? '@' + r.rev : ''));
    const m = d.meta || {};
    const row = (k, v, cls) => io.out([h('span', { class: 'dim' }, pad(k, 10)), h('span', { class: cls || '' }, String(v))]);
    row('page', '~/' + r.slug);
    row('title', m.t || '—');
    row('lang', langLabel(S.doc && here ? S.doc.lang : m.l));
    row('vis', m.v, m.v === 'public' ? 'ok' : m.v === 'private' ? 'err' : 'warn');
    row('rev', m.r + (m.latest ? ` of ${m.latest}` : ''));
    row('size', `${fmtSize(m.s || 0)} · ${d.content.split('\n').length} lines`);
    row('edited by', m.a || '—');
    row('created', fmtDate(m.c));
    row('updated', `${fmtDate(m.u)} (${ago(m.u)})`);
    row('expires', m.x ? `${fmtDate(m.x)} (${ago(m.x)})` : 'never');
    row('burn', m.b ? 'yes' : 'no');
    if (here && LIVE.st.peers.length) row('here now', LIVE.st.peers.map((p) => p.name).join(', '));
    row('raw', location.origin + rawUrl(r.slug, r.rev));
  },
});
function logoutLocal(msg) {
  S.token = '';
  S.user = '';
  LS.set('token', null);
  LS.set('user', null);
  S.pages = null;
  S.images = null;
  if (msg) toast(msg, 'err');
  updateStatus();
  TERM.setPs1();
}
cmd('login', {
  usage: '[token]', desc: 'log in with your token', pal: true, prints: true,
  async run(args, io) {
    const check = async (t) => {
      t = t.trim().replace(/^(['"`])(.*)\1$/s, '$2').trim();
      if (!t) return io.dim('aborted');
      const prevTok = S.token;
      S.token = t;
      let who;
      try { who = await api('whoami'); } catch (e) { S.token = prevTok; return io.err('login: ' + e.message); }
      if (!who.authed) {
        S.token = prevTok;
        if (who.configured) io.err(`login: that token doesn't match any user (the worker has tokens for: ${(who.users || []).join(', ')})`);
        else io.err('login: the worker has no user tokens — add Secrets named TOKEN_BUNNXR and TOKEN_SANJI (Settings → Variables and Secrets), then deploy');
        if (who.tooShort?.length) io.err(`login: ignored because shorter than 8 characters: ${who.tooShort.join(', ')}`);
        return;
      }
      LS.set('token', t);
      S.user = who.user || 'root';
      LS.set('user', S.user);
      S.pages = null;
      S.images = null;
      io.ok(`logged in as ${S.user} — token kept in this browser (logout to forget it)`);
      if (S.needAuth || S.burnGate || S.notFound) await loadPage();
      TERM.setPs1();
      render();
      // join the room again with the token, so you can edit
      if (!S.page?.meta?.b && S.rev == null) LIVE.connect(S.slug);
    };
    if (args[0]) return check(args[0]);
    TERM.ask('token:', check);
  },
});
cmd('logout', {
  desc: 'forget the token in this browser', pal: true, prints: true,
  run(_, io) {
    ED?.flushAll?.();
    logoutLocal();
    for (const k of Object.keys(localStorage)) if (k.startsWith('eb.doc:')) localStorage.removeItem(k);
    io.ok('logged out');
    if (S.page?.meta?.v === 'private') { S.page = null; S.doc = null; S.needAuth = true; render(); }
    LIVE.reconnect();
  },
});
cmd('whoami', {
  desc: 'who am i', prints: true,
  async run(_, io) {
    const w = await api('whoami');
    if (w.authed && w.user && w.user !== S.user) { S.user = w.user; LS.set('user', w.user); TERM.setPs1(); updateStatus(); }
    io.out(w.authed
      ? [h('span', { class: 'ok' }, w.user || 'root'), h('span', { class: 'dim' }, ` @ ${w.site} · uploads up to ${w.maxUploadMB} MB`)]
      : [h('span', { class: 'warn' }, 'guest'), h('span', { class: 'dim' }, ` — the main page is open to you (images up to ${w.guestUploadMB} MB) · run login to edit other pages`)]);
  },
});
cmd('who', {
  desc: 'who is on this page right now', prints: true,
  run(_, io) {
    if (!LIVE.st.peers.length) return io.dim(LIVE.st.status === 'live' ? 'just you' : 'not connected');
    for (const p of LIVE.st.peers) io.out([h('span', { style: `color:${p.color}` }, '● ' + pad(p.name, 14)), h('span', { class: 'dim' }, p.cid === LIVE.st.me?.cid ? 'you' : p.edit ? 'editing' : 'viewing')]);
  },
});
cmd('theme', {
  usage: '[dark|light]', desc: 'switch colour theme', pal: true,
  run(args) {
    const cur = document.documentElement.dataset.theme || 'dark';
    const t = args[0] || (cur === 'dark' ? 'light' : 'dark');
    document.documentElement.dataset.theme = t;
    LS.set('theme', t);
  },
});
cmd('wrap', {
  desc: 'toggle line wrap for code', pal: true, key: 'w',
  run() {
    S.wrap = !S.wrap;
    LS.set('wrap', S.wrap ? '1' : '0');
    view.querySelector('.codeview')?.classList.toggle('wrap', S.wrap);
    ED?.setWrap?.(S.wrap);
  },
});
cmd('export', {
  desc: 'download every page as JSON (backup)', pal: true, auth: true, prints: true,
  async run(_, io) {
    const r = await fetch('/api/export', { headers: { authorization: 'Bearer ' + S.token } });
    if (!r.ok) throw new Error(r.status + ' ' + r.statusText);
    const blob = await r.blob();
    const a = h('a', { href: URL.createObjectURL(blob), download: `${S.site}-export-${new Date().toISOString().slice(0, 10)}.json` });
    document.body.append(a);
    a.click();
    a.remove();
    io.ok(`exported ${fmtSize(blob.size)}`);
  },
});
cmd('clear cls', { desc: 'clear the terminal', run: () => { const o = document.querySelector('.term-out'); if (o) o.replaceChildren(); } });
cmd('date', { desc: 'print the date', prints: true, run: (_, io) => io.out(new Date().toString()) });
cmd('echo', { usage: '<text>', desc: 'print text', prints: true, run: (a, io) => io.out(a.join(' ')) });
cmd('exit', { desc: 'close the terminal', run: () => TERM.close() });

// ------------------------------------------------------------------ global keys, paste & drop
document.addEventListener('keydown', (e) => {
  const mod = e.ctrlKey || e.metaKey;
  const k = e.key.toLowerCase();
  if (mod && (k === 'k' || (k === 'p' && !e.shiftKey && !e.altKey && !PAL.isOpen()))) {
    e.preventDefault();
    PAL.isOpen() ? PAL.close() : PAL.open('pages');
    return;
  }
  if (e.ctrlKey && (e.key === '`' || e.code === 'Backquote')) { e.preventDefault(); TERM.toggle(); return; }
  if (e.altKey && k === 'p' && S.doc?.kind === 'code') { e.preventDefault(); openPreview(); return; }
  if (PAL.isOpen() || document.querySelector('.modal-back')) return;
  if (e.key === 'Escape' && ctxEl) { closeCtx(); return; }
  const a = document.activeElement;
  const typing = a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable);
  if (mod && k === 's' && !typing) { e.preventDefault(); if (canEdit()) LIVE.save(); return; }
  if (typing || mod || e.altKey) return;
  if (a && a.closest?.('.blk.t-img, .blk.t-hr')) return;
  switch (e.key) {
    case '`': case '~': e.preventDefault(); TERM.toggle(); break;
    case ':': e.preventDefault(); TERM.open(); break;
    case '/': e.preventDefault(); PAL.open('pages'); break;
    case 'e': e.preventDefault(); startEdit(); break;
    case 'n': e.preventDefault(); PAL.open('new'); break;
    case 'g': e.preventDefault(); go('index'); break;
    case 'r': if (S.page) window.open(rawUrl(), '_blank'); break;
    case 'y': copy(location.origin + urlFor(S.slug, S.rev), 'link copied'); break;
    case 'h': TERM.open(); TERM.run('history'); break;
    case 'w': CMDS.wrap.run([]); break;
    case '?': TERM.open(); TERM.run('help'); break;
    case 'Escape': if (TERM.isOpen()) TERM.close(); break;
  }
});

// paste an image anywhere outside an editor -> into the page (if you can edit it), else upload
// and copy the link: an instant image host
document.addEventListener('paste', (e) => {
  const a = document.activeElement;
  if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.isContentEditable)) return;
  const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
  if (files.length && canUpload()) { e.preventDefault(); uploadFiles(files); }
});
document.addEventListener('dragover', (e) => { if (canUpload() && e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
document.addEventListener('drop', (e) => {
  if (!canUpload()) return;
  const files = [...(e.dataTransfer?.files || [])].filter((f) => f.type.startsWith('image/'));
  if (files.length) { e.preventDefault(); uploadFiles(files); }
});
window.addEventListener('beforeunload', (e) => {
  ED?.flushAll?.();
  if (LIVE.unsent()) { e.preventDefault(); e.returnValue = ''; }
});

// ------------------------------------------------------------------ boot
(async () => {
  if (S.token && (S.needAuth || S.burnGate)) await loadPage();
  if (S.page?.current && S.rev == null) CACHE.put(S.slug, S.page);
  render();
  applyHash(true);
  if (!S.invalid && S.rev == null && !S.page?.meta?.b && !S.burnGate && !(S.needAuth && !S.token)) LIVE.connect(S.slug);
  if (S.token) {
    api('whoami').then((w) => {
      if (!w.authed) {
        logoutLocal('saved token was rejected — logged out');
        LIVE.reconnect();
      } else if (w.user && w.user !== S.user) {
        S.user = w.user;
        LS.set('user', w.user);
        updateStatus();
        TERM.setPs1();
      }
    }).catch(() => {});
  }
})();
