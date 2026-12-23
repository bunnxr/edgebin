// The JSON API (/api/*) used by the browser app, curl and bin/ebin. Pages live in their rooms; the
// list, search and export come from the directory.

import { cfg, json, err, userOf, userNames, weakToken, requireAuth, normSlug, parseRef, isAdmin } from './util.js';
import { roomCall, roomStub, dirCall } from './rooms.js';
import { readInput, newRandomSlug, writePage, pathOf } from './cli.js';
import { migrateBatch } from './migrate.js';
import * as images from './images.js';
import { cleanSettings, DISPLAY_KEYS } from './settings.js';
import { validBackground } from '../public/assets/backgrounds/list.js';
import { relink } from './rename.js';
import { applyLink, dropLink, listProviders, parseKey, retarget } from './links.js';

export async function api(request, env, ctx, url, route) {
  const c = cfg(env);
  const m = request.method;
  const user = await userOf(request, env);
  const authed = !!user;

  if (route === 'whoami') {
    // Strangers are not told who has a login, or that a token is too short (that goes to the Worker's log).
    const names = userNames(env);
    if (!authed && names.tooShort.length) console.warn(`ignored because shorter than 8 characters: ${names.tooShort.join(', ')}`);
    return json({ authed, user, site: c.siteName, maxUploadMB: c.maxUploadMB, guestUploadMB: c.guestUploadMB, configured: names.users.length > 0, ...(authed && weakToken(request) ? { weak: true } : {}) });
  }

  // live editing socket (the room checks the token itself, sent as the first message)
  if (route.startsWith('live/')) {
    if ((request.headers.get('upgrade') || '').toLowerCase() !== 'websocket') return err(426, 'expected a websocket upgrade');
    const slug = normSlug(route.slice(5));
    if (!slug) return err(400, 'invalid page name');
    const headers = new Headers(request.headers);
    headers.set('x-slug', slug);
    headers.set('x-ip', request.headers.get('cf-connecting-ip') || '');
    return roomStub(env, slug).fetch('https://do/ws', { headers });
  }

  if (route === 'pages') {
    if (m === 'GET') return json(await dirCall(env, 'list', { as: user }));
    if (m === 'POST') {
      requireAuth(authed);
      const input = await readInput(request, url);
      const slug = await newRandomSlug(env, user);
      const r = await writePage(env, slug, input, { createOnly: true, author: user });
      return json({ slug, url: url.origin + pathOf(slug), meta: r.meta }, { status: 201 });
    }
    return err(405, 'method not allowed');
  }

  if (route.startsWith('pages/')) {
    const { slug, rev } = parseRef(route.slice(6));
    if (!slug) return err(400, 'invalid page name');
    if (m === 'GET') {
      if (rev != null && !authed) return err(401, 'older versions need a login'); // the same answer whether the page exists or not
      // guests reading a burn-after-read page destroy it (owners never do)
      const { page: p } = await roomCall(env, slug, 'read', { rev, guest: !authed, as: user });
      if (!p || (p.meta.v !== 'public' && !authed)) return err(404, `no such page: ${slug}`); // outside the login only public pages exist
      return json({ slug, content: p.content, meta: p.meta, current: p.current });
    }
    if (m === 'PUT') {
      requireAuth(authed);
      if (rev != null) return err(400, 'cannot write to an old revision');
      const input = await readInput(request, url);
      const opts = { createOnly: !!input.createOnly, author: user };
      // a custom link (bunnxr.com/xyz): { link: "xyz", linker: "shortener" }, or link: "" to remove it. Made first, so a
      // taken name stops the whole save; the page keeps the result in its metadata (never taken from the request).
      if (input.link !== undefined) {
        const { page: cur } = await roomCall(env, slug, 'read', { guest: false, as: user });
        if (!cur) return err(400, 'save the page first, then give it a custom link');
        const name = String(input.link || '').trim().toLowerCase().replace(/^\/+/, '');
        opts.linkRaw = !!name && (input.linkRaw === true || input.linkRaw === 'true');
        opts.link = await applyLink(env, { cur: cur.meta.k, want: name ? { provider: String(input.linker || 'shortener'), name, raw: input.linkRaw === true || input.linkRaw === 'true' } : null, target: url.origin + (input.linkRaw === true || input.linkRaw === 'true' ? '/raw/' + slug : pathOf(slug)), title: cur.meta.t, slug });
      }
      delete input.link;
      delete input.linker;
      delete input.linkRaw;
      const r = await writePage(env, slug, input, opts);
      return json({ slug, url: url.origin + pathOf(slug), meta: r.meta, unchanged: !!r.unchanged, created: !!r.created });
    }
    if (m === 'DELETE') {
      requireAuth(authed);
      const { page: cur } = await roomCall(env, slug, 'read', { guest: false, as: user });
      const { existed } = await roomCall(env, slug, 'delete', { reason: 'deleted', as: user });
      if (existed && cur?.meta?.k) await dropLink(env, cur.meta.k); // its custom link goes with it
      return existed ? json({ deleted: slug }) : err(404, `no such page: ${slug}`);
    }
    return err(405, 'method not allowed');
  }

  // which services can give a page a custom link (shown in a page's settings)
  if (route === 'links' && m === 'GET') {
    requireAuth(authed);
    return json({ providers: listProviders(env) });
  }

  if (route.startsWith('history/') && m === 'GET') {
    const slug = normSlug(route.slice(8));
    if (!slug) return err(400, 'invalid page name');
    if (!authed) return err(401, 'older versions need a login');
    const { history: h } = await roomCall(env, slug, 'history', { as: user });
    if (!h) return err(404, `no such page: ${slug}`);
    return json(h);
  }

  // a to-do page's list of finished tasks (kept when ticked items leave the page at 3 AM IST)
  if (route.startsWith('tasks/') && !route.endsWith('/restore') && m === 'GET') {
    const slug = normSlug(route.slice(6));
    if (!slug) return err(400, 'invalid page name');
    const r = await roomCall(env, slug, 'tasks', { as: user });
    return json({ slug, tasks: r.tasks || [], tz: r.tz, hour: r.hour });
  }
  if (route.startsWith('tasks/') && route.endsWith('/restore') && m === 'POST') {
    requireAuth(authed);
    const slug = normSlug(route.slice(6, -8));
    if (!slug) return err(400, 'invalid page name');
    const body = await request.json().catch(() => ({}));
    return json(await roomCall(env, slug, 'untask', { k: String(body.k || ''), as: user }));
  }

  // add a line to the end of a note (quick capture): { markdown }
  if (route.startsWith('append/') && m === 'POST') {
    requireAuth(authed);
    const slug = normSlug(route.slice(7));
    if (!slug) return err(400, 'invalid page name');
    const body = await request.json().catch(() => ({}));
    const r = await roomCall(env, slug, 'edit', { edit: { op: body.top ? 'prepend' : 'append', markdown: String(body.markdown || '').slice(0, 20000) }, author: user, as: user });
    return json(r);
  }

  if ((route === 'move' || route === 'copy') && m === 'POST') {
    requireAuth(authed);
    const body = await request.json().catch(() => ({}));
    const from = normSlug(body.from || '');
    const to = normSlug(body.to || '');
    if (!from || !to) return err(400, 'need valid "from" and "to" page names');
    if (from === to) return err(400, 'source and destination are the same');
    const move = route === 'move';
    const { data, tasks } = await roomCall(env, from, 'dump', { as: user });
    if (!data) return err(404, `no such page: ${from}`);
    const r = await roomCall(env, to, 'load', { data, keepHistory: move, createOnly: true, tasks: move ? tasks : null, as: user });
    let relinked = 0;
    if (move) {
      await roomCall(env, from, 'delete', { reason: 'moved', to, as: user });
      relinked = await relink(env, from, to, user).catch(() => 0);
      if (data.meta?.k) await retarget(env, data.meta.k, url.origin + (data.meta.km === 'raw' ? '/raw/' + to : pathOf(to)), data.meta.t, to, data.meta.km === 'raw'); // its custom link follows it
    }
    return json({ slug: to, meta: r.meta, url: url.origin + pathOf(to), relinked });
  }

  if (route === 'grep' && m === 'GET') {
    const q = (url.searchParams.get('q') || '').trim();
    if (q.length < 2) return err(400, 'query too short');
    return json({ q, ...(await dirCall(env, 'grep', { q, as: user })) });
  }

  if (route === 'upload' && m === 'POST') {
    // guests may paste images into the open main page, with a smaller cap (GUEST_UPLOAD_MB)
    if (!authed && !(c.guestUploadMB > 0)) requireAuth(false);
    return images.upload(request, env, url, authed ? c.maxUploadMB : c.guestUploadMB, user || 'guest');
  }
  if (route === 'images' && m === 'GET') {
    requireAuth(authed);
    return json({ images: await images.list(env) });
  }
  // delete images no page uses (?dry=1 only lists them)
  if (route === 'images/prune' && m === 'POST') {
    requireAuth(authed);
    return images.prune(env, request, url.searchParams.has('dry'));
  }
  if (route.startsWith('images/') && m === 'DELETE') {
    requireAuth(authed);
    return images.remove(env, request, route.slice(7));
  }

  if (route === 'export' && m === 'GET') {
    requireAuth(authed);
    const { pages } = await dirCall(env, 'export', { as: user });
    return json({ site: c.siteName, exported: new Date().toISOString(), pages }, { headers: { 'content-disposition': `attachment; filename="${c.siteName}-export.json"` } });
  }

  // folders (made with mkdir; a folder that holds pages needs no record). Pages keep their own visibility;
  // a folder is only a name, so only logged-in people see the empty ones.
  if (route === 'folders') {
    if (m === 'GET') return json(authed ? await dirCall(env, 'folder-list') : { folders: [] });
    requireAuth(authed);
    if (m === 'POST') {
      const body = await request.json().catch(() => ({}));
      const path = normSlug(String(body.path || ''));
      if (!path) return err(400, 'invalid folder name: use a-z 0-9 . _ - and / for folders inside folders');
      // every folder on the way is made too (mkdir -p), unless a page already has that exact name
      const made = [];
      const segs = path.split('/');
      for (let i = 1; i <= segs.length; i++) {
        const p = segs.slice(0, i).join('/');
        if ((await dirCall(env, 'has', { slug: p })).exists) return err(409, `${p} is a page, not a folder`);
        if ((await dirCall(env, 'folder-add', { path: p, by: user })).created) made.push(p);
      }
      return json({ path, made }, { status: made.length ? 201 : 200 });
    }
    if (m === 'DELETE') {
      const path = normSlug(url.searchParams.get('path') || '');
      if (!path) return err(400, 'invalid folder name');
      const r = await dirCall(env, 'folder-del', { path });
      if (r.error) return err(409, `${path} is not empty (move or delete what is inside first)`);
      return json({ removed: path });
    }
    return err(405, 'method not allowed');
  }
  if (route === 'folders/move' && m === 'POST') {
    requireAuth(authed);
    const body = await request.json().catch(() => ({}));
    const from = normSlug(String(body.from || '')), to = normSlug(String(body.to || ''));
    if (!from || !to) return err(400, 'invalid folder name');
    if (to === from || to.startsWith(from + '/')) return err(400, 'a folder cannot move into itself');
    return json(await dirCall(env, 'folder-move', { from, to }));
  }

  // display settings (src/settings.js). Everyone reads the site-wide ones; a logged-in person also gets their own
  // ("mine") and can change them. Only the admin can change the site-wide default (scope: "everyone").
  if (route === 'settings') {
    const admin = isAdmin(env, user);
    if (m === 'GET') {
      const out = await dirCall(env, 'settings-get');
      if (authed) {
        const own = await dirCall(env, 'prefs-get', { user });
        out.mine = own.prefs;
        out.backgrounds = own.backgrounds;
      }
      out.admin = admin;
      return json(out);
    }
    if (m === 'PUT') {
      requireAuth(authed);
      const body = await request.json().catch(() => ({}));
      const settings = cleanSettings(body);
      if (!Object.keys(settings).length) return err(400, 'nothing to change (caret, font, theme, todoTz or todoHour)');
      const own = {}, site = {};
      for (const [k, v] of Object.entries(settings)) (DISPLAY_KEYS.includes(k) && body.scope !== 'everyone' ? own : site)[k] = v;
      if (body.scope === 'everyone' && !admin) return err(403, 'only the admin can change these for everyone');
      const out = Object.keys(site).length ? await dirCall(env, 'settings-set', { settings: site }) : await dirCall(env, 'settings-get');
      if (Object.keys(own).length) out.mine = (await dirCall(env, 'prefs-set', { user, prefs: own })).prefs;
      else out.mine = (await dirCall(env, 'prefs-get', { user })).prefs;
      out.admin = admin;
      return json(out);
    }
    return err(405, 'method not allowed');
  }

  // the background one person sees behind one page (null = back to the default); nobody else's view changes
  if (route === 'background' && m === 'PUT') {
    requireAuth(authed);
    const body = await request.json().catch(() => ({}));
    const slug = normSlug(String(body.page || ''));
    if (!slug) return err(400, 'invalid page name');
    if (body.background !== null && !validBackground(body.background)) return err(400, 'no such background');
    return json(await dirCall(env, 'background-set', { user, slug, background: body.background }));
  }

  // one-time move off Workers KV (see src/migrate.js)
  if (route === 'migrate' && m === 'POST') {
    requireAuth(authed);
    return json(await migrateBatch(env, url.searchParams.get('cursor')));
  }

  return err(404, 'no such endpoint');
}
