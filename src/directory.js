// The directory: one Durable Object that knows every page, for the page list (ls, ctrl+k), search
// (grep) and export. Page rooms tell it whenever a page is saved or removed.
//
//   i:<slug> -> page info (title, lang, vis, rev, size, author, times)   c:<slug> -> page text
//   settings -> site-wide display settings (caret, font)

import { canAccess, normVis } from './util.js';

const alive = (i) => !(i && i.expires && i.expires <= Date.now());

export class Directory {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }

  // Pages the caller may see: public ones for guests; for a user also common ones and their own
  // private pages (never anyone else's).
  async infos(as) {
    const out = [];
    for (const [k, info] of await this.ctx.storage.list({ prefix: 'i:' })) {
      if (!alive(info)) continue;
      if (as ? !canAccess(info, as, this.env) : info.vis !== 'public') continue;
      out.push({ ...info, vis: normVis(info.vis), slug: k.slice(2) });
    }
    out.sort((a, b) => (a.slug === 'index' ? -1 : b.slug === 'index' ? 1 : b.updated - a.updated));
    return out;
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
      case 'upsert': {
        const { slug, info, content } = body;
        if (!slug || !info) return Response.json({ error: 'need slug and info' }, { status: 400 });
        const puts = { ['i:' + slug]: info };
        if (typeof content === 'string') puts['c:' + slug] = content;
        await st.put(puts);
        return Response.json({ ok: true });
      }
      case 'remove':
        await st.delete(['i:' + body.slug, 'c:' + body.slug]);
        return Response.json({ ok: true });
      case 'has': {
        const info = await st.get('i:' + body.slug);
        return Response.json({ exists: !!info && alive(info) });
      }
      case 'list':
        return Response.json({ pages: await this.infos(body.as) });
      case 'count':
        return Response.json({ count: (await st.list({ prefix: 'i:', limit: 1 })).size });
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
        const next = { ...((await st.get('settings')) || {}), ...(body.settings || {}) };
        await st.put('settings', next);
        return Response.json({ settings: next });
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
