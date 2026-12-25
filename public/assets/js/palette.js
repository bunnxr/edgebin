// The ctrl+k command palette (pages by folder, images, commands) and createPage().
import { $, S, ago, fmtSize, getPages, h, myHome, normSlug, randomSlug, svg, toast } from './core.js';
import { LIVE, canEdit } from './live.js';
import { ED, kbd } from './render.js';
import { go, prefetch } from './nav.js';
import { getImages, useImage } from './images.js';
import { TERM } from './terminal.js';
import { CMDS, cmd, shortcut } from './registry.js';
import { hasPlace } from './place.js';
import { baseOf, buildTree, countPages, folderAt, getFolders, newPath, outside, parentOf, stayMsg } from './folders.js';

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
    pages: 'Type to search · → opens a folder, ← goes back · Shift-Enter creates a page with that name in the open folder.',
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
    input.addEventListener('input', () => { sel = -1; came = ''; refresh(); });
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
    sel = -1;
    came = '';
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
    const was = sel;
    await Promise.all([getPages(!S.pages), getFolders(true)]);
    if (sel === was && !input.value) sel = -1; // nobody moved yet: start on the right row of the full list
    refresh();
  }
  // the palette showing one folder (clicked in the path line)
  async function locate(path) {
    stepTo(path);
    const loaded = open('pages');
    if (matchMedia('(pointer: coarse)').matches) input.blur(); // no keyboard over the list
    await loaded;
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
  // ---- pages, one folder at a time: its folders first, then its pages, each by name (nothing is listed by recency).
  // It starts in your own folder and remembers where you were until the site is refreshed.
  let here = null; // the folder on screen ('' = the top)
  let hereFor = null;
  let came = ''; // the folder just left: it is highlighted when you step back out
  let slide = ''; // which way the rows come in: 'in' (from the right) or 'out'
  const place = () => {
    if (hereFor !== S.user || here == null) { hereFor = S.user; here = myHome(); }
    return here;
  };
  function stepTo(path) {
    const from = place();
    slide = from === path ? '' : path.startsWith(from ? from + '/' : '') ? 'in' : 'out';
    came = slide === 'out' ? from : '';
    here = path;
    sel = -1;
  }
  function folderRows() {
    const root = buildTree(S.pages || [], S.folderNames || []);
    if (S.pages && S.folderNames) while (place() && !folderAt(root, here)) here = parentOf(here); // it was moved or deleted
    const at = place();
    const n = folderAt(root, at) || { folders: new Map(), pages: [] };
    const out = [];
    if (at) out.push({ tree: 'back', path: at, count: countPages(n), run: () => stepTo(parentOf(at)) });
    for (const [name, f] of n.folders) out.push({ tree: 'folder', path: f.path, label: name, count: countPages(f), cwd: f.path === S.cwd, run: () => stepTo(f.path) });
    for (const p of n.pages) out.push({ tree: 'page', slug: p.slug, label: baseOf(p.slug), page: p, run: () => go(p.slug) });
    return out;
  }
  // the row to start on: the folder you just came out of, else the first one that is not "back"
  function startRow() {
    if (items[0]?.tree !== 'back' && !came) return 0;
    const left = came ? items.findIndex((x) => x.tree === 'folder' && (x.path === came || came.startsWith(x.path + '/'))) : -1;
    return left >= 0 ? left : items[0]?.tree === 'back' && items.length > 1 ? 1 : 0;
  }
  // while typing: matching folders (pick one to unfold it in the tree) and matching pages with their folder in front
  function searchRows(q) {
    const folders = new Set();
    const collect = (n) => n.folders.forEach((f) => { folders.add(f.path); collect(f); });
    collect(buildTree(S.pages || [], S.folderNames || []));
    const fr = [...folders].map((path) => ({ path, s: fuzzy(q, path) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 6)
      .map(({ path }) => ({ tree: 'hit-folder', path, label: baseOf(path), dir: parentOf(path), run: () => { input.value = ''; stepTo(path); } }));
    const pr = (S.pages || []).map((p) => ({ p, s: fuzzy(q, p.slug + ' ' + (p.title || '')) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 100)
      .map(({ p }) => ({ tree: 'hit', slug: p.slug, label: baseOf(p.slug), dir: parentOf(p.slug), page: p, run: () => go(p.slug) }));
    // the name typed, as a new page in the folder on screen
    const slug = normSlug(newPath(q, place()));
    const make = S.token && S.pages && slug && !outside(slug) && !S.pages.some((p) => p.slug === slug)
      ? [{ tree: 'new', label: baseOf(slug), dir: parentOf(slug), run: () => createPage('/' + slug, { rel: true }) }] : [];
    return [...fr, ...pr, ...make];
  }
  const hl = (text, q) => {
    const i = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1;
    return i < 0 ? text : [text.slice(0, i), h('mark', null, text.slice(i, i + q.length)), text.slice(i + q.length)];
  };
  function treeEl(it, i, q) {
    const lang = it.page && it.page.lang && it.page.lang !== 'md' ? it.page.lang : '';
    const kind = it.tree === 'hit-folder' ? 'folder' : it.tree === 'hit' ? 'page' : it.tree === 'new' ? 'newpage' : it.tree;
    const cls = 'pal-item tr ' + kind + (i === sel ? ' on' : '') + (it.tree === 'page' && it.slug === S.slug && S.rev == null ? ' cur' : '') + (it.cwd ? ' cwd' : '');
    const into = h('span', { class: 'chev' });
    const body = it.tree === 'back'
      ? [h('span', { class: 'chev back' }), h('span', { class: 'nm' }, parentOf(it.path) ? h('span', { class: 'dir' }, parentOf(it.path) + '/') : null, baseOf(it.path)), h('span', { class: 'meta' }, it.count === 1 ? '1 page' : it.count + ' pages')]
      : it.tree === 'folder'
        ? [h('span', { class: 'ti' }, svg('folder')), h('span', { class: 'nm' }, it.label), h('span', { class: 'meta' }, String(it.count)), into]
        : it.tree === 'page'
          ? [h('span', { class: 'ti' }, svg('page')), h('span', { class: 'nm' }, it.label), lang ? h('span', { class: 'meta' }, lang) : null]
          : [h('span', { class: 'ti' }, svg(kind)), h('span', { class: 'nm' }, it.dir ? h('span', { class: 'dir' }, it.dir + '/') : null, it.tree === 'new' ? it.label : hl(it.label, q)),
            it.tree === 'new' ? h('span', { class: 'meta' }, 'new page') : it.tree === 'hit-folder' ? h('span', { class: 'meta' }, 'folder') : lang ? h('span', { class: 'meta' }, lang) : null, it.tree === 'hit-folder' ? into : null];
    return h('li', { class: cls, title: it.tree === 'back' ? 'back' : null, onmousemove: () => { if (sel !== i) { sel = i; mark(); } }, onclick: () => pick(i) }, ...body);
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
      items = q ? searchRows(q) : folderRows();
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
    if (sel < 0) sel = tab === 'pages' && !q ? startRow() : 0;
    sel = Math.min(sel, Math.max(0, items.length - 1));
    marked = sel;
    list.classList.toggle('steps', tab === 'pages');
    list.replaceChildren(
      ...items.map((it, i) => it.tree ? treeEl(it, i, q) :
        h('li', { class: 'pal-item' + (i === sel ? ' on' : ''), onmousemove: () => { if (sel !== i) { sel = i; mark(); } }, onclick: () => pick(i) },
          it.thumb ? h('img', { src: it.thumb, alt: '', loading: 'lazy' }) : svg(it.icon || 'page'),
          h('span', null, it.label),
          it.desc ? h('span', { class: 'desc' }, it.desc) : null,
          it.sub ? h('span', { class: 'sub' }, it.sub) : null)),
    );
    if (items.length === 1 && items[0].tree === 'back') list.append(h('li', { class: 'pal-empty' }, 'nothing in this folder yet'));
    if (!items.length) {
      if (tab === 'choose') return list.append(h('li', { class: 'pal-empty' }, 'no match'));
      list.append(h('li', { class: 'pal-empty' },
        tab === 'all' && !q ? 'start typing to search pages, images and commands'
          : tab === 'pages' || tab === 'all'
          ? (q ? ['no match. Press ', h('kbd', null, 'shift+enter'), ` to create ~/${normSlug(newPath(q, tab === 'pages' ? place() : '')) || '?'}`] : S.pages ? 'no pages yet' : 'loading…')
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
    if (it.tree === 'folder' || it.tree === 'back' || it.tree === 'hit-folder') { // step into it, or back out, and keep the palette open
      it.run();
      refresh();
      list.scrollTop = 0;
      mark();
      list.classList.remove('swap', 'in', 'out');
      if (slide) { void list.offsetWidth; list.classList.add(slide); }
      if (document.activeElement !== input && !matchMedia('(pointer: coarse)').matches) input.focus();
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
      if (e.key === 'ArrowRight') { if (it?.tree === 'folder') { e.preventDefault(); pick(sel); } }
      else if (items[0]?.tree === 'back') { e.preventDefault(); pick(0); }
    }
    else if (e.key === 'Backspace' && tab === 'pages' && !input.value && items[0]?.tree === 'back') { e.preventDefault(); pick(0); }
    else if (e.key === 'Enter' && e.shiftKey && tab !== 'choose') {
      e.preventDefault();
      const q = input.value.trim();
      if (!q) return;
      close();
      createPage(tab === 'pages' ? '/' + newPath(q, place()) : q, { rel: true });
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
shortcut('Command palette', 'right / left', 'Open the highlighted folder / go back out (backspace too)');
shortcut('Command palette', 'enter', 'Open the highlighted result');
shortcut('Command palette', 'shift+enter', 'Create a page with the name you typed, in the folder that is open');
shortcut('Command palette', 'esc', 'Close');
