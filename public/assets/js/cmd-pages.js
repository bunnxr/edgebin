// Terminal commands for pages (folders are in cmd-folders.js): help, open, cat, new, edit, save, rm, mv, cp, history, restore, diff, grep, raw, preview, detect.
import { moveBackground } from './background.js';
import { $, CACHE, S, ago, api, copy, enc, fmtSize, getPages, h, infoFrom, normSlug, parseRef, rawUrl, toast, todoPage, touchPages, pad } from './core.js';
import { detectLang, langLabel } from './lang.js';
import { LIVE, canEdit, currentText } from './live.js';
import { ED } from './render.js';
import { go } from './nav.js';
import { openPreview, startEdit } from './popups.js';
import { TERM } from './terminal.js';
import { CMDS, cmd } from './registry.js';
import { createPage } from './palette.js';
import { absRef, newPath, outside, parentOf, stayMsg } from './folders.js';
import { movePlace } from './place.js';
import { openHelp } from './help.js';
import { diffList } from '../diff.js';
export { pad }; // it lives in core.js; other files take it from here

export const pageLink = (slug, label = slug, hash = '') => h('span', { class: 'click', onclick: () => go(slug, { hash }) }, label);
export const resolve = (arg) => {
  if (!arg || arg === '.') return { slug: S.slug, rev: S.rev };
  if (arg === '~' || arg === '/') return { slug: 'index', rev: null };
  if (arg === '..') return { slug: S.slug.includes('/') ? S.slug.split('/').slice(0, -1).join('/') : 'index', rev: null };
  const r = parseRef(absRef(arg)); // a name is read from the folder the terminal is in (cd), "/x" from the top
  if (!r.slug) throw new Error(`invalid page name: ${arg}`);
  return r;
};
export const refStr = (r) => r.slug + (r.rev != null ? '@' + r.rev : '');

cmd('help ?', {
  usage: '[-t]', desc: 'open the help window: every shortcut and command (-t: print the short list here)', pal: true,
  run(args, io) {
    if (!args.includes('-t')) return openHelp();
    io.out([h('span', { class: 'acc' }, 'commands'), h('span', { class: 'dim' }, '  (page = name, name@rev, ~, ..)')]);
    for (const c of Object.values(CMDS)) {
      if (c.alias) continue;
      const aliases = Object.values(CMDS).filter((x) => x.alias && x.name === c.name).map((x) => Object.keys(CMDS).find((k) => CMDS[k] === x));
      io.out([h('span', { class: 'ok' }, pad(c.name, 9)), h('span', { class: 'cy' }, pad(c.usage || '', 22)), h('span', { class: 'dim' }, c.desc + (aliases.length ? `  (${aliases.join(', ')})` : ''))]);
    }
    io.out('');
    io.out([h('span', { class: 'acc' }, 'keys'), h('span', { class: 'dim' }, '  ctrl+space or ctrl+k palette · ` or caps lock twice: terminal · ctrl+n new page · ctrl+f find · type help for the full list')]);
    io.out(h('span', { class: 'dim' }, '      notes: enter new item · "- " list · "[] " checklist · "# " heading · ``` code · right-click selected text to format'));
    io.out(h('span', { class: 'dim' }, '      everything saves live · ctrl+s saves a revision · alt+p preview (code) · paste or drop images'));
  },
});
cmd('open', {
  usage: '<page>', desc: 'open a page (cd also opens one, and goes into folders)',
  async run(args) {
    if (args[0] === '-') return history.back();
    await go(refStr(resolve(args[0] || '~')));
  },
});
cmd('home', { desc: 'go to the main page', pal: true, run: () => go('index') });
cmd('todo', {
  usage: '[tz <zone> | hour <0-23> | time]', desc: 'open your todo page (bunnxr: bunny/todo, sanji: sanji/todo; created the first time); or set when its day turns over', pal: true, prints: true,
  async run(args, io) {
    if (!args.length) return createPage(todoPage(), { lang: 'todo' });
    const [what, ...rest] = args;
    if (what === 'time' || what === 'tz' || what === 'hour') {
      const s = (await api('settings')).settings || {};
      const tz = s.todoTz || 'Asia/Kolkata';
      const hour = Number.isInteger(s.todoHour) ? s.todoHour : 3;
      const val = rest.join(' ');
      if (what === 'time' || !val) return io.out(`ticked tasks move to the history at ${String(hour).padStart(2, '0')}:00 ${tz}`);
      if (!S.token) return io.err('login required (run: login)');
      const body = what === 'tz' ? { todoTz: val } : { todoHour: Number(val) };
      if (what === 'hour' && !(Number.isInteger(body.todoHour) && body.todoHour >= 0 && body.todoHour < 24)) return io.err('hour is a number from 0 to 23');
      try { const r = await api('settings', { method: 'PUT', json: body }); io.ok(`ticked tasks now move to the history at ${String(r.settings.todoHour ?? 3).padStart(2, '0')}:00 ${r.settings.todoTz || 'Asia/Kolkata'}`); }
      catch (e) { io.err(what === 'tz' ? `${e.message} (a zone name like Asia/Kolkata or Europe/London)` : e.message); }
      return;
    }
    io.err('usage: todo | todo time | todo tz Europe/London | todo hour 4');
  },
});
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
cmd('new touch', { usage: '[name]', desc: 'create a page in your own folder (random id if no name; a full path like bunny/scripts/x also works)', pal: true, key: 'ctrl+n', run: (args) => createPage(args.join('-'), { rel: true }) });
cmd('edit vi vim nano', {
  usage: '[page]', desc: 'edit the current or a named page', pal: true,
  async run(args) {
    if (args[0]) {
      const r = resolve(args[0]);
      if (r.slug !== S.slug || S.rev != null) return (await getPages()).some((p) => p.slug === r.slug) ? createPage(r.slug) : createPage(args[0], { rel: true });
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
  usage: '<page> [-f]', desc: 'delete a page and its history (-f, or -rf: without asking)', auth: true, prints: true,
  async run(args, io) {
    const name = args.find((a) => !a.startsWith('-'));
    if (!name) return io.err('usage: rm [-rf] <page>');
    const r = resolve(name);
    if (!args.some((a) => /^-[a-z]*f/.test(a)) && !confirm(`Delete ~/${r.slug} and all its revisions?`)) return io.dim('aborted');
    await api('pages/' + enc(r.slug), { method: 'DELETE' });
    touchPages({ slug: r.slug, deleted: true });
    CACHE.drop(r.slug);
    io.ok(`removed ~/${r.slug}`);
    if (r.slug === S.slug) go('index');
  },
});
export async function moveOrCopy(kind, args, io) {
  if (!args.length) return io.err(`usage: ${kind === 'move' ? 'mv' : 'cp'} [from] <to>`);
  const from = args.length > 1 ? resolve(args[0]).slug : S.slug;
  const last = args[args.length - 1];
  // a copy is a new page, so it stays in your folder; mv goes exactly where you say
  const to = kind === 'move' ? resolve(last).slug : normSlug(newPath(last));
  if (!to) return io.err(`invalid page name: ${last}`);
  if (kind === 'copy' && outside(to)) return io.err(stayMsg(to));
  const r = await api(kind, { method: 'POST', json: { from, to } });
  if (kind === 'move') { touchPages({ slug: from, deleted: true }); CACHE.drop(from); movePlace(from, to); moveBackground(from, to); }
  touchPages(infoFrom(to, r.meta));
  io.ok(`${kind === 'move' ? 'renamed' : 'copied'} ~/${from} → `);
  io.out(pageLink(to, '~/' + to));
  if (r.relinked) io.dim(`updated links in ${r.relinked} other page${r.relinked === 1 ? '' : 's'}`);
  if (kind === 'move' && from === S.slug) go(to);
}
// a plain new name keeps the page in its folder
const inPlace = (name) => (name.includes('/') ? name : '/' + [parentOf(S.slug), name].filter(Boolean).join('/'));
cmd('rename', {
  usage: '<new name>', desc: 'rename this page; its web address changes too and links to it are updated', auth: true, prints: true, pal: true,
  run: (a, io) => (a.length ? moveOrCopy('move', [inPlace(a.join('-'))], io) : io.err('usage: rename <new name>  (spaces become dashes)')),
});
cmd('mv', { usage: '[from] <to>', desc: 'move or rename a page (keeps history); the way to put one outside your folder: mv bunny/x /x', auth: true, prints: true, run: (a, io) => moveOrCopy('move', a, io) });
cmd('cp', { usage: '[from] <to>', desc: 'duplicate a page', auth: true, prints: true, run: (a, io) => moveOrCopy('copy', a, io) });
cmd('history log', {
  usage: '[page]', desc: 'list the versions of a page (also the branch button at the top)', auth: true, pal: true, prints: true,
  async run(args, io) {
    const r = resolve(args[0]);
    const d = await api('history/' + enc(r.slug));
    io.dim(`history of ~/${r.slug}`);
    for (const v of d.revisions) {
      const target = `${r.slug}@${v.rev}`;
      io.out([
        io.link(pad('rev ' + v.rev, 9), () => go(target)),
        h('span', { class: 'dim' }, pad(fmtSize(v.size), 10), pad(ago(v.updated), 12)),
        h('span', { class: 'cy' }, pad(v.author || '', 10)),
        v.summary ? h('span', null, v.summary + '  ') : null,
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
    const r = await api('pages/' + enc(S.slug), { method: 'PUT', json: { content: old.content, lang: old.meta.l, summary: `Restored version ${rev}` } });
    io.ok(`restored rev ${rev} as rev ${r.meta.r}`);
    go(S.slug);
  },
});
cmd('diff', {
  usage: '<rev> [rev2]', desc: 'diff a revision against latest (or rev2)', auth: true, prints: true,
  async run(args, io) {
    const a = Number(args[0]);
    if (!a) return io.err('usage: diff <rev> [rev2]');
    const b = args[1] ? Number(args[1]) : null;
    const [da, db] = await Promise.all([api(`pages/${enc(S.slug)}@${a}`), api(`pages/${enc(S.slug)}` + (b ? '@' + b : ''))]);
    const [A, B] = [da.content.split('\n'), db.content.split('\n')];
    const d = []; // [sign, line]
    let [i, j] = [0, 0];
    for (const [t, n] of diffList(A, B)) for (let k = 0; k < n; k++) { d.push([t, t === '+' ? B[j] : A[i]]); if (t !== '+') i++; if (t !== '-') j++; }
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
cmd('copy', {
  usage: '[page]', desc: 'copy the text of this page (or another page) to the clipboard',
  async run(args, io) {
    const r = resolve(args[0]);
    const here = r.slug === S.slug && r.rev === S.rev;
    const text = here ? (S.page && !S.page.current ? S.page.content : currentText()) : (await api('pages/' + enc(r.slug) + (r.rev != null ? '@' + r.rev : ''))).content;
    await copy(text, 'content copied');
    io.ok(`copied ~/${refStr(r)} (${text.length} character${text.length === 1 ? '' : 's'})`);
  },
});
cmd('raw', { usage: '[page]', desc: 'open raw text in a new tab', pal: true, run: async (args) => {
  const r = resolve(args[0]);
  if (r.rev == null) return window.open(rawUrl(r.slug), '_blank');
  // an older version needs the login, which a plain link does not carry: show its text from here
  const w = window.open('', '_blank');
  try {
    const { content } = await api(`pages/${enc(r.slug)}@${r.rev}`);
    if (w) w.location = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }));
  } catch (e) { w?.close(); toast(e.message, 'err'); }
} });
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
