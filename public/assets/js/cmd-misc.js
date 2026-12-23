// Terminal commands for everything else: url, dl, curl, upload, images, set, stat, login, logout, whoami, who, theme, wrap, export, clear, date, echo, exit.
import { $, LS, PRIV, S, ago, api, canUpload, copy, enc, fmtDate, fmtSize, getPages, h, normSlug, rawUrl, toast, urlFor } from './core.js';
import { EXT } from '../doc.js';
import { langLabel } from './lang.js';
import { filePick, view } from './layout.js';
import { LIVE, canEdit, currentText, onSaved } from './live.js';
import { ED, render } from './render.js';
import { go, loadPage } from './nav.js';
import { getImages, useImage } from './images.js';
import { updateStatus } from './status.js';
import { TERM } from './terminal.js';
import { cmd } from './registry.js';
import { forgetAccountPrefs, loadGlobalPrefs } from './prefs.js';
import { pad, resolve } from './cmd-pages.js';
import { openFind } from './findbar.js';
import { openCapture } from './capture.js';
import { runExport } from './export.js';
import { newPath, outside, stayMsg } from './folders.js';
import { forgetPlaces } from './place.js';

cmd('url share yank', {
  usage: '[-raw] [page]', desc: 'copy the link to a page (-raw: serve its raw text publicly at bunnxr.com/<name>)', pal: true, prints: true,
  async run(args, io) {
    const raw = args.includes('-raw');
    const r = resolve(args.find((a) => a !== '-raw'));
    if (!raw) { copy(location.origin + urlFor(r.slug, r.rev), 'link copied'); return; }
    if (!S.token) return io.err('url -raw: log in first');
    if (r.rev != null) return io.err('url -raw: pick the current version of the page, not an old revision');
    if (r.slug !== S.slug) return io.err('url -raw: open the page first, then run it');
    if (!S.page) return io.err('url -raw: save the page first');
    let prov;
    try { prov = (await api('links')).providers?.[0]; } catch (e) { return io.err('url -raw: ' + e.message); }
    if (!prov) return io.err('url -raw: no link service is connected (the SHORTENER binding in wrangler.toml)');
    io.dim('the raw text of this page will be public to read at that address. Editing stays private to you.');
    TERM.ask(`where do you want to serve the raw file? ${prov.host}/`, async (name) => {
      name = name.trim().toLowerCase().replace(/^\/+/, '').replace(new RegExp('^' + prov.host.replace(/\./g, '\\.') + '/'), '');
      if (!name) return TERM.print('aborted', 'dim');
      try {
        const res = await api('pages/' + enc(S.slug), { method: 'PUT', json: { link: name, linker: prov.id, linkRaw: true } });
        onSaved({ meta: res.meta });
        const addr = `https://${prov.host}/${name}`;
        copy(addr, 'link copied');
        TERM.print(`serving the raw file at ${addr}  (copied)`, 'ok');
      } catch (e) { TERM.print('url -raw: ' + e.message, 'err'); }
    }, { secret: false });
  },
});
// an older version needs the login, which a plain link does not carry
async function downloadOld(r, native) {
  try {
    const { content, meta } = await api(`pages/${enc(r.slug)}@${r.rev}`);
    const base = r.slug.split('/').pop();
    const ext = native ? EXT[meta.l] || 'txt' : 'md';
    const a = h('a', { href: URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' })), download: ext === 'Dockerfile' ? ext : `${base}.${ext}` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  } catch (e) { toast(e.message, 'err'); }
}
cmd('dl download', { usage: '[-n] [page]', desc: 'download the page as a .md file (-n: with its own extension, like .py)', pal: true, run: (args) => { const r = resolve(args.find((a) => a !== '-n')); if (r.rev != null) return downloadOld(r, args.includes('-n')); location.href = rawUrl(r.slug, r.rev) + (args.includes('-n') ? '?dl=native' : '?dl'); } });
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
    io.dim('# or use the ebin helper:  echo hi | ebin   ·   ebin file.py   ·   ebin -n notes/todo todo.md');
  },
});
cmd('upload img', { desc: 'upload image(s)', pal: true, run: () => { if (!canUpload()) return TERM.print('upload: login required', 'err'); filePick.click(); } });
cmd('images', {
  desc: 'list uploaded images', pal: true, auth: true, prints: true,
  async run(_, io) {
    const imgs = await getImages(true);
    if (!imgs.length) return io.dim('no images yet');
    for (const i of imgs) {
      io.out([io.link(pad(i.file, 18), () => useImage(i)), h('span', { class: 'dim' }, pad(fmtSize(i.size), 10), pad(ago(i.uploaded), 10)), h('span', { class: 'cy' }, pad(i.by || '', 9)), i.name, '  ', h('a', { href: i.path, target: '_blank' }, 'open')]);
    }
    io.dim(`${imgs.length} image(s) · click a name to ${canEdit() ? 'insert it' : 'copy its markdown'}`);
  },
});
cmd('prune', {
  usage: '[-f]', desc: 'delete uploaded images that no page uses (without -f it only lists them)', auth: true, prints: true,
  async run(args, io) {
    const force = args.includes('-f');
    const r = await api('images/prune' + (force ? '' : '?dry=1'), { method: 'POST' });
    S.images = null;
    if (!r.images.length) return io.dim(`nothing to remove (${r.kept} image(s) in use or newer than an hour)`);
    for (const i of r.images) io.out([pad(i.file, 18), h('span', { class: 'dim' }, pad(fmtSize(i.size), 10), pad(ago(i.uploaded), 10)), i.name]);
    if (force) io.ok(`deleted ${r.images.length} image(s), ${fmtSize(r.bytes)} freed`);
    else io.dim(`${r.images.length} unused image(s), ${fmtSize(r.bytes)}. Run prune -f to delete them`);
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
    if (!map[key] || (!val && key !== 'title')) return io.err('usage: set lang py | set vis public|common|private | set exp 1h|1d|1w|never | set burn on|off | set title text');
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
    row('title', m.t || '-');
    row('lang', langLabel(S.doc && here ? S.doc.lang : m.l));
    if (m.k) row('link', m.k.replace(':', ' → ') + (m.km === 'raw' ? ' (raw file)' : ''));
    row('vis', m.v, m.v === 'public' ? 'ok' : m.v === 'private' ? 'err' : 'warn');
    row('rev', m.r + (m.latest ? ` of ${m.latest}` : ''));
    row('size', `${fmtSize(m.s || 0)} · ${d.content.split('\n').length} lines`);
    row('edited by', m.a || '-');
    row('created', fmtDate(m.c));
    row('updated', `${fmtDate(m.u)} (${ago(m.u)})`);
    row('expires', m.x ? `${fmtDate(m.x)} (${ago(m.x)})` : 'never');
    row('burn', m.b ? 'yes' : 'no');
    if (here && LIVE.st.peers.length) row('here now', LIVE.st.peers.map((p) => p.name).join(', '));
    row('raw', location.origin + rawUrl(r.slug, r.rev));
  },
});
export function logoutLocal(msg) {
  S.token = '';
  S.user = '';
  LS.set('token', null);
  LS.set('user', null);
  forgetPlaces(); // where you were on each page
  PRIV.clear(); // private pages kept for offline use go with the login
  forgetAccountPrefs(); // so does the caret / font / theme saved on that account
  S.pages = null;
  S.images = null;
  if (msg) toast(msg, 'err');
  navigator.serviceWorker?.controller?.postMessage('forget-pages'); // saved copies of pages are gone with the login
  updateStatus();
  TERM.setPs1();
}
const weakNote = (io) => io.out([h('span', { class: 'warn' }, 'your token is short, so it could be guessed. '), h('span', { class: 'dim' }, 'Replace it with a long random one: openssl rand -hex 32')]);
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
        if (who.configured) io.err('login: that token is not right');
        else io.err('login: the worker has no user tokens. Add Secrets named TOKEN_BUNNXR and TOKEN_SANJI (Settings → Variables and Secrets), then deploy');
        return;
      }
      LS.set('token', t);
      S.user = who.user || 'root';
      LS.set('user', S.user);
      S.pages = null;
      S.images = null;
      loadGlobalPrefs(); // this account's own caret / font / theme
      io.ok(`logged in as ${S.user}. The token stays in this browser until you run logout`);
      if (who.weak) weakNote(io);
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
    if (S.page?.meta?.v !== 'public' || S.rev != null) { S.page = null; S.doc = null; S.needAuth = true; render(); }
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
      : [h('span', { class: 'warn' }, 'guest'), h('span', { class: 'dim' }, `: the main page is open to you (images up to ${w.guestUploadMB} MB). Run login to edit other pages`)]);
    if (w.weak) weakNote(io);
  },
});
cmd('who', {
  desc: 'who is on this page right now', prints: true,
  run(_, io) {
    if (!LIVE.st.peers.length) return io.dim(LIVE.st.status === 'live' ? 'just you' : 'not connected');
    for (const p of LIVE.st.peers) io.out([h('span', { style: `color:${p.color}` }, '● ', pad(p.name, 14)), h('span', { class: 'dim' }, p.cid === LIVE.st.me?.cid ? 'you' : p.edit ? 'editing' : 'viewing')]);
  },
});
cmd('wrap', {
  desc: 'toggle line wrap for code', pal: true,
  run() {
    S.wrap = !S.wrap;
    LS.set('wrap', S.wrap ? '1' : '0');
    view.querySelector('.codeview')?.classList.toggle('wrap', S.wrap);
    ED?.setWrap?.(S.wrap);
  },
});
// one-time move of old pages from Workers KV into rooms (see src/migrate.js)
cmd('migrate', {
  desc: 'move all pages off the old KV storage (run once after upgrading)', auth: true, prints: true,
  async run(_, io) {
    let cursor = '';
    let total = 0;
    for (let i = 0; i < 500; i++) {
      const r = await api('migrate' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''), { method: 'POST' });
      if (r.note) return io.dim(r.note);
      total += r.moved;
      io.dim(`moved ${total} page(s)…`);
      if (r.done) break;
      cursor = r.cursor;
    }
    S.pages = null;
    io.ok(`done: ${total} page(s) now live in rooms. You can remove the KV binding from wrangler.toml and deploy.`);
  },
});
cmd('export backup', {
  usage: '[page] [-md|-txt|-html|-pdf|-json|-ext] | -a', desc: 'save this page as a file (its own extension; or -md, -pdf, -html, -txt, -json, any -ext); -a: every page in a .zip', pal: true, prints: true,
  async run(args, io) { await runExport(args, io); },
});
cmd('search here', { desc: 'find text in this page (ctrl+f)', pal: true, run: () => openFind() });
cmd('capture', { usage: '[page]', desc: 'add a line to your todo page (or another page) without leaving this one (ctrl+alt+n)', pal: true, auth: true,
  async run(args) {
    if (!args[0]) return openCapture();
    const { slug } = resolve(args[0]);
    if ((await getPages()).some((p) => p.slug === slug)) return openCapture(slug);
    const to = normSlug(newPath(args[0])); // not a page yet: it is made in your own folder
    if (!to || outside(to)) return toast(to ? stayMsg(to) : `invalid page name: ${args[0]}`, 'err');
    openCapture(to);
  } });
cmd('clear cls', { desc: 'clear the terminal', run: () => { const o = document.querySelector('.term-out'); if (o) o.replaceChildren(); } });
cmd('date', { desc: 'print the date', prints: true, run: (_, io) => io.out(new Date().toString()) });
cmd('echo', { usage: '<text>', desc: 'print text', prints: true, run: (a, io) => io.out(a.join(' ')) });
cmd('exit', { desc: 'close the terminal', run: () => TERM.close() });

// pin: a small sticky-note window for a page. A normal window, so other windows can cover it;
// with -t it is Chrome's always-on-top window (Document Picture-in-Picture) instead. Both show the page compact and live.
cmd('pin sticky', {
  usage: '[-t] [page]', desc: 'open a page as a small sticky-note window (-t: keep it on top of other windows)', pal: true,
  async run(args) {
    const onTop = args.includes('-t');
    const r = resolve(args.find((a) => a !== '-t'));
    const src = urlFor(r.slug, r.rev) + '?pin';
    const frame = h('iframe', { src, style: 'border:0;width:100%;height:100%;display:block;background:transparent' });
    if (onTop && window.documentPictureInPicture) {
      try {
        const win = await window.documentPictureInPicture.requestWindow({ width: 340, height: 460 });
        win.document.title = r.slug === 'index' ? S.site : r.slug;
        win.document.body.style.cssText = 'margin:0;height:100vh;overflow:hidden';
        win.document.body.append(frame);
        return;
      } catch (e) { /* fall through to a plain pop-up */ }
    }
    const w = window.open(src, 'eb-pin', 'popup,width=340,height=460');
    if (!w) TERM.print('pin: pop-ups are blocked, or this browser has no always-on-top window (use Chrome or Edge)', 'err');
    else w.name = 'eb-pin';
  },
});
