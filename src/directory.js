// The directory: one Durable Object that knows every page, for the page list (ls, ctrl+k), search
// (grep) and export. Page rooms tell it whenever a page is saved or removed.
//
//   i:<slug> -> page info (title, lang, vis, rev, size, author, times)   c:<slug> -> page text
//   settings -> site-wide settings (the default caret / font / theme, and the to-do day)
//   prefs:<user> -> one person's own caret / font / theme
//   bg:<user> -> the page backgrounds one person chose: { page: background id or 'none' }
//   u:<code> -> a one-time file link that is still open (src/files.js)
//   f:<path> -> a folder made with mkdir (folders that hold pages exist without one: a folder is just a name prefix)

import { canAccess, normVis } from './util.js';
import { imageFiles } from './images.js';

// An image that left a page is only deleted after this long, and only if no page uses it by then
// (so undo, a copy-paste into another page, or a move doesn't lose it).
const GRACE_MS = 5 * 60_000;

// apply changes to a settings object; a null value forgets that setting
const merge = (cur, changes) => {
  const out = { ...cur, ...(changes || {}) };
  for (const k of Object.keys(out)) if (out[k] === null) delete out[k];
  return out;
};

const MAX_LINKS = 20; // file links one person can have open at once

const alive = (i) => !(i && i.expires && i.expires <= Date.now());

export class Directory {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.index = null; // slug -> page info, read from storage once and kept in step (this object is the only writer)
  }

  async pages() {
    if (this.index) return this.index;
    const all = new Map();
    for (const [k, info] of await this.ctx.storage.list({ prefix: 'i:' })) all.set(k.slice(2), info);
    return (this.index ||= all); // another request may have filled it meanwhile, and changed it since
  }

  // Pages the caller may see: public ones for guests; for a user also common ones and their own
  // private pages (never anyone else's).
  async infos(as) {
    const out = [];
    for (const [slug, info] of await this.pages()) {
      if (!alive(info)) continue;
      if (as ? !canAccess(info, as, this.env) : info.vis !== 'public') continue;
      out.push({ ...info, vis: normVis(info.vis), slug });
    }
    out.sort((a, b) => (a.slug === 'index' ? -1 : b.slug === 'index' ? 1 : b.updated - a.updated));
    return out;
  }

  // Which of these image files does some page's text still use? (every page, whoever may see it)
  async referencedImages(files) {
    const want = new Set(files);
    const used = new Set();
    if (!want.size) return used;
    const slugs = [];
    for (const [slug, info] of await this.pages()) if (alive(info)) slugs.push(slug);
    for (let i = 0; i < slugs.length && used.size < want.size; i += 100) {
      for (const text of (await this.texts(slugs.slice(i, i + 100))).values()) {
        for (const f of imageFiles(text)) if (want.has(f)) used.add(f);
      }
    }
    return used;
  }

  async alarm() {
    const now = Date.now();
    const pending = await this.ctx.storage.list({ prefix: 'g:' });
    const due = [...pending].filter(([, at]) => at <= now).map(([k]) => k.slice(2));
    if (due.length) {
      const used = await this.referencedImages(due);
      for (const f of due) {
        if (!used.has(f)) await this.env.BUCKET.delete('img/' + f).catch((e) => console.error('image delete', e));
        await this.ctx.storage.delete('g:' + f);
      }
    }
    const next = [...(await this.ctx.storage.list({ prefix: 'g:' })).values()].sort((a, b) => a - b)[0];
    if (next) await this.ctx.storage.setAlarm(Math.max(next, now + 1000));
  }

  async texts(slugs) {
    const out = new Map();
    for (let i = 0; i < slugs.length; i += 100) {
      const got = await this.ctx.storage.get(slugs.slice(i, i + 100).map((s) => 'c:' + s));
      for (const [k, v] of got) out.set(k.slice(2), v);
    }
    return out;
  }

  async fetch(request) {
    const action = new URL(request.url).pathname.slice(1);
    const body = await request.json().catch(() => ({}));
    const st = this.ctx.storage;
    switch (action) {
      case 'img-drop': {
        // images that just left a page: delete them in a few minutes unless something uses them again
        const grace = Number(this.env.IMAGE_GRACE_MS ?? GRACE_MS);
        const due = Date.now() + grace;
        const puts = {};
        for (const f of body.files || []) if (typeof f === 'string' && /^[A-Za-z0-9]{6,32}\.[a-z]{3,4}$/.test(f)) puts['g:' + f] = due;
        if (Object.keys(puts).length) {
          await st.put(puts);
          const cur = await st.getAlarm();
          if (cur == null || cur > due) await st.setAlarm(due);
        }
        return Response.json({ queued: Object.keys(puts).length });
      }
      case 'img-unused': {
        const files = (body.files || []).filter((f) => typeof f === 'string');
        const used = await this.referencedImages(files);
        return Response.json({ unused: files.filter((f) => !used.has(f)) });
      }
      case 'upsert': {
        const { slug, info, content } = body;
        if (!slug || !info) return Response.json({ error: 'need slug and info' }, { status: 400 });
        const puts = { ['i:' + slug]: info };
        if (typeof content === 'string') puts['c:' + slug] = content;
        await this.pages();
        this.index.set(slug, info);
        await st.put(puts);
        return Response.json({ ok: true });
      }
      case 'remove':
        await this.pages();
        this.index.delete(body.slug);
        await st.delete(['i:' + body.slug, 'c:' + body.slug]);
        // the backgrounds people chose for it follow a renamed page, and go with a deleted one
        for (const [k, map] of await st.list({ prefix: 'bg:' })) {
          if (!Object.hasOwn(map, body.slug)) continue;
          const { [body.slug]: bg, ...rest } = map;
          await st.put(k, body.to ? { ...rest, [body.to]: bg } : rest);
        }
        return Response.json({ ok: true });
      case 'has': {
        const info = (await this.pages()).get(body.slug);
        return Response.json({ exists: !!info && alive(info) });
      }
      case 'list':
        return Response.json({ pages: await this.infos(body.as) });
      case 'count':
        return Response.json({ count: Math.min(1, (await this.pages()).size) });
      case 'refs': {
        // pages whose text mentions a name (to fix their links after a rename)
        const q = String(body.q || '').toLowerCase();
        const pages = (await this.infos(body.as)).slice(0, 5000);
        const texts = await this.texts(pages.map((p) => p.slug));
        return Response.json({ slugs: pages.filter((p) => (texts.get(p.slug) || '').toLowerCase().includes(q)).map((p) => p.slug) });
      }
      case 'grep': {
        const q = String(body.q || '').toLowerCase();
        const limit = 200;
        const pages = (await this.infos(body.as)).slice(0, 2000);
        const texts = await this.texts(pages.map((p) => p.slug));
        const hits = [];
        for (const p of pages) {
          if (hits.length >= limit) break;
          if (p.slug.includes(q) || (p.title || '').toLowerCase().includes(q)) hits.push({ slug: p.slug, line: 0, text: p.title || p.slug });
          const lines = (texts.get(p.slug) || '').split('\n');
          let n = 0;
          for (let k = 0; k < lines.length && n < 5 && hits.length < limit; k++) {
            if (lines[k].toLowerCase().includes(q)) {
              hits.push({ slug: p.slug, line: k + 1, text: lines[k].slice(0, 200) });
              n++;
            }
          }
        }
        return Response.json({ hits });
      }
      // site-wide display settings (src/settings.js)
      case 'settings-get':
        return Response.json({ settings: (await st.get('settings')) || {} });
      case 'settings-set': {
        const next = merge((await st.get('settings')) || {}, body.settings);
        await st.put('settings', next);
        return Response.json({ settings: next });
      }
      // folders: a page "notes/linux" lives in the folder "notes" with no record at all; `f:` records are only for
      // folders made with mkdir (so an empty one can exist)
      case 'folder-list': {
        const folders = [];
        for (const [k] of await st.list({ prefix: 'f:' })) folders.push(k.slice(2));
        return Response.json({ folders });
      }
      case 'folder-add': {
        const path = String(body.path || '');
        if (!path) return Response.json({ error: 'need a folder name' }, { status: 400 });
        if (await st.get('f:' + path)) return Response.json({ created: false, path });
        await st.put('f:' + path, { created: Date.now(), by: body.by || '' });
        return Response.json({ created: true, path });
      }
      case 'folder-del': {
        // only an empty folder goes: no page under it (whoever may see it) and no folder inside it
        const path = String(body.path || '');
        const under = path + '/';
        for (const [slug, info] of await this.pages()) if (slug.startsWith(under) && alive(info)) return Response.json({ error: 'not empty' }, { status: 409 });
        if ((await st.list({ prefix: 'f:' + under, limit: 1 })).size) return Response.json({ error: 'not empty' }, { status: 409 });
        const had = !!(await st.get('f:' + path));
        await st.delete('f:' + path);
        return Response.json({ removed: had });
      }
      case 'folder-move': {
        // the made-with-mkdir records of a folder and everything inside it follow a rename
        const { from, to } = body;
        const moved = [];
        for (const [k, v] of await st.list({ prefix: 'f:' + from })) {
          const p = k.slice(2);
          if (p !== from && !p.startsWith(from + '/')) continue;
          moved.push([p, to + p.slice(from.length), v]);
        }
        for (const [p, np, v] of moved) { await st.delete('f:' + p); await st.put('f:' + np, v); }
        return Response.json({ moved: moved.length });
      }
      // one-time file links (src/files.js): get looks, take uses the link up
      case 'ticket-add': {
        const now = Date.now();
        let open = 0;
        for (const [k, t] of await st.list({ prefix: 'u:' })) {
          if (t.until <= now) await st.delete(k);
          else if (t.user === body.ticket.user) open++;
        }
        if (open >= MAX_LINKS) return Response.json({ error: 'too many unused file links: use one of them, or wait a few minutes' }, { status: 429 });
        await st.put('u:' + body.code, { ...body.ticket, until: now + body.ms });
        return Response.json({ ok: true });
      }
      case 'ticket-get':
      case 'ticket-take': {
        const t = await st.get('u:' + body.code);
        if (!t || t.kind !== body.kind || t.until <= Date.now()) return Response.json({ ticket: null });
        if (action === 'ticket-take' && !(await st.delete('u:' + body.code))) return Response.json({ ticket: null }); // somebody was first
        return Response.json({ ticket: t });
      }
      // one person's own display settings
      case 'prefs-get':
        return Response.json({ prefs: (await st.get('prefs:' + body.user)) || {}, backgrounds: (await st.get('bg:' + body.user)) || {} });
      case 'background-set': {
        const next = merge((await st.get('bg:' + body.user)) || {}, { [body.slug]: body.background });
        await st.put('bg:' + body.user, next);
        return Response.json({ backgrounds: next });
      }
      case 'prefs-set': {
        const next = merge((await st.get('prefs:' + body.user)) || {}, body.prefs);
        await st.put('prefs:' + body.user, next);
        return Response.json({ prefs: next });
      }
      case 'export': {
        const pages = await this.infos(body.as);
        const texts = await this.texts(pages.map((p) => p.slug));
        return Response.json({ pages: pages.map((p) => ({ ...p, content: texts.get(p.slug) ?? '' })) });
      }
    }
    return Response.json({ error: 'no such action' }, { status: 404 });
  }
}
