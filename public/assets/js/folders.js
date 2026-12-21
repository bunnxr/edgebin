// Folders. A folder is just a name prefix: the page "notes/linux" lives in the folder "notes" with no record at all.
// Only folders made with mkdir (so an empty one can exist) are stored, in the directory (src/directory.js, "f:" keys).
// This file has the path helpers shared by the commands (cmd-folders.js) and the palette's tree (palette.js).
//
//   S.cwd   the folder the terminal is "in" ('' = the top). Commands that take a page name read it relative to this.

import { S, api, getPages } from './core.js';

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

// ---------- which folders are unfolded in the palette's tree ----------
// Kept in memory only: a folder you unfold stays unfolded every time you reopen the palette, until the site is
// refreshed (reloading the page, or opening it again, starts with everything collapsed). Nothing is saved.

const openSet = new Set();
export const openFolders = () => openSet;
// unfold every folder above a page or folder path (a search hit that is a folder)
export function unfoldTo(path) {
  for (let p = parentOf(path); p; p = parentOf(p)) openSet.add(p);
}
