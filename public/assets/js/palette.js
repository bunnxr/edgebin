// The ctrl+k command palette (pages as a tree, images, commands) and createPage().
import { $, S, ago, fmtSize, getPages, h, normSlug, randomSlug, svg, toast } from './core.js';
import { LIVE, canEdit } from './live.js';
import { ED, kbd } from './render.js';
import { go, prefetch } from './nav.js';
import { getImages, useImage } from './images.js';
import { TERM } from './terminal.js';
import { CMDS, cmd, shortcut } from './registry.js';
import { hasPlace } from './place.js';
import { baseOf, buildTree, countPages, getFolders, newPath, openFolders, outside, parentOf, stayMsg, unfoldTo } from './folders.js';

export function fuzzy(q, s) {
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

export const PAL = (() => {
  let root, input, list, verb, hint, tabsEl;
  let tab = 'pages';
  let items = [];
  let sel = 0;
  const TABS = [['pages', 'Pages', 'page'], ['images', 'Images', 'image'], ['commands', 'Commands', 'cmd'], ['all', 'All', 'all']];
  const HINTS = {
    pages: 'Type to search · → ← fold folders · Shift-Enter creates a page with the name you typed.',
    new: 'Enter creates the page with this name · leave it empty for a random id.',
    images: 'Enter inserts the image into the page (or copies its markdown).',
    commands: 'Enter runs the command · the same commands work in the terminal (`).',
    all: 'Type to search pages, images and commands · Shift-Enter creates a page.',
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

  // A list of options for a command (Change Caret, Change Fonts, apply to…). Moving through it
  // previews the option; Esc or clicking away cancels.
  let chooseItems = [];
  let onCancel = null;
  let picking = false;
  function choose({ title, hint: hintText = '', placeholder = 'Type to filter', items: opts, selected = 0, cancel = null }) {
    if (!root) build();
    root.hidden = false;
    tab = 'choose';
    chooseItems = opts;
    onCancel = cancel;
    verb.textContent = title;
    hint.textContent = hintText;
    input.placeholder = placeholder;
    input.value = '';
    tabsEl.hidden = true;
    sel = Math.max(0, selected);
    refresh();
    input.focus();
    mark();
  }

  function setTab(t) {
    tab = t;
    tabsEl.hidden = false;
    verb.textContent = VERBS[t];
    hint.textContent = HINTS[t];
    input.placeholder = t === 'images' ? 'Image' : t === 'commands' ? 'Command' : t === 'all' ? 'Anything' : 'Page';
    tabsEl.querySelectorAll('.pal-tab').forEach((b) => b.classList.toggle('on', b.dataset.tab === (t === 'new' ? 'pages' : t)));
    sel = 0;
    refresh();
    list.classList.remove('swap'); void list.offsetWidth; list.classList.add('swap');
    if ((t === 'images' || t === 'all') && S.token && !S.images) getImages().then(refresh);
  }

  async function open(t = 'pages', q = '') {
    if (!root) build();
    root.hidden = false;
    input.value = q;
    setTab(t);
    input.focus();
    await Promise.all([getPages(!S.pages), getFolders(true)]);
    refresh();
  }
  // the tree with one folder unfolded, selected and in view (a folder clicked in the path line)
  async function locate(path) {
    unfoldTo(path);
    openFolders().add(path);
    const show = () => {
      const at = items.findIndex((x) => x.tree === 'folder' && x.path === path);
      if (at < 0) return;
      sel = at;
      mark();
      const row = list.children[at];
      list.scrollTop += row.getBoundingClientRect().top - list.getBoundingClientRect().top - row.offsetHeight * 2; // what is in it shows below it
    };
    const loaded = open('pages');
    if (matchMedia('(pointer: coarse)').matches) input.blur(); // no keyboard over the tree
    show();
    const was = sel;
    await loaded;
    if (isOpen() && tab === 'pages' && !input.value && sel === was) show(); // the fresh list may have moved it
  }
  function close() {
    if (!root || root.hidden) return;
    root.hidden = true;
    if (tab === 'choose' && !picking) {
      const c = onCancel;
      onCancel = null;
      c?.();
    }
  }
  const isOpen = () => root && !root.hidden;

  function pageItems() {
    return (S.pages || []).map((p) => ({
      key: p.slug + ' ' + p.title,
      label: p.slug === 'index' ? 'index (main page)' : p.slug,
      desc: p.title && p.title !== p.slug ? p.title : '',
      sub: `${p.vis === 'public' ? '' : p.vis + ' · '}${p.author ? p.author + ' · ' : ''}${ago(p.updated)}`,
      icon: 'page',
      slug: p.slug,
      run: () => go(p.slug),
    }));
  }
  // ---- pages as a tree (nothing is listed by recency: folders first, then pages, each by name)
  let fresh = ''; // the folder that was just unfolded: its rows animate in once
  function treeRows() {
    const root = buildTree(S.pages || [], S.folderNames || []);
    const open = openFolders();
    const out = [];
    const walk = (n, depth) => {
      for (const [name, f] of n.folders) {
        const isOpen = open.has(f.path);
        out.push({ tree: 'folder', fold: true, path: f.path, label: name, depth, open: isOpen, count: countPages(f), cwd: f.path === S.cwd, run: () => { isOpen ? open.delete(f.path) : open.add(f.path); fresh = isOpen ? '' : f.path; } });
        if (isOpen) { const at = out.length; walk(f, depth + 1); if (fresh === f.path) for (let i = at; i < out.length; i++) out[i].fresh = true; }
      }
      for (const p of n.pages) out.push({ tree: 'page', slug: p.slug, label: baseOf(p.slug), depth, page: p, run: () => go(p.slug) });
    };
    walk(root, 0);
    return out;
  }
  // while typing: matching folders (pick one to unfold it in the tree) and matching pages with their folder in front
  function searchRows(q) {
    const folders = new Set();
    const collect = (n) => n.folders.forEach((f) => { folders.add(f.path); collect(f); });
    collect(buildTree(S.pages || [], S.folderNames || []));
    const fr = [...folders].map((path) => ({ path, s: fuzzy(q, path) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 6)
      .map(({ path }) => ({ tree: 'hit-folder', path, label: baseOf(path), dir: parentOf(path), run: () => { unfoldTo(path); openFolders().add(path); input.value = ''; } }));
    const pr = (S.pages || []).map((p) => ({ p, s: fuzzy(q, p.slug + ' ' + (p.title || '')) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 100)
      .map(({ p }) => ({ tree: 'hit', slug: p.slug, label: baseOf(p.slug), dir: parentOf(p.slug), page: p, run: () => go(p.slug) }));
    return [...fr, ...pr];
  }
  const hl = (text, q) => {
    const i = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1;
    return i < 0 ? text : [text.slice(0, i), h('mark', null, text.slice(i, i + q.length)), text.slice(i + q.length)];
  };
  function treeEl(it, i, q) {
    const guides = Array.from({ length: it.depth || 0 }, () => h('span', { class: 'tg' }));
    const lang = it.page && it.page.lang && it.page.lang !== 'md' ? it.page.lang : '';
    const kind = it.tree === 'hit-folder' ? 'folder' : it.tree === 'hit' ? 'page' : it.tree;
    const cls = 'pal-item tr ' + kind + (i === sel ? ' on' : '') + (it.fresh ? ' fresh' : '') + (it.tree === 'page' && it.slug === S.slug && S.rev == null ? ' cur' : '') + (it.cwd ? ' cwd' : '');
    const body = it.tree === 'folder'
      ? [...guides, h('span', { class: 'chev' + (it.open ? ' open' : '') }), h('span', { class: 'nm' }, it.label), h('span', { class: 'meta' }, String(it.count))]
      : it.tree === 'page'
        ? [...guides, h('span', { class: 'chev none' }), h('span', { class: 'nm' }, it.label), lang ? h('span', { class: 'meta' }, lang) : null]
        : [h('span', { class: 'chev' + (it.tree === 'hit-folder' ? '' : ' none') }), h('span', { class: 'nm' }, it.dir ? h('span', { class: 'dir' }, it.dir + '/') : null, hl(it.label, q)),
          h('span', { class: 'meta' }, it.tree === 'hit-folder' ? 'folder' : lang)];
    return h('li', { class: cls, onmousemove: () => { if (sel !== i) { sel = i; mark(); } }, onclick: () => pick(i) }, ...body);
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
      key: (c.title || '') + ' ' + c.name + ' ' + c.desc,
      label: c.title || c.name,
      titled: !!c.title,
      desc: c.title ? '' : c.desc,
      sub: c.key || '',
      icon: 'cmd',
      run: () => TERM.run(c.name, { quiet: !c.prints }),
    }));
  }

  function refresh() {
    if (!root) return;
    const q = input.value.trim();
    let src;
    if (tab === 'choose') {
      items = chooseItems.filter((it) => fuzzy(q, it.label + ' ' + (it.desc || '')) > 0);
    } else if (tab === 'new') {
      const slug = q ? normSlug(newPath(q)) : null;
      const into = parentOf(newPath('x'));
      src = [{ key: '', label: q ? (slug ? (outside(slug) ? stayMsg(slug) : `create ~/${slug}`) : 'invalid name') : into ? `create random page in ~/${into}/` : 'create random page', icon: 'newpage', run: () => createPage(q, { rel: true }) }];
      items = src;
    } else if (tab === 'pages') {
      items = q ? searchRows(q) : treeRows();
    } else if (tab === 'all' && !q) {
      items = []; // nothing is listed until you type: no "recent" lists
    } else {
      src = tab === 'images' ? imageItems() : tab === 'commands' ? cmdItems() : [...pageItems(), ...cmdItems(), ...(S.token ? imageItems() : [])];
      items = src
        .map((it) => ({ it, s: fuzzy(q, it.key || it.label) }))
        .filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s)
        .slice(0, 120)
        .map((x) => x.it);
    }
    sel = Math.min(sel, Math.max(0, items.length - 1));
    marked = sel;
    if (tab !== 'pages' || input.value.trim()) fresh = '';
    list.replaceChildren(
      ...items.map((it, i) => it.tree ? treeEl(it, i, q) :
        h('li', { class: 'pal-item' + (i === sel ? ' on' : ''), onmousemove: () => { if (sel !== i) { sel = i; mark(); } }, onclick: () => pick(i) },
          it.thumb ? h('img', { src: it.thumb, alt: '', loading: 'lazy' }) : svg(it.icon || 'page'),
          h('span', null, it.label),
          it.desc ? h('span', { class: 'desc' }, it.desc) : null,
          it.sub ? h('span', { class: 'sub' }, it.sub) : null)),
    );
    if (!items.length) {
      if (tab === 'choose') return list.append(h('li', { class: 'pal-empty' }, 'no match'));
      list.append(h('li', { class: 'pal-empty' },
        tab === 'all' && !q ? 'start typing to search pages, images and commands'
          : tab === 'pages' || tab === 'all'
          ? (q ? ['no match. Press ', h('kbd', null, 'shift+enter'), ` to create ~/${normSlug(newPath(q)) || '?'}`] : S.pages ? 'no pages yet' : 'loading…')
          : tab === 'images' ? (S.images ? 'no images yet. Paste one into a page' : 'loading…') : 'no match'));
    }
  }
  let marked = -1;
  let pf = 0;
  function mark() {
    list.children[marked]?.classList.remove('on'); // only the two rows that change
    list.children[sel]?.classList.add('on');
    marked = sel;
    list.children[sel]?.scrollIntoView({ block: 'nearest' });
    if (tab === 'choose') items[sel]?.preview?.();
    clearTimeout(pf); // fetch the page you stopped on, not every page you passed
    const slug = items[sel]?.slug;
    if (slug) pf = setTimeout(() => prefetch(slug), 140);
  }
  function pick(i) {
    const it = items[i];
    if (!it) return;
    if (it.fold || it.tree === 'hit-folder') { // a folder: fold or unfold it here, and keep the palette open
      const path = it.path;
      it.run();
      refresh();
      sel = Math.max(0, items.findIndex((x) => x.tree === 'folder' && x.path === path));
      mark();
      input.focus();
      return;
    }
    picking = true;
    close();
    picking = false;
    it.run();
  }
  function onKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'n')) { e.preventDefault(); sel = Math.min(items.length - 1, sel + 1); mark(); }
    else if (e.key === 'ArrowUp' || (e.ctrlKey && e.key === 'p')) { e.preventDefault(); sel = Math.max(0, sel - 1); mark(); }
    else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && tab === 'pages' && !input.value && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const it = items[sel];
      if (!it) return;
      const right = e.key === 'ArrowRight';
      if (it.tree === 'folder' && right && !it.open) { e.preventDefault(); pick(sel); }
      else if (it.tree === 'folder' && right) { e.preventDefault(); sel = Math.min(items.length - 1, sel + 1); mark(); }
      else if (it.tree === 'folder' && it.open) { e.preventDefault(); pick(sel); }
      else if (!right) { // up to the folder this row is in
        const up = it.tree === 'folder' ? parentOf(it.path) : parentOf(it.slug || '');
        const at = items.findIndex((x) => x.tree === 'folder' && x.path === up);
        if (up && at >= 0) { e.preventDefault(); sel = at; mark(); }
      }
    }
    else if (e.key === 'Enter' && e.shiftKey && tab !== 'choose') {
      e.preventDefault();
      const q = input.value.trim();
      if (!q) return;
      close();
      createPage(q, { rel: true });
    } else if (e.key === 'Enter') { e.preventDefault(); pick(sel); }
    else if (e.key === 'Tab' && tab !== 'choose') {
      e.preventDefault();
      const ids = TABS.map((t) => t[0]);
      const cur = ids.indexOf(tab === 'new' ? 'pages' : tab);
      setTab(ids[(cur + (e.shiftKey ? ids.length - 1 : 1)) % ids.length]);
    }
  }
  return { open, locate, close, isOpen, refresh, choose };
})();

// rel: a name you typed, so it goes where new pages go (newPath in folders.js); otherwise it is a full page name
export async function createPage(name, { lang = '', rel = false } = {}) {
  if (rel) name = newPath(name);
  const slug = name ? normSlug(name) : randomSlug();
  if (!slug) return toast('invalid page name: use a-z 0-9 . _ - /', 'err');
  if (rel && outside(slug) && !(await getPages()).some((p) => p.slug === slug)) return toast(stayMsg(slug), 'err');
  await go(slug);
  if (S.page && hasPlace(slug)) return; // not new: it opens where you left it
  if (!S.token && slug !== 'index') {
    TERM.open();
    TERM.print(`new: log in first to create ~/${slug}`, 'warn');
    return;
  }
  // a new page of a given type (the `todo` command makes a to-do list): set it as soon as the page is live
  if (lang && S.token && (S.notFound || !S.page)) { const setType = (n) => { if (canEdit() && S.doc) LIVE.setLang(lang); else if (n > 0) setTimeout(() => setType(n - 1), 150); }; setType(30); }
  const tryFocus = (n) => { if (canEdit() && ED) ED.focus(); else if (n > 0) setTimeout(() => tryFocus(n - 1), 150); };
  tryFocus(20);
}

shortcut('Command palette', 'tab', 'Switch between pages, images and commands');
shortcut('Command palette', 'up / down', 'Move through the results');
shortcut('Command palette', 'enter', 'Open the highlighted result');
shortcut('Command palette', 'shift+enter', 'Create a page named exactly what you typed');
shortcut('Command palette', 'esc', 'Close');
