// Folders. A folder is just a name prefix: the page "notes/linux" lives in the folder "notes" with no record at all.
// Only folders made with mkdir (so an empty one can exist) are stored, in the directory (src/directory.js, "f:" keys).
// This file has the path helpers shared by the commands (cmd-folders.js), the tree and the open-a-page window.
//
//   S.cwd   the folder the terminal is "in" ('' = the top). Commands that take a page name read it relative to this.

import { LS, S, api, getPages, h } from './core.js';
import { go } from './nav.js';
import { modal } from './popups.js';
import { shortcut } from './registry.js';

// ---------- paths ----------

export const cwd = () => S.cwd || '';

// "../x", "/x", "x/y", "." against a folder (default: the one we are in) -> a clean path without slashes at the ends.
// A leading "/" starts at the top. Never goes above the top.
export function absPath(arg, from = cwd()) {
  const a = String(arg ?? '').trim();
  const parts = a.startsWith('/') || a.startsWith('~') ? [] : from.split('/').filter(Boolean);
  for (const seg of a.replace(/^~/, '').split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg.toLowerCase());
  }
  return parts.join('/');
}
// the same for a page reference that may end in @rev
export function absRef(arg, from = cwd()) {
  const at = arg.lastIndexOf('@');
  if (at > 0 && /^\d{1,9}$/.test(arg.slice(at + 1))) return absPath(arg.slice(0, at), from) + arg.slice(at);
  return absPath(arg, from);
}
export const parentOf = (path) => path.split('/').slice(0, -1).join('/');
export const baseOf = (path) => path.split('/').pop();
export const showPath = (p) => '~/' + (p ? p + '/' : '');

// ---------- the tree ----------

let FOLDERS = null; // folders made with mkdir (logged-in people only; the server sends none to guests)
export async function getFolders(force = false) {
  if (FOLDERS && !force) return FOLDERS;
  try { FOLDERS = S.token ? (await api('folders')).folders || [] : []; } catch { FOLDERS = FOLDERS || []; }
  S.folderNames = FOLDERS; // for tab completion in the terminal
  return FOLDERS;
}
export const forgetFolders = () => { FOLDERS = null; };

const node = (path) => ({ path, name: baseOf(path), folders: new Map(), pages: [] });

// pages + made folders -> { path:'', folders: Map(name -> node), pages: [page infos] }, folders and pages sorted by name
export function buildTree(pages, folders = []) {
  const root = node('');
  const dir = (path) => {
    let n = root;
    let at = '';
    for (const seg of path.split('/').filter(Boolean)) {
      at = at ? at + '/' + seg : seg;
      if (!n.folders.has(seg)) n.folders.set(seg, node(at));
      n = n.folders.get(seg);
    }
    return n;
  };
  for (const f of folders) dir(f);
  for (const p of pages) dir(parentOf(p.slug)).pages.push(p);
  const sort = (n) => {
    n.folders = new Map([...n.folders].sort((a, b) => a[0].localeCompare(b[0])));
    n.pages.sort((a, b) => baseOf(a.slug).localeCompare(baseOf(b.slug)));
    n.folders.forEach(sort);
  };
  sort(root);
  return root;
}
export const folderAt = (root, path) => path.split('/').filter(Boolean).reduce((n, seg) => n && n.folders.get(seg), root) || null;
export const countPages = (n) => n.pages.length + [...n.folders.values()].reduce((t, f) => t + countPages(f), 0);
export function allPages(n) {
  return [...n.pages, ...[...n.folders.values()].flatMap(allPages)];
}
export async function loadTree(force = false) {
  const [pages, folders] = await Promise.all([getPages(force), getFolders(force)]);
  return buildTree(pages, folders);
}

// ---------- the tree window (ctrl+shift+e, `tree`) ----------

let openSet = null;
const loadOpen = () => { if (!openSet) { try { openSet = new Set(JSON.parse(LS.get('tree') || '[]')); } catch { openSet = new Set(); } } return openSet; };
const saveOpen = () => LS.set('tree', JSON.stringify([...openSet]));

export async function openTree() {
  const root = await loadTree(true);
  const open = loadOpen();
  // show where you are: the folders above the open page are open
  const here = S.slug || '';
  for (let p = parentOf(here); p; p = parentOf(p)) open.add(p);
  let rows = []; // visible rows in order: { kind, path|slug, depth, ... }
  let sel = 0;
  const list = h('div', { class: 'tree', role: 'tree', tabindex: '0' });
  const foot = h('div', { class: 'tree-foot' });

  const flatten = (n, depth, out) => {
    for (const [name, f] of n.folders) {
      const isOpen = open.has(f.path);
      out.push({ kind: 'folder', path: f.path, name, depth, open: isOpen, count: countPages(f), node: f });
      if (isOpen) {
        flatten(f, depth + 1, out);
        if (!f.folders.size && !f.pages.length) out.push({ kind: 'empty', depth: depth + 1, parent: f.path });
      }
    }
    for (const p of n.pages) out.push({ kind: 'page', slug: p.slug, name: baseOf(p.slug), depth, page: p });
    return out;
  };
  const paint = () => {
    rows = flatten(root, 0, []);
    if (!rows.length) { list.replaceChildren(h('div', { class: 'tree-empty' }, 'no pages yet')); return; }
    sel = Math.min(sel, rows.length - 1);
    list.replaceChildren(...rows.map((r, i) => {
      const guides = Array.from({ length: r.depth }, () => h('span', { class: 'tg' }));
      const cls = 'tn ' + r.kind + (i === sel ? ' sel' : '') + (r.kind === 'page' && r.slug === here ? ' cur' : '') + (r.kind === 'folder' && r.path === cwd() ? ' cwd' : '');
      if (r.kind === 'empty') return h('div', { class: 'tn empty', 'data-i': i }, ...guides, h('span', { class: 'chev none' }), h('span', { class: 'nm' }, 'empty'));
      if (r.kind === 'folder') {
        return h('div', { class: cls, role: 'treeitem', 'aria-expanded': String(r.open), 'data-i': i, onclick: () => { sel = i; toggle(r); } },
          ...guides, h('span', { class: 'chev' + (r.open ? ' open' : '') }), h('span', { class: 'nm' }, r.name), h('span', { class: 'meta' }, String(r.count)));
      }
      const lang = r.page.lang && r.page.lang !== 'md' ? r.page.lang : '';
      return h('div', { class: cls, role: 'treeitem', 'data-i': i, title: r.page.title || r.slug, onclick: () => { sel = i; choose(r); } },
        ...guides, h('span', { class: 'chev none' }), h('span', { class: 'nm' }, r.name), lang ? h('span', { class: 'meta' }, lang) : '');
    }));
    list.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
    foot.textContent = `${allPages(root).length} page${allPages(root).length === 1 ? '' : 's'} · enter opens · ← → fold · esc closes`;
  };
  const toggle = (r) => { open.has(r.path) ? open.delete(r.path) : open.add(r.path); saveOpen(); paint(); };
  const choose = (r) => { win.close(); go(r.slug); };
  const key = (e) => {
    const r = rows[sel];
    const move = (d) => { sel = Math.max(0, Math.min(rows.length - 1, sel + d)); paint(); };
    if (e.key === 'ArrowDown') move(1);
    else if (e.key === 'ArrowUp') move(-1);
    else if (e.key === 'Home') { sel = 0; paint(); }
    else if (e.key === 'End') { sel = rows.length - 1; paint(); }
    else if (e.key === 'ArrowRight' && r?.kind === 'folder') { if (!r.open) toggle(r); else move(1); }
    else if (e.key === 'ArrowLeft' && r) {
      if (r.kind === 'folder' && r.open) toggle(r);
      else { // up to the folder this row is in
        const up = r.kind === 'page' ? parentOf(r.slug) : r.kind === 'folder' ? parentOf(r.path) : r.parent;
        const i = rows.findIndex((x) => x.kind === 'folder' && x.path === up);
        if (i >= 0) { sel = i; paint(); }
      }
    } else if (e.key === 'Enter' && r) { r.kind === 'folder' ? toggle(r) : r.kind === 'page' ? choose(r) : 0; }
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  list.addEventListener('keydown', key);
  const win = modal('pages', h('div', { class: 'tree-wrap' }, list, foot), { wide: false });
  win.box.classList.add('tree-win');
  paint();
  sel = Math.max(0, rows.findIndex((r) => r.kind === 'page' && r.slug === here));
  paint();
  list.focus();
}

shortcut('Everywhere', 'ctrl+shift+e', 'Pages and folders as a tree');
