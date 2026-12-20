// Terminal commands for folders: mkdir, rmdir, cd, ls, tree (and folder support in mv and rm).
// A folder is a name prefix (see folders.js); `cd` moves the terminal into one and page names then read relative to it.
import { CACHE, S, ago, api, enc, fmtSize, getPages, h, touchPages } from './core.js';
import { langLabel } from './lang.js';
import { go } from './nav.js';
import { CMDS, cmd } from './registry.js';
import { pad, pageLink, refStr, resolve } from './cmd-pages.js';
import { absPath, allPages, baseOf, countPages, cwd, folderAt, forgetFolders, getFolders, loadTree, openTree, parentOf, showPath } from './folders.js';

const folderLink = (path, label = baseOf(path) + '/') => h('span', { class: 'click fl', onclick: () => cdTo(path) }, label);
function cdTo(path) {
  S.cwd = path;
  import('./terminal.js').then(({ TERM }) => { TERM.setPs1(); TERM.run('ls', { quiet: false }); });
}
const needName = (io, usage) => io.err('usage: ' + usage);

cmd('mkdir', {
  usage: '<folder> [more...]', desc: 'make a folder (folders inside folders too: mkdir notes/work)', auth: true, prints: true, pal: true,
  async run(args, io) {
    const names = args.filter((a) => !a.startsWith('-'));
    if (!names.length) return needName(io, 'mkdir <folder> [more...]');
    for (const n of names) {
      const path = absPath(n);
      if (!path) { io.err(`mkdir: ${n}: invalid name`); continue; }
      const r = await api('folders', { method: 'POST', json: { path } });
      if (r.made.length) io.ok(`made ${showPath(path)}`); else io.dim(`${showPath(path)} is already there`);
    }
    forgetFolders();
  },
});

cmd('rmdir', {
  usage: '<folder> [more...]', desc: 'remove an empty folder (rm -r removes one with pages in it)', auth: true, prints: true,
  async run(args, io) {
    const names = args.filter((a) => !a.startsWith('-'));
    if (!names.length) return needName(io, 'rmdir <folder> [more...]');
    const root = await loadTree(true);
    for (const n of names) {
      const path = absPath(n);
      const f = path && folderAt(root, path);
      if (!f) { io.err(`rmdir: ${n}: no such folder`); continue; }
      if (f.folders.size || f.pages.length) { io.err(`rmdir: ${showPath(path)}: not empty (move or delete what is inside first)`); continue; }
      try { await api('folders?path=' + enc(path), { method: 'DELETE' }); io.ok(`removed ${showPath(path)}`); } catch (e) { io.err(`rmdir: ${e.message}`); }
      if (S.cwd === path || S.cwd.startsWith(path + '/')) S.cwd = parentOf(path);
    }
    forgetFolders();
  },
});

// cd <folder> goes into it; cd <page> opens the page (and goes into its folder); cd / cd ~ / cd / goes to the top; cd .. up; cd - back
let prev = '';
cmd('cd', {
  usage: '[folder|page]', desc: 'go into a folder (cd .. up, cd - back, cd alone: the top) or open a page', prints: true,
  async run(args, io) {
    const arg = args[0];
    const to = (p) => { prev = cwd(); S.cwd = p; };
    if (!arg || arg === '~' || arg === '/') return to('');
    if (arg === '-') { const p = prev; prev = cwd(); S.cwd = p; return io.dim(showPath(p)); }
    if (/@\d+$/.test(arg)) return go(refStr(resolve(arg))); // a revision: a page
    const path = absPath(arg);
    const root = await loadTree();
    if (!path) return to('');
    if (folderAt(root, path)) { to(path); return; }
    const page = (await getPages()).find((p) => p.slug === path) || (await getPages()).find((p) => p.slug === absPath(arg, ''));
    if (page) { to(parentOf(page.slug)); return go(page.slug); }
    io.err(`cd: ${arg}: no such folder or page${S.token ? ' (mkdir makes a folder)' : ''}`);
  },
});

// ls: the folders and pages in a folder. -l details, -a every page everywhere (a flat list)
cmd('ls ll', {
  usage: '[-l] [-a] [folder]', desc: 'list the folders and pages here (-l details, -a all pages everywhere)', pal: true, prints: true,
  async run(args, io) {
    const long = args.some((a) => /^-[a-z]*l/.test(a));
    const all = args.some((a) => /^-[a-z]*a/.test(a));
    const arg = args.find((a) => !a.startsWith('-')) || '';
    const root = await loadTree(true);
    let path = absPath(arg);
    let pages, folders, title = '';
    if (all) {
      pages = (await getPages()).filter((p) => !arg || p.slug === path || p.slug.startsWith(path + '/') || p.slug.startsWith(arg));
      folders = [];
    } else {
      const f = folderAt(root, path);
      if (f) { pages = f.pages; folders = [...f.folders.values()]; title = path; }
      else { // not a folder: a page, or the start of some page names
        const hit = (await getPages()).filter((p) => p.slug === path || p.slug.startsWith(arg));
        if (!hit.length) return io.err(`ls: ${arg}: no such folder or page`);
        pages = hit; folders = [];
      }
    }
    // a small header says where you are (this is what pwd used to be), with what is in it
    const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
    const parts = [folders.length ? plural(folders.length, 'folder') : '', pages.length ? plural(pages.length, 'page') : ''].filter(Boolean);
    const where = all ? (arg ? `all pages matching "${arg}"` : 'all pages') : title !== '' || folderAt(root, path) ? showPath(path) : `pages matching "${arg}"`;
    io.out([h('span', { class: 'acc' }, where), h('span', { class: 'dim' }, '   ' + (parts.join(' · ') || 'empty'))]);
    if (!parts.length) return;
    const label = (p) => (all || (!folderAt(root, path) && p.slug.includes('/')) ? p.slug : baseOf(p.slug));
    if (!long) {
      const line = [];
      folders.forEach((f) => { if (line.length) line.push('  '); line.push(folderLink(f.path)); });
      if (folders.length && pages.length) line.push(h('span', { class: 'dim' }, '   '));
      pages.forEach((p, i) => { if (line.length && (i || !folders.length)) line.push('  '); line.push(pageLink(p.slug, label(p))); });
      return io.out(line);
    }
    io.dim(`${pad('vis', 9)}${pad('lang', 9)}${pad('rev', 5)}${pad('size', 9)}${pad('by', 9)}${pad('updated', 10)}name`);
    for (const f of folders) {
      io.out([h('span', { class: 'dim' }, pad('-', 9) + pad('folder', 9) + pad('', 5) + pad(plural(countPages(f), 'page'), 9) + pad('', 9) + pad('', 10)), folderLink(f.path)]);
    }
    for (const p of pages) {
      io.out([h('span', { class: p.vis === 'public' ? 'ok' : p.vis === 'private' ? 'err' : 'warn' }, pad(p.vis, 9)),
        pad(langLabel(p.lang), 9), pad(p.rev, 5), pad(fmtSize(p.size), 9), h('span', { class: 'cy' }, pad(p.author || '-', 9)), h('span', { class: 'dim' }, pad(ago(p.updated), 10)), pageLink(p.slug, label(p)),
        p.title ? h('span', { class: 'dim' }, '  ' + p.title) : '', p.expires ? h('span', { class: 'warn' }, '  exp ' + ago(p.expires)) : '', p.burn ? h('span', { class: 'err' }, '  burn') : '']);
    }
  },
});
CMDS.ll.run = (args, io) => CMDS.ls.run(['-l', ...args], io);

// tree: the window; tree -t prints it here
cmd('tree', {
  usage: '[-t] [folder]', desc: 'pages and folders as a tree (a window; -t prints it in the terminal)', pal: true, prints: true, key: 'ctrl+shift+e',
  async run(args, io) {
    if (!args.includes('-t')) return openTree();
    const arg = args.find((a) => !a.startsWith('-')) || '';
    const root = await loadTree(true);
    const start = arg ? folderAt(root, absPath(arg)) : folderAt(root, cwd());
    if (!start) return io.err(`tree: ${arg}: no such folder`);
    const total0 = allPages(start).length;
    io.out([h('span', { class: 'acc' }, showPath(start.path)), h('span', { class: 'dim' }, `   ${total0} page${total0 === 1 ? '' : 's'}`)]);
    const walk = (n, prefix) => {
      const kids = [...[...n.folders.values()].map((f) => ({ f })), ...n.pages.map((p) => ({ p }))];
      kids.forEach((k, i) => {
        const last = i === kids.length - 1;
        const branch = prefix + (last ? '└── ' : '├── ');
        if (k.f) { io.out([h('span', { class: 'dim' }, branch), folderLink(k.f.path, baseOf(k.f.path) + '/'), h('span', { class: 'dim' }, `  ${countPages(k.f)}`)]); walk(k.f, prefix + (last ? '    ' : '│   ')); }
        else io.out([h('span', { class: 'dim' }, branch), pageLink(k.p.slug, baseOf(k.p.slug))]);
      });
    };
    walk(start, '');
  },
});

// mv and rm understand folders: moving one moves every page inside it, rm -r deletes them
const plainMv = CMDS.mv.run;
CMDS.mv.run = async (args, io) => {
  const names = args.filter((a) => !a.startsWith('-'));
  if (names.length === 2) {
    const root = await loadTree(true);
    const from = absPath(names[0]);
    const src = from && folderAt(root, from);
    if (src) {
      let to = absPath(names[1]);
      if (folderAt(root, to)) to = to + '/' + baseOf(from); // mv a b, when b is a folder: a goes inside b
      if (to === from || to.startsWith(from + '/')) return io.err('mv: a folder cannot move into itself');
      const pages = allPages(src);
      for (const p of pages) {
        const dest = to + p.slug.slice(from.length);
        const r = await api('move', { method: 'POST', json: { from: p.slug, to: dest } });
        touchPages({ slug: p.slug, deleted: true });
        CACHE.drop(p.slug);
        touchPages({ ...p, slug: dest, rev: r.meta?.r ?? p.rev, updated: r.meta?.u ?? p.updated });
      }
      await api('folders/move', { method: 'POST', json: { from, to } });
      forgetFolders();
      if (S.cwd === from || S.cwd.startsWith(from + '/')) S.cwd = to + S.cwd.slice(from.length);
      io.ok(`moved ${showPath(from)} → ${showPath(to)}  (${pages.length} page${pages.length === 1 ? '' : 's'})`);
      if (S.slug === from || S.slug.startsWith(from + '/')) go(to + S.slug.slice(from.length));
      return;
    }
  }
  return plainMv(args, io);
};
CMDS.cp.run = ((plainCp) => async (args, io) => {
  const first = args.find((a) => !a.startsWith('-'));
  if (first && args.length > 1 && folderAt(await loadTree(), absPath(first))) return io.err('cp: that is a folder (copying folders is not supported)');
  return plainCp(args, io);
})(CMDS.cp.run);
CMDS.rm.run = ((plainRm) => async (args, io) => {
  const name = args.find((a) => !a.startsWith('-'));
  const root = name ? await loadTree() : null;
  const f = name && absPath(name) && folderAt(root, absPath(name));
  if (f) {
    const path = absPath(name);
    if (!args.some((a) => /^-[a-z]*r/i.test(a))) return io.err(`rm: ${showPath(path)} is a folder: rmdir removes an empty one, rm -r removes it with everything inside`);
    const pages = allPages(f);
    if (!args.some((a) => /^-[a-z]*f/.test(a)) && !confirm(`Delete the folder ${showPath(path)} with ${pages.length} page${pages.length === 1 ? '' : 's'} and all their revisions?`)) return io.dim('aborted');
    for (const p of pages) {
      await api('pages/' + enc(p.slug), { method: 'DELETE' });
      touchPages({ slug: p.slug, deleted: true });
      CACHE.drop(p.slug);
    }
    // inner folders first, then this one
    const dirs = [];
    const collect = (n) => { n.folders.forEach((c) => collect(c)); dirs.push(n.path); };
    collect(f);
    for (const d of dirs) await api('folders?path=' + enc(d), { method: 'DELETE' }).catch(() => {});
    forgetFolders();
    if (S.cwd === path || S.cwd.startsWith(path + '/')) S.cwd = parentOf(path);
    io.ok(`removed ${showPath(path)} (${pages.length} page${pages.length === 1 ? '' : 's'})`);
    if (S.slug.startsWith(path + '/')) go('index');
    return;
  }
  return plainRm(args, io);
})(CMDS.rm.run);
