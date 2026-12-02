// edgebin UI — viewer, editor, command palette (ctrl+k) and terminal (`).
(() => {
  'use strict';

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
    site: boot.site || 'edgebin',
    hljsUrl: boot.hljs || '',
    maxUploadMB: boot.maxUploadMB || 25,
    defaultVis: boot.defaultVis || 'unlisted',
    token: LS.get('token', ''),
    slug: boot.slug || 'index',
    rev: boot.rev ?? null,
    page: boot.page || null,
    notFound: !!boot.notFound,
    needAuth: !!boot.needAuth,
    burnGate: !!boot.burnGate,
    burned: false,
    invalid: boot.slug === null,
    mode: 'view',
    isNew: false,
    pages: null,
    pagesAt: 0,
    images: null,
    wrap: LS.get('wrap') === '1',
    split: LS.get('split') !== '0',
    edWrap: LS.get('edwrap') === '1',
  };
  let E = null; // editor state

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
  const isMd = (l) => !l || l === 'md' || l === 'markdown';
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
    } catch (e) {
      S.pages = S.pages || [];
    }
    return S.pages;
  }
  function touchPages(info) {
    if (!S.pages) return;
    S.pages = S.pages.filter((p) => p.slug !== info.slug);
    if (!info.deleted) S.pages.unshift(info);
  }
  const infoFrom = (slug, m) => ({ slug, title: m.t || '', lang: m.l || 'md', vis: m.v, rev: m.r, updated: m.u, size: m.s, expires: m.x, burn: !!m.b });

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

  // ------------------------------------------------------------------ syntax highlighting (lazy)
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
  const HL_ALIAS = { md: 'markdown', sh: 'bash', zsh: 'bash', py: 'python', js: 'javascript', ts: 'typescript', rs: 'rust', rb: 'ruby', yml: 'yaml', ps1: 'powershell', kt: 'kotlin', toml: 'ini', conf: 'nginx', 'c++': 'cpp', 'c#': 'csharp', cs: 'csharp' };
  const hlName = (l) => (['text', 'txt', 'plain', 'csv', ''].includes(l || '') ? null : HL_ALIAS[l] || l);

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
  const userBtn = h('button', { class: 'ib user', title: 'login / whoami', onclick: () => { TERM.open(); TERM.run(S.token ? 'whoami' : 'login'); } }, svg('user'));
  const top = h('header', { class: 'top' },
    h('a', { class: 'brand', href: '/' }, S.site),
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
  document.title = `${S.page?.meta?.t || S.slug} · ${S.site}`;

  // ------------------------------------------------------------------ navigation
  async function go(ref, { push = true, hash = '' } = {}) {
    if (S.mode === 'edit' && !leaveEdit()) return;
    const { slug, rev } = parseRef(ref);
    if (!slug) return toast('invalid page name: ' + ref, 'err');
    Object.assign(S, { slug, rev, page: null, notFound: false, needAuth: false, burnGate: false, burned: false, invalid: false, mode: 'view' });
    if (push) history.pushState(null, '', urlFor(slug, rev) + hash);
    await loadPage();
    render();
    if (hash) applyHash(true);
    else window.scrollTo(0, 0);
  }

  async function loadPage({ reveal = false } = {}) {
    try {
      // burn-after-read pages are only fetched when the reader asks (or when you're the owner)
      if (S.burnGate && !reveal && !S.token) return;
      const d = await api('pages/' + enc(S.slug) + (S.rev != null ? '@' + S.rev : ''));
      S.page = { slug: d.slug, content: d.content, meta: d.meta, current: d.current };
      if (S.page.meta.b && !S.token) S.burned = true;
      S.needAuth = S.burnGate = S.notFound = false;
    } catch (e) {
      if (e.status === 404) {
        S.notFound = true;
        S.needAuth = false;
        S.burnGate = false;
      } else toast(e.message, 'err');
    }
  }

  window.addEventListener('popstate', () => {
    const ref = decodeURIComponent(location.pathname.slice(1)) || 'index';
    go(ref, { push: false, hash: location.hash });
  });

  // ------------------------------------------------------------------ rendering
  function render() {
    document.body.classList.toggle('editing', S.mode === 'edit');
    view.replaceChildren();
    if (S.mode === 'edit') renderEdit();
    else renderView();
    document.title = `${S.page?.meta?.t || S.slug} · ${S.site}`;
    updateStatus();
  }

  function crumbs(slug) {
    const segs = slug.split('/');
    const out = [h('span', { class: 'tilde' }, '~')];
    segs.forEach((seg, i) => {
      const path = segs.slice(0, i + 1).join('/');
      out.push(h('span', { class: 'sep' }, '/'), h('a', { href: urlFor(path) }, seg));
    });
    return h('div', { class: 'crumbs' }, out);
  }

  function pageHead() {
    const p = S.page;
    const m = p?.meta;
    const meta = m
      ? h('div', { class: 'meta' },
          h('span', null, m.l || 'md'),
          h('span', null, 'rev ' + m.r),
          h('span', null, fmtSize(m.s || 0)),
          h('span', { class: 'vis-' + m.v }, m.v),
          h('span', { title: fmtDate(m.u) }, ago(m.u)),
          m.x ? h('span', { class: 'exp', title: fmtDate(m.x) }, 'expires ' + ago(m.x)) : null,
          m.b ? h('span', { class: 'exp' }, 'burn-after-read') : null)
      : null;
    const actions = p && S.burned
      ? h('div', { class: 'actions' }, h('button', { onclick: () => copy(p.content, 'content copied') }, 'copy'))
      : p
      ? h('div', { class: 'actions' },
          h('a', { href: rawUrl(), target: '_blank' }, 'raw'),
          h('button', { onclick: () => copy(p.content, 'content copied') }, 'copy'),
          h('button', { onclick: () => { TERM.open(); TERM.run('history'); } }, 'history'),
          S.token && p.current ? h('button', { onclick: () => startEdit() }, 'edit') : null)
      : null;
    return h('div', { class: 'pagehead' }, crumbs(S.slug), meta, actions);
  }

  const kbd = (k) => h('kbd', null, k);
  const banner = (cls, ...kids) => h('div', { class: 'banner ' + cls }, ...kids);
  const linkBtn = (label, fn) => h('button', { onclick: fn }, label);

  function renderView() {
    const p = S.page;
    if (S.invalid) {
      view.append(h('div', { class: 'empty' }, h('div', { class: 'big' }, 'invalid page name'), 'names: a-z 0-9 . _ - and / for sub-pages'));
      return;
    }
    view.append(pageHead());

    if (S.burnGate) {
      view.append(h('div', { class: 'empty' },
        h('div', { class: 'big' }, `~/${S.slug} will self-destruct after you read it.`),
        h('div', null, 'once revealed it is deleted from the server. '),
        h('p', null, h('button', { class: 'btn primary', onclick: async () => { await loadPage({ reveal: true }); render(); } }, 'reveal & burn'))));
      return;
    }
    if (S.burned) view.append(banner('red', 'burn-after-read: this paste has just been deleted from the server. copy it now if you need it.'));
    if (p && !p.current) {
      view.append(banner('blue', `viewing rev ${p.meta.r} of ${p.meta.latest} · `, linkBtn('go to latest', () => go(S.slug)),
        S.token ? [' · ', linkBtn('restore this revision', () => TERM.open() || TERM.run('restore ' + p.meta.r))] : null,
        ' · ', linkBtn('diff with latest', () => { TERM.open(); TERM.run('diff ' + p.meta.r); })));
    }
    if (S.needAuth) {
      view.append(h('div', { class: 'empty' },
        h('div', { class: 'big' }, `~/${S.slug} is private.`),
        h('div', null, 'open the terminal and run ', h('span', { class: 'prompt' }, 'login'), ' to view it.'),
        h('p', null, h('button', { class: 'btn', onclick: () => { TERM.open(); TERM.run('login'); } }, 'login'))));
      return;
    }
    if (!p) {
      const isIndex = S.slug === 'index';
      view.append(h('div', { class: 'empty' },
        h('div', { class: 'big' }, isIndex && !S.token ? 'fresh install — nothing here yet.' : `~/${S.slug}: no such page`),
        S.token
          ? h('div', null, 'press ', kbd('e'), ' to create it · ', kbd('ctrl+k'), ' to open another page · ', kbd('`'), ' terminal')
          : h('div', null, isIndex ? ['press ', kbd('`'), ' and run ', h('span', { class: 'prompt' }, 'login'), ' with your ADMIN_TOKEN, then ', kbd('e'), ' to write the main page.'] : ['', kbd('ctrl+k'), ' to search pages · ', kbd('`'), ' for the terminal']),
        h('div', { style: 'margin-top:14px' }, h('span', { class: 'prompt' }, '$ '), h('span', { class: 'cursor' }))));
      return;
    }
    view.append(isMd(p.meta.l) ? renderMd(p.content) : renderCode(p.content, p.meta.l));
  }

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
    for (let i = a; i <= b; i++) document.getElementById('L' + i)?.classList.add('hl');
    if (scroll) document.getElementById('L' + a)?.scrollIntoView({ block: 'center' });
  }

  // ------------------------------------------------------------------ editor
  const LANGS = ['md', 'text', 'sh', 'js', 'ts', 'json', 'yaml', 'toml', 'ini', 'py', 'go', 'rust', 'html', 'css', 'sql', 'dockerfile', 'nginx', 'xml', 'c', 'cpp', 'java', 'php', 'ruby', 'lua', 'diff', 'powershell', 'kotlin', 'swift', 'csv'];

  function startEdit() {
    if (S.mode === 'edit') return E?.ta.focus();
    if (!S.token) {
      TERM.open();
      TERM.print('edit: you need to log in first — run `login`', 'warn');
      return;
    }
    if (S.invalid || S.needAuth || S.burnGate) return toast('cannot edit this page right now', 'err');
    if (S.page && !S.page.current) return toast('this is an old revision — use "restore" or open the latest', 'err');
    S.isNew = !S.page;
    S.mode = 'edit';
    render();
  }

  function leaveEdit(force = false) {
    if (S.mode !== 'edit') return true;
    if (!force && E && isDirty() && !confirm('Discard unsaved changes?')) return false;
    if (E) LS.set('draft:' + S.slug, null);
    S.mode = 'view';
    E = null;
    if (S.isNew) S.notFound = true;
    render();
    return true;
  }

  function isDirty() {
    if (!E) return false;
    return E.ta.value !== E.base || E.metaKey() !== E.baseMeta;
  }

  function renderEdit() {
    const p = S.page;
    const m = p?.meta || {};
    const draftKey = 'draft:' + S.slug;
    const content0 = p?.content ?? (S.slug === 'index' ? `# ${S.site}\n\nthis is the main page. press ctrl+k to open or create pages.\n` : '');

    const ta = h('textarea', { spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off', autocorrect: 'off', 'aria-label': 'editor' });
    ta.value = content0;
    const gutter = h('pre', { class: 'gutter' });
    const ed = h('div', { class: 'ed' + (S.edWrap ? ' wrap' : '') }, gutter, ta);
    const prev = h('div', { class: 'preview prose', hidden: !S.split });
    const editor = h('div', { class: 'editor' + (S.split ? ' split' : '') }, ed, prev);

    const langSel = h('select', { title: 'language' }, LANGS.map((l) => h('option', { value: l }, l)));
    const curLang = m.l || 'md';
    if (!LANGS.includes(curLang)) langSel.prepend(h('option', { value: curLang }, curLang));
    langSel.value = curLang;
    const visSel = h('select', { title: 'visibility' }, ['public', 'unlisted', 'private'].map((v) => h('option', { value: v }, v)));
    visSel.value = m.v || (S.slug === 'index' ? 'public' : S.defaultVis);
    const expSel = h('select', { title: 'expiry' },
      h('option', { value: 'keep' }, m.x ? `expires ${ago(m.x)}` : 'no expiry'),
      [['never', 'never expire'], ['10m', '10 minutes'], ['1h', '1 hour'], ['1d', '1 day'], ['1w', '1 week'], ['30d', '30 days']].map(([v, l]) => h('option', { value: v }, l)));
    const burnCb = h('input', { type: 'checkbox' });
    burnCb.checked = !!m.b;
    const titleIn = h('input', { type: 'text', placeholder: 'title (optional)', value: m.t || '' });
    const state = h('span', { class: 'state' }, S.isNew ? 'new page' : 'rev ' + m.r);

    const btn = (label, fn, cls = '', title = '') => h('button', { class: 'btn ' + cls, onclick: fn, title }, label);
    const prevBtn = btn('preview', () => {
      S.split = !S.split;
      LS.set('split', S.split ? '1' : '0');
      editor.classList.toggle('split', S.split);
      prev.hidden = !S.split;
      prevBtn.classList.toggle('on', S.split);
      updatePreview();
    }, S.split ? 'on' : '', 'toggle live preview (alt+p)');
    const wrapBtn = btn('wrap', () => {
      S.edWrap = !S.edWrap;
      LS.set('edwrap', S.edWrap ? '1' : '0');
      ed.classList.toggle('wrap', S.edWrap);
      wrapBtn.classList.toggle('on', S.edWrap);
    }, S.edWrap ? 'on' : '', 'soft wrap (alt+z)');

    view.append(
      h('div', { class: 'edbar' },
        h('span', { class: 'path' }, h('span', { class: 'tilde' }, '~'), '/' + S.slug),
        langSel, visSel, expSel, h('label', { title: 'delete after the first read' }, burnCb, 'burn'), titleIn,
        h('span', { class: 'spacer' }), state,
        prevBtn, wrapBtn,
        btn('+ image', () => filePick.click(), '', 'upload image (or paste / drop it)'),
        btn('cancel', () => leaveEdit(), '', 'esc'),
        btn('save', () => save(), 'primary', 'ctrl+s · ctrl+enter = save & close')),
      editor,
      h('div', { class: 'edhint' }, 'ctrl+s save · ctrl+enter save & close · esc cancel · tab indent · paste or drop images · alt+p preview · [[page]] links'),
    );

    const metaKey = () => [langSel.value, visSel.value, expSel.value, burnCb.checked, titleIn.value.trim()].join('|');
    const me = (E = { ta, gutter, prev, state, langSel, visSel, expSel, burnCb, titleIn, ed, base: content0, baseRev: m.r ?? null, metaKey, baseMeta: '' });
    me.baseMeta = metaKey();

    let lastCount = 0;
    const updateGutter = () => {
      const n = ta.value.split('\n').length;
      if (n !== lastCount) {
        lastCount = n;
        let s = '';
        for (let i = 1; i <= n; i++) s += i + '\n';
        gutter.textContent = s;
      }
      gutter.scrollTop = ta.scrollTop;
    };
    let pvT = 0;
    function updatePreview() {
      if (!S.split) return;
      clearTimeout(pvT);
      pvT = setTimeout(() => {
        const keep = prev.scrollTop;
        prev.replaceChildren(isMd(langSel.value) ? renderMd(ta.value) : renderCode(ta.value, langSel.value));
        prev.scrollTop = keep;
      }, 120);
    }
    E.updatePreview = updatePreview;
    let dT = 0;
    const onChange = () => {
      updateGutter();
      updatePreview();
      const d = ta.value !== me.base || metaKey() !== me.baseMeta;
      state.textContent = d ? '● modified' : S.isNew ? 'new page' : 'rev ' + me.baseRev;
      state.classList.toggle('dirty', d);
      clearTimeout(dT);
      dT = setTimeout(() => { if (E === me) LS.set(draftKey, ta.value !== me.base ? JSON.stringify({ c: ta.value, t: Date.now() }) : null); }, 400);
    };
    me.onChange = onChange;
    ta.addEventListener('input', onChange);
    ta.addEventListener('scroll', () => { gutter.scrollTop = ta.scrollTop; });
    [langSel, visSel, expSel, burnCb].forEach((el) => el.addEventListener('change', onChange));
    titleIn.addEventListener('input', onChange);
    langSel.addEventListener('change', updatePreview);
    ta.addEventListener('keydown', editorKeys);
    ta.addEventListener('paste', (e) => {
      const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
      if (files.length) {
        e.preventDefault();
        uploadFiles(files);
      }
    });
    ed.addEventListener('dragover', (e) => { e.preventDefault(); ed.classList.add('drag'); });
    ed.addEventListener('dragleave', () => ed.classList.remove('drag'));
    ed.addEventListener('drop', (e) => {
      ed.classList.remove('drag');
      const files = [...(e.dataTransfer?.files || [])].filter((f) => f.type.startsWith('image/'));
      if (files.length) {
        e.preventDefault();
        uploadFiles(files);
      }
    });

    // draft recovery
    try {
      const d = JSON.parse(LS.get(draftKey, 'null'));
      if (d && d.c !== content0) {
        const b = banner('', `unsaved draft from ${ago(d.t)} · `,
          linkBtn('restore it', () => { ta.value = d.c; onChange(); b.remove(); ta.focus(); }), ' · ',
          linkBtn('discard', () => { LS.set(draftKey, null); b.remove(); ta.focus(); }));
        view.insertBefore(b, editor);
      }
    } catch {}

    onChange();
    updatePreview();
    requestAnimationFrame(() => {
      ta.focus();
      ta.setSelectionRange(S.isNew ? ta.value.length : 0, S.isNew ? ta.value.length : 0);
    });
  }

  function insertText(ta, text) {
    ta.focus();
    if (!document.execCommand('insertText', false, text)) ta.setRangeText(text, ta.selectionStart, ta.selectionEnd, 'end');
    ta.dispatchEvent(new Event('input'));
  }

  function editorKeys(e) {
    const ta = e.target;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key === 'Enter') { e.preventDefault(); save({ close: true }); return; }
    if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); save(); return; }
    if (e.key === 'Escape') { e.preventDefault(); leaveEdit(); return; }
    if (e.altKey && e.key.toLowerCase() === 'p') { e.preventDefault(); [...view.querySelectorAll('.edbar .btn')].find((b) => b.textContent === 'preview')?.click(); return; }
    if (e.altKey && e.key.toLowerCase() === 'z') { e.preventDefault(); [...view.querySelectorAll('.edbar .btn')].find((b) => b.textContent === 'wrap')?.click(); return; }
    if (mod && (e.key === 'b' || e.key === 'i')) {
      e.preventDefault();
      const w = e.key === 'b' ? '**' : '*';
      const { selectionStart: s, selectionEnd: en } = ta;
      insertText(ta, w + ta.value.slice(s, en) + w);
      if (s === en) ta.setSelectionRange(s + w.length, s + w.length);
      return;
    }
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
    if (e.key === 'Enter' && !e.shiftKey && !mod) {
      const v = ta.value;
      const s = ta.selectionStart;
      if (s !== ta.selectionEnd) return;
      const ls = v.lastIndexOf('\n', s - 1) + 1;
      const line = v.slice(ls, s);
      const m = line.match(/^(\s*)((?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)?/);
      const indent = m[1] || '';
      let marker = m[2] || '';
      if (marker && line.trim() === marker.trim()) {
        // empty list item -> end the list
        e.preventDefault();
        ta.setSelectionRange(ls, s);
        insertText(ta, '');
        return;
      }
      if (!indent && !marker) return;
      e.preventDefault();
      marker = marker.replace(/^(\d+)([.)])/, (_, n, d) => Number(n) + 1 + d).replace(/\[[xX]\]/, '[ ]');
      insertText(ta, '\n' + indent + marker);
    }
  }

  async function save({ close = false } = {}) {
    if (S.mode !== 'edit' || !E) return toast('not editing', 'err');
    const body = {
      content: E.ta.value,
      lang: E.langSel.value,
      visibility: E.visSel.value,
      title: E.titleIn.value.trim(),
      burn: E.burnCb.checked,
    };
    if (E.expSel.value !== 'keep') body.expires = E.expSel.value;
    if (S.isNew) body.createOnly = true;
    else body.baseRev = E.baseRev;
    E.state.textContent = 'saving…';
    let r;
    try {
      r = await api('pages/' + enc(S.slug), { method: 'PUT', json: body });
    } catch (e) {
      if (e.status === 409 && confirm(e.message + '\n\nOverwrite it with your version?')) {
        delete body.baseRev;
        delete body.createOnly;
        try { r = await api('pages/' + enc(S.slug), { method: 'PUT', json: body }); } catch (e2) { return saveFailed(e2); }
      } else return saveFailed(e);
    }
    S.page = { slug: S.slug, content: body.content, meta: r.meta, current: true };
    S.notFound = false;
    S.isNew = false;
    LS.set('draft:' + S.slug, null);
    touchPages(infoFrom(S.slug, r.meta));
    toast(r.unchanged ? 'no changes' : `saved ~/${S.slug} · rev ${r.meta.r}`, 'ok');
    if (close || !E) {
      S.mode = 'view';
      E = null;
      render();
      return;
    }
    E.base = body.content;
    E.baseRev = r.meta.r;
    E.expSel.options[0].textContent = r.meta.x ? `expires ${ago(r.meta.x)}` : 'no expiry';
    E.expSel.value = 'keep';
    E.baseMeta = E.metaKey();
    E.onChange();
    updateStatus();
  }
  function saveFailed(e) {
    if (E) E.state.textContent = 'save failed';
    toast('save failed: ' + e.message, 'err');
    if (e.status === 401) TERM.print('save: token rejected — run `login` again', 'err');
  }

  // ------------------------------------------------------------------ images
  async function uploadFiles(files) {
    if (!S.token) {
      TERM.open();
      return TERM.print('upload: login required', 'err');
    }
    for (const f of files) {
      if (!f.type.startsWith('image/')) { toast(`${f.name}: not an image`, 'err'); continue; }
      if (f.size > S.maxUploadMB * 1048576) { toast(`${f.name}: larger than ${S.maxUploadMB} MB`, 'err'); continue; }
      const name = f.name && f.name !== 'image.png' ? f.name : `paste-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}.png`;
      const ph = `![uploading ${name}…]()`;
      const editing = S.mode === 'edit' && E;
      if (editing) {
        const before = E.ta.value.slice(0, E.ta.selectionStart);
        insertText(E.ta, (before && !before.endsWith('\n') ? '\n' : '') + ph + '\n');
      }
      try {
        const r = await api('upload?name=' + encodeURIComponent(name), { method: 'POST', body: f, headers: { 'content-type': f.type } });
        if (editing && E) {
          const i = E.ta.value.indexOf(ph);
          if (i >= 0) {
            E.ta.setSelectionRange(i, i + ph.length);
            insertText(E.ta, r.markdown);
          } else insertText(E.ta, r.markdown);
          toast(`uploaded ${name} · ${fmtSize(r.size)}`, 'ok');
        } else {
          await copy(r.url, `uploaded · link copied`);
          TERM.print([h('span', { class: 'ok' }, 'uploaded '), h('a', { href: r.path, target: '_blank' }, r.url), h('span', { class: 'dim' }, `  ${fmtSize(r.size)}  ·  ${r.markdown}`)]);
        }
        S.images = null;
      } catch (e) {
        if (editing && E) {
          const i = E.ta.value.indexOf(ph);
          if (i >= 0) { E.ta.setSelectionRange(i, i + ph.length); insertText(E.ta, ''); }
        }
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
    if (S.mode === 'edit' && E) insertText(E.ta, md);
    else copy(md, 'markdown copied');
  }

  // ------------------------------------------------------------------ status bar
  function updateStatus() {
    const p = S.page;
    const m = p?.meta;
    const mode = S.mode === 'edit' ? 'EDIT' : TERM.isOpen() ? 'TERM' : 'NORMAL';
    status.replaceChildren(...[
      h('span', { class: 'mode m-' + mode.toLowerCase() }, mode),
      h('span', null, '~/' + S.slug + (S.rev != null ? '@' + S.rev : '')),
      m ? h('span', { class: 'hide-sm' }, m.l) : null,
      m ? h('span', { class: 'hide-sm' }, 'rev ' + m.r) : null,
      m ? h('span', { class: 'hide-sm' }, fmtSize(m.s || 0)) : null,
      m ? h('span', { class: 'hide-sm' }, m.v) : null,
      m?.x ? h('span', { class: 'hide-sm', style: 'color:var(--orange)' }, 'exp ' + ago(m.x)) : null,
      h('span', { class: 'grow' }),
      h('span', { class: 'r hide-sm click', onclick: () => PAL.open('pages') }, 'ctrl+k palette'),
      h('span', { class: 'r hide-sm click', onclick: () => TERM.toggle() }, '` terminal'),
      h('span', { class: 'r auth click' + (S.token ? ' on' : ''), onclick: () => { TERM.open(); TERM.run(S.token ? 'whoami' : 'login'); } }, S.token ? '● root' : '○ guest'),
    ].filter(Boolean));
    userBtn.classList.toggle('on', !!S.token);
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
      images: 'Enter inserts the image into the editor (or copies its markdown).',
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
      if (S.mode === 'edit' && E) E.ta.focus();
    }
    const isOpen = () => root && !root.hidden;

    function pageItems() {
      return (S.pages || []).map((p) => ({
        key: p.slug + ' ' + p.title,
        label: p.slug,
        desc: p.title && p.title !== p.slug ? p.title : '',
        sub: `${p.vis === 'public' ? '' : p.vis + ' · '}${ago(p.updated)}`,
        icon: 'page',
        run: () => go(p.slug),
      }));
    }
    function imageItems() {
      if (!S.token) return [{ key: '', label: 'login to browse images', icon: 'image', run: () => { TERM.open(); TERM.run('login'); } }];
      return (S.images || []).map((img) => ({
        key: img.name + ' ' + img.file,
        label: img.name,
        sub: `${fmtSize(img.size)} · ${ago(img.uploaded)}`,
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
            : tab === 'images' ? (S.images ? 'no images yet — paste one into the editor' : 'loading…') : 'no match'));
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
    if (!S.token) {
      TERM.open();
      TERM.print(`new: login first, then press e on ~/${slug}`, 'warn');
      return;
    }
    startEdit();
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
      ps1.replaceChildren(h('span', { class: 'u' }, S.token ? 'root' : 'guest'), '@', h('span', { class: 'h' }, S.site), ':', h('span', { class: 'd' }, '~/' + S.slug), S.token ? '#' : '$');
    }
    function open(focus = true) {
      if (!root) build();
      root.hidden = false;
      setPs1();
      if (!greeted) {
        greeted = true;
        print([h('span', { class: 'acc' }, S.site), h('span', { class: 'dim' }, ' — type '), h('span', { class: 'ok' }, 'help'), h('span', { class: 'dim' }, ' for commands, tab to complete, esc to close')]);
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
      if (S.mode === 'edit' && E) E.ta.focus();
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
      io.out(h('span', { class: 'dim' }, '      editor: ctrl+s save · ctrl+enter save&close · esc cancel · alt+p preview · paste/drop images'));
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
      io.dim(`${pad('vis', 9)}${pad('lang', 6)}${pad('rev', 5)}${pad('size', 9)}${pad('updated', 10)}page`);
      for (const p of pages) {
        io.out([h('span', { class: p.vis === 'public' ? 'ok' : p.vis === 'private' ? 'err' : 'warn' }, pad(p.vis, 9)),
          pad(p.lang, 6), pad(p.rev, 5), pad(fmtSize(p.size), 9), h('span', { class: 'dim' }, pad(ago(p.updated), 10)), pageLink(p.slug),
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
      const d = await api('pages/' + enc(r.slug) + (r.rev != null ? '@' + r.rev : ''));
      const lines = d.content.split('\n');
      for (const l of lines.slice(0, 3000)) io.out(l);
      if (lines.length > 3000) io.dim(`… ${lines.length - 3000} more lines (use raw)`);
    },
  });
  cmd('new touch', { usage: '[name]', desc: 'create a page (random id if no name)', pal: true, key: 'n', run: (args) => createPage(args.join('-')) });
  cmd('edit vi vim nano', {
    usage: '[page]', desc: 'edit current or named page', pal: true, key: 'e', auth: true,
    async run(args) {
      if (args[0]) {
        const r = resolve(args[0]);
        if (r.slug !== S.slug || S.rev != null) await go(r.slug);
      }
      startEdit();
    },
  });
  cmd('save w', { desc: 'save the editor', auth: true, key: 'ctrl+s', run: () => save() });
  cmd('wq x', { desc: 'save and close the editor', auth: true, key: 'ctrl+enter', run: () => save({ close: true }) });
  cmd('q', { usage: '[!]', desc: 'close the editor (q! discards)', run: (args) => { if (S.mode === 'edit') leaveEdit(args[0] === '!'); else TERM.close(); } });
  CMDS['q!'] = { ...CMDS.q, alias: true, run: () => (S.mode === 'edit' ? leaveEdit(true) : TERM.close()) };
  cmd('rm', {
    usage: '<page> [-f]', desc: 'delete a page and its history', auth: true, prints: true,
    async run(args, io) {
      const name = args.find((a) => !a.startsWith('-'));
      if (!name) return io.err('usage: rm <page> [-f]');
      const r = resolve(name);
      if (!args.includes('-f') && !confirm(`Delete ~/${r.slug} and all its revisions?`)) return io.dim('aborted');
      await api('pages/' + enc(r.slug), { method: 'DELETE' });
      touchPages({ slug: r.slug, deleted: true });
      io.ok(`removed ~/${r.slug}`);
      if (r.slug === S.slug) { if (S.mode === 'edit') leaveEdit(true); go('index'); }
    },
  });
  async function moveOrCopy(kind, args, io) {
    if (!args.length) return io.err(`usage: ${kind === 'move' ? 'mv' : 'cp'} [from] <to>`);
    const from = args.length > 1 ? resolve(args[0]).slug : S.slug;
    const to = resolve(args[args.length - 1]).slug;
    const r = await api(kind, { method: 'POST', json: { from, to } });
    if (kind === 'move') touchPages({ slug: from, deleted: true });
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
          v.current
            ? h('span', { class: 'ok' }, 'current')
            : h('span', null, io.link('diff', async () => { if (S.slug !== r.slug) await go(r.slug); TERM.run(`diff ${v.rev}`); })),
        ]);
      }
      if (d.revisions.length === 1) io.dim('no older revisions yet');
    },
  });
  cmd('restore', {
    usage: '<rev>', desc: 'restore an old revision of this page', auth: true, prints: true,
    async run(args, io) {
      const rev = Number(args[0] || S.page?.meta?.r);
      if (!rev) return io.err('usage: restore <rev>');
      const old = await api(`pages/${enc(S.slug)}@${rev}`);
      const cur = await api(`pages/${enc(S.slug)}`);
      const r = await api('pages/' + enc(S.slug), { method: 'PUT', json: { content: old.content, baseRev: cur.meta.r } });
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
  cmd('upload img', { desc: 'upload image(s)', pal: true, auth: true, run: () => filePick.click() });
  cmd('images', {
    desc: 'list uploaded images', pal: true, auth: true, prints: true,
    async run(_, io) {
      const imgs = await getImages(true);
      if (!imgs.length) return io.dim('no images yet');
      for (const i of imgs) {
        io.out([io.link(pad(i.file, 18), () => useImage(i)), h('span', { class: 'dim' }, pad(fmtSize(i.size), 10) + pad(ago(i.uploaded), 10)), i.name, '  ', h('a', { href: i.path, target: '_blank' }, 'open')]);
      }
      io.dim(`${imgs.length} image(s) · click a name to ${S.mode === 'edit' ? 'insert it' : 'copy its markdown'}`);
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
      if (!map[key] || (!val && key !== 'title')) return io.err('usage: set lang md | set vis public|unlisted|private | set exp 1h|1d|1w|never | set burn on|off | set title text');
      if (!S.page) return io.err('no page here');
      const body = { [map[key]]: key === 'burn' ? ['on', 'true', '1', 'yes'].includes(val) : val };
      const r = await api('pages/' + enc(S.slug), { method: 'PUT', json: body });
      S.page.meta = r.meta;
      touchPages(infoFrom(S.slug, r.meta));
      io.ok(`~/${S.slug}: ${key} = ${key === 'exp' || key === 'expire' || key === 'expires' ? (r.meta.x ? 'expires ' + ago(r.meta.x) : 'never') : val || '(none)'}`);
      if (S.mode === 'view') render();
    },
  });
  cmd('stat info', {
    usage: '[page]', desc: 'show page details', prints: true,
    async run(args, io) {
      const r = resolve(args[0]);
      const d = r.slug === S.slug && S.page && r.rev === S.rev ? S.page : await api('pages/' + enc(r.slug) + (r.rev != null ? '@' + r.rev : ''));
      const m = d.meta;
      const row = (k, v, cls) => io.out([h('span', { class: 'dim' }, pad(k, 10)), h('span', { class: cls || '' }, String(v))]);
      row('page', '~/' + r.slug);
      row('title', m.t || '—');
      row('lang', m.l);
      row('vis', m.v, m.v === 'public' ? 'ok' : m.v === 'private' ? 'err' : 'warn');
      row('rev', m.r + (m.latest ? ` of ${m.latest}` : ''));
      row('size', `${fmtSize(m.s)} · ${d.content.split('\n').length} lines`);
      row('created', fmtDate(m.c));
      row('updated', `${fmtDate(m.u)} (${ago(m.u)})`);
      row('expires', m.x ? `${fmtDate(m.x)} (${ago(m.x)})` : 'never');
      row('burn', m.b ? 'yes' : 'no');
      row('raw', location.origin + rawUrl(r.slug, r.rev));
    },
  });
  cmd('login', {
    usage: '[token]', desc: 'authenticate with ADMIN_TOKEN', pal: true, prints: true,
    async run(args, io) {
      const check = async (t) => {
        t = t.trim();
        if (!t) return io.dim('aborted');
        const prevTok = S.token;
        S.token = t;
        let who;
        try { who = await api('whoami'); } catch (e) { S.token = prevTok; return io.err('login: ' + e.message); }
        if (!who.authed) {
          S.token = prevTok;
          return io.err(who.configured ? 'login: wrong token' : 'login: ADMIN_TOKEN is not set on the worker — add it in the dashboard (Settings → Variables and Secrets)');
        }
        LS.set('token', t);
        S.pages = null;
        S.images = null;
        io.ok('logged in as root — token kept in this browser (logout to forget it)');
        const wasGated = S.needAuth || S.burnGate || S.notFound;
        if (wasGated) { await loadPage(); }
        render();
        TERM.setPs1();
      };
      if (args[0]) return check(args[0]);
      TERM.ask('token:', check);
    },
  });
  cmd('logout', {
    desc: 'forget the token in this browser', pal: true, prints: true,
    run(_, io) {
      S.token = '';
      LS.set('token', null);
      S.pages = null;
      S.images = null;
      if (S.mode === 'edit') leaveEdit(true);
      io.ok('logged out');
      if (S.page?.meta?.v === 'private') { S.page = null; S.needAuth = true; }
      render();
    },
  });
  cmd('whoami', {
    desc: 'who am i', prints: true,
    async run(_, io) {
      const w = await api('whoami');
      io.out(w.authed ? [h('span', { class: 'ok' }, 'root'), h('span', { class: 'dim' }, ` @ ${w.site} · uploads up to ${w.maxUploadMB} MB`)] : [h('span', { class: 'warn' }, 'guest'), h('span', { class: 'dim' }, ' — run login')]);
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
    if (PAL.isOpen()) return;
    const a = document.activeElement;
    const typing = a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable);
    if (typing || mod || e.altKey) return;
    switch (e.key) {
      case '`': case '~': e.preventDefault(); TERM.toggle(); break;
      case ':': e.preventDefault(); TERM.open(); break;
      case '/': e.preventDefault(); PAL.open('pages'); break;
      case 'e': if (S.mode === 'view') { e.preventDefault(); startEdit(); } break;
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

  // paste an image anywhere (not in an input) -> upload and copy the link: an instant image host
  document.addEventListener('paste', (e) => {
    const a = document.activeElement;
    if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA')) return;
    const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
    if (files.length && S.token) { e.preventDefault(); uploadFiles(files); }
  });
  document.addEventListener('dragover', (e) => { if (S.mode === 'view' && S.token && e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
  document.addEventListener('drop', (e) => {
    if (S.mode !== 'view' || !S.token) return;
    const files = [...(e.dataTransfer?.files || [])].filter((f) => f.type.startsWith('image/'));
    if (files.length) { e.preventDefault(); uploadFiles(files); }
  });
  window.addEventListener('beforeunload', (e) => { if (S.mode === 'edit' && isDirty()) { e.preventDefault(); e.returnValue = ''; } });

  // ------------------------------------------------------------------ boot
  (async () => {
    if (S.token && (S.needAuth || S.burnGate)) await loadPage();
    render();
    applyHash(true);
    if (S.token) {
      api('whoami').then((w) => {
        if (!w.authed) {
          S.token = '';
          LS.set('token', null);
          toast('saved token was rejected — logged out', 'err');
          updateStatus();
          TERM.setPs1();
        }
      }).catch(() => {});
    }
  })();
})();
