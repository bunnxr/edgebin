// Live rooms: one Durable Object per page, so several people can edit the same page at once and
// see each other.
//
//   * Browsers connect a WebSocket to /api/live/<page>. The room holds the page in memory, applies
//     edits in order, broadcasts them, and tracks who is here (presence + where their cursor is).
//   * Notes sync per block (last writer wins on a block); code syncs character ranges with OT.
//   * KV stays the source of truth for reads. The room writes there at most every 30 s while people
//     type, when the last person leaves, and on ctrl+s. Autosaves within 10 minutes of a revision's
//     start update it in place, so history keeps useful checkpoints without burning KV writes.
//   * Uses the WebSocket Hibernation API: an idle room is evicted from memory (no duration
//     billing) while sockets stay open, and wakes from its own storage on the next message.

import * as store from './store.js';
import { cfg, userForToken } from './util.js';
import { parseNote, serializeNote, cleanBlock, cleanOp, isNoteLang, xform, applyOp, noteToText, textToNote, newId } from '../public/assets/doc.js';

const FLUSH_MS = 30_000; // max delay before live edits reach KV
const IDLE_MS = 10 * 60_000; // keep room state this long after the last person leaves
const REV_WINDOW = 10 * 60_000; // autosaves within this window update the same revision
const HIST = 500; // ops kept to transform late code edits against
const MAX_BLOCKS = 20000;

const FIXED_COLORS = { bunnxr: '#7aa2f7', sanji: '#ff9e64', root: '#9ece6a' };
const COLORS = ['#bb9af7', '#7dcfff', '#e0af68', '#73daca', '#f7768e', '#9ece6a', '#ff9e64', '#7aa2f7'];
function colorFor(name) {
  if (FIXED_COLORS[name]) return FIXED_COLORS[name];
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return COLORS[h % COLORS.length];
}

const normLang = (l) => (/^[a-z0-9+#._-]{1,24}$/i.test(String(l || '')) ? String(l).toLowerCase() : 'md');

function fromPage(slug, p) {
  const lang = p ? p.meta.l || 'md' : 'md';
  const content = p ? p.content : '';
  const d = { slug, epoch: newId(), exists: !!p, meta: p ? p.meta : null, lang, kind: isNoteLang(lang) ? 'note' : 'code', v: 0, hist: [], dirty: false, gen: 0, author: '', active: Date.now() };
  if (d.kind === 'note') d.blocks = parseNote(content);
  else d.text = content;
  return d;
}

const docMsg = (d) => ({ kind: d.kind, lang: d.lang, v: d.v, epoch: d.epoch, ...(d.kind === 'note' ? { blocks: d.blocks } : { text: d.text }) });

function cleanCur(c) {
  if (!c || typeof c !== 'object') return null;
  if (typeof c.b === 'string' && /^[\w-]{1,24}$/.test(c.b)) return { b: c.b };
  if (Number.isInteger(c.p) && c.p >= 0) return { p: c.p, e: Number.isInteger(c.e) && c.e >= c.p ? c.e : c.p };
  return null;
}

export class Room {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.doc = null;
    this.loading = null;
    this.saveT = null;
    this.alarmOn = false;
    this.flushing = null;
    try {
      // answered by the runtime without waking the room
      ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    } catch {}
  }

  // ---------------------------------------------------------------- state
  load(slug) {
    if (this.doc) return Promise.resolve(this.doc);
    return (this.loading ||= (async () => {
      try {
        let d = await this.ctx.storage.get('doc');
        if (d && d.meta?.x && d.meta.x <= Date.now()) d = null; // the page expired
        if (!d) {
          d = fromPage(slug, await store.readLatest(this.env, slug));
          await this.ctx.storage.put('doc', d); // block ids must survive hibernation
        }
        this.doc = d;
        return d;
      } finally {
        this.loading = null;
      }
    })());
  }

  async current() {
    return this.doc || (await this.ctx.storage.get('doc')) || null;
  }

  touch(name) {
    const d = this.doc;
    d.dirty = true;
    d.gen++;
    d.author = name;
    d.active = Date.now();
    this.persistSoon();
    this.armFlush().catch(() => {});
  }

  persistSoon() {
    if (this.saveT) return;
    this.saveT = setTimeout(() => {
      this.saveT = null;
      if (this.doc) this.ctx.storage.put('doc', this.doc).catch(() => {});
    }, 1000);
  }

  async persistNow() {
    clearTimeout(this.saveT);
    this.saveT = null;
    if (this.doc) await this.ctx.storage.put('doc', this.doc);
  }

  async armFlush() {
    if (this.alarmOn) return;
    this.alarmOn = true;
    const at = await this.ctx.storage.getAlarm();
    if (at == null || at > Date.now() + FLUSH_MS) await this.ctx.storage.setAlarm(Date.now() + FLUSH_MS);
  }

  async cleanup() {
    clearTimeout(this.saveT);
    this.saveT = null;
    this.doc = null;
    this.alarmOn = false;
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  // Write the live state to KV. Serialised so an alarm and a ctrl+s never race.
  async flush({ checkpoint = false, author = '' } = {}) {
    while (this.flushing) await this.flushing.catch(() => {});
    const d = this.doc;
    if (!d || (!d.dirty && !checkpoint)) return null;
    const run = (async () => {
      const gen = d.gen;
      const content = d.kind === 'note' ? serializeNote(d.blocks) : d.text;
      if (!d.exists && !content.trim()) {
        if (d.gen === gen) d.dirty = false;
        return null;
      }
      const r = await store.write(this.env, d.slug, { content, lang: d.lang }, cfg(this.env), {
        author: author || d.author,
        coalesce: checkpoint ? 0 : REV_WINDOW,
      });
      d.meta = r.meta;
      d.exists = true;
      if (d.gen === gen) d.dirty = false;
      this.broadcast({ t: 'saved', meta: r.meta, checkpoint, unchanged: !!r.unchanged });
      return r;
    })();
    this.flushing = run;
    try {
      return await run;
    } finally {
      this.flushing = null;
      await this.persistNow().catch(() => {});
    }
  }

  // ---------------------------------------------------------------- sockets
  sockets() {
    return this.ctx.getWebSockets().filter((ws) => {
      try {
        return ws.readyState === 1 && ws.deserializeAttachment()?.hello;
      } catch {
        return false;
      }
    });
  }

  peers() {
    return this.sockets().map((ws) => {
      const a = ws.deserializeAttachment();
      return { cid: a.cid, name: a.name, color: a.color, cur: a.cur || null, edit: a.edit, user: a.user };
    });
  }

  send(ws, m) {
    try {
      ws.send(JSON.stringify(m));
    } catch {}
  }

  broadcast(m, exceptCid = null) {
    const s = JSON.stringify(m);
    for (const ws of this.sockets()) {
      if (exceptCid && ws.deserializeAttachment().cid === exceptCid) continue;
      try {
        ws.send(s);
      } catch {}
    }
  }

  snap(d) {
    return { t: 'snap', doc: docMsg(d), meta: d.meta, exists: d.exists };
  }

  // ---------------------------------------------------------------- HTTP (from the Worker)
  async fetch(request) {
    const url = new URL(request.url);
    const slug = request.headers.get('x-slug');
    if (!slug) return new Response('missing page', { status: 400 });

    if (url.pathname === '/ws') {
      if ((request.headers.get('upgrade') || '').toLowerCase() !== 'websocket') return new Response('expected a websocket', { status: 426 });
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ cid: newId(6), slug, hello: false });
      return new Response(null, { status: 101, webSocket: client });
    }

    try {
      if (url.pathname === '/write') return Response.json(await this.write(slug, await request.json()));
      if (url.pathname === '/flush') {
        if (await this.current()) {
          await this.load(slug);
          await this.flush();
        }
        return Response.json({ ok: true });
      }
      if (url.pathname === '/reset') {
        const body = await request.json().catch(() => ({}));
        this.broadcast({ t: 'gone', reason: String(body.reason || 'reset'), to: body.to || null });
        for (const ws of this.ctx.getWebSockets()) {
          try {
            ws.close(4000, 'page changed');
          } catch {}
        }
        await this.cleanup();
        return Response.json({ ok: true });
      }
    } catch (e) {
      return Response.json({ error: e.message || 'room error' }, { status: e.status || 500 });
    }
    return new Response('not found', { status: 404 });
  }

  // A write through the HTTP API (curl, restore, settings). Live edits are saved first so nothing
  // typed in the browser is lost, then everyone connected gets the new state.
  async write(slug, { input = {}, author = '', createOnly = false }) {
    const d = await this.load(slug);
    await this.flush();
    const before = d.kind === 'note' ? serializeNote(d.blocks) : d.text;
    const r = await store.write(this.env, slug, input, cfg(this.env), { createOnly, author });
    if (!r.unchanged) {
      const sameText = r.content === before && r.meta.l === d.lang && d.exists;
      if (sameText) {
        d.meta = r.meta;
      } else {
        const fresh = fromPage(slug, { content: r.content, meta: r.meta });
        fresh.epoch = d.epoch;
        fresh.v = d.v + 1;
        this.doc = fresh;
        this.broadcast(this.snap(fresh));
      }
      this.broadcast({ t: 'saved', meta: r.meta });
    }
    if (this.sockets().length) await this.persistNow();
    else await this.cleanup();
    return { slug, meta: r.meta, unchanged: !!r.unchanged, created: !!r.created };
  }

  // ---------------------------------------------------------------- live messages
  async webSocketMessage(ws, raw) {
    if (typeof raw !== 'string' || raw.length > 4_500_000) return;
    let m;
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    if (!m || typeof m !== 'object') return;
    const at = ws.deserializeAttachment() || {};
    if (!at.hello) {
      if (m.t === 'hello') await this.hello(ws, at, m);
      return;
    }
    const d = await this.load(at.slug);

    if (m.t === 'cur') {
      at.cur = cleanCur(m.cur);
      ws.serializeAttachment(at);
      this.broadcast({ t: 'cur', cid: at.cid, cur: at.cur }, at.cid);
      return;
    }
    if (!at.edit) return this.send(ws, { t: 'err', msg: 'this page is read-only for you' });

    switch (m.t) {
      case 'save':
        try {
          const r = await this.flush({ checkpoint: true, author: at.name });
          if (!r) this.send(ws, { t: 'saved', meta: d.meta, checkpoint: true, unchanged: true });
        } catch (e) {
          this.send(ws, { t: 'err', msg: 'save failed: ' + e.message });
        }
        return;
      case 'op':
        return this.onOp(ws, at, d, m);
      case 'bset':
        return this.onBlock(ws, at, d, m);
      case 'bdel': {
        if (d.kind !== 'note') return this.send(ws, this.snap(d));
        const i = d.blocks.findIndex((b) => b.id === m.id);
        if (i < 0) return;
        d.blocks.splice(i, 1);
        this.touch(at.name);
        this.broadcast({ t: 'bdel', id: m.id, cid: at.cid }, at.cid);
        return;
      }
      case 'replace': {
        if (d.kind !== 'note' || !Array.isArray(m.blocks)) return;
        d.blocks = m.blocks.slice(0, MAX_BLOCKS).map(cleanBlock).filter(Boolean);
        d.v++;
        this.touch(at.name);
        this.broadcast(this.snap(d));
        return;
      }
      case 'lang': {
        const lang = normLang(m.lang);
        if (lang === d.lang) return;
        if (isNoteLang(lang) && d.kind === 'code') {
          d.blocks = textToNote(d.text, d.lang);
          delete d.text;
          d.kind = 'note';
        } else if (!isNoteLang(lang) && d.kind === 'note') {
          d.text = noteToText(d.blocks, lang);
          delete d.blocks;
          d.kind = 'code';
        }
        d.lang = lang;
        d.v++;
        d.hist = [];
        this.touch(at.name);
        this.broadcast(this.snap(d));
        return;
      }
    }
  }

  onOp(ws, at, d, m) {
    if (d.kind !== 'code') return this.send(ws, this.snap(d));
    const base = Number(m.v);
    const behind = d.v - base;
    if (!Number.isInteger(base) || behind < 0 || behind > d.hist.length) return this.send(ws, { ...this.snap(d), t: 'resync' });
    let o = cleanOp(m.o);
    if (!o) return;
    for (let k = d.hist.length - behind; k < d.hist.length; k++) o = xform(o, d.hist[k], false);
    o.p = Math.min(o.p, d.text.length);
    if (o.d !== undefined) o.d = Math.min(o.d, d.text.length - o.p);
    const next = applyOp(d.text, o);
    if (next.length > cfg(this.env).maxPageKB * 1024) {
      this.send(ws, { t: 'err', msg: 'page too large' });
      return this.send(ws, { ...this.snap(d), t: 'resync' });
    }
    d.text = next;
    d.v++;
    d.hist.push(o);
    if (d.hist.length > HIST) d.hist.splice(0, d.hist.length - HIST);
    this.touch(at.name);
    this.send(ws, { t: 'ack', v: d.v });
    this.broadcast({ t: 'op', v: d.v, o, cid: at.cid }, at.cid);
  }

  onBlock(ws, at, d, m) {
    if (d.kind !== 'note') return this.send(ws, this.snap(d));
    const b = cleanBlock(m.b);
    if (!b) return;
    const i = d.blocks.findIndex((x) => x.id === b.id);
    if (i >= 0) d.blocks[i] = b;
    else {
      if (d.blocks.length >= MAX_BLOCKS) return this.send(ws, { t: 'err', msg: 'too many blocks' });
      const after = m.after ? d.blocks.findIndex((x) => x.id === m.after) : -1;
      if (m.after && after < 0) d.blocks.push(b);
      else d.blocks.splice(after + 1, 0, b);
    }
    this.touch(at.name);
    this.broadcast({ t: 'bset', b, after: m.after || null, cid: at.cid }, at.cid);
  }

  async hello(ws, at, m) {
    const user = await userForToken(this.env, m.token);
    const d = await this.load(at.slug);
    if (d.meta?.b) {
      ws.close(4004, 'burn-after-read');
      return;
    }
    if (d.meta?.v === 'private' && !user) {
      ws.close(4003, 'private');
      return;
    }
    const gid = String(m.gid || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 6) || at.cid.slice(0, 4);
    const name = user || 'guest-' + gid;
    Object.assign(at, { hello: true, name, user: !!user, edit: !!user || at.slug === 'index', color: colorFor(name), cur: null });
    ws.serializeAttachment(at);
    this.send(ws, { t: 'welcome', you: { cid: at.cid, name, color: at.color, edit: at.edit, user: !!user }, doc: docMsg(d), meta: d.meta, exists: d.exists, peers: this.peers() });
    this.broadcast({ t: 'peers', peers: this.peers() }, at.cid);
  }

  async left() {
    this.broadcast({ t: 'peers', peers: this.peers() });
    if (this.sockets().length) return;
    const d = await this.current();
    if (!d) return;
    this.doc = d;
    d.active = Date.now();
    try {
      await this.flush();
    } catch (e) {
      console.error('flush on leave', e);
    }
    await this.persistNow();
    await this.ctx.storage.setAlarm(Date.now() + (this.doc?.dirty ? FLUSH_MS : IDLE_MS));
    this.alarmOn = true;
  }

  async webSocketClose(ws, code) {
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, 'bye');
    } catch {}
    await this.left();
  }

  async webSocketError() {
    await this.left();
  }

  async alarm() {
    this.alarmOn = false;
    const d = await this.current();
    if (!d) return;
    this.doc = d;
    try {
      await this.flush();
    } catch (e) {
      console.error('flush', e);
    }
    if (this.doc?.dirty) {
      await this.ctx.storage.setAlarm(Date.now() + FLUSH_MS);
      this.alarmOn = true;
      return;
    }
    if (this.sockets().length) return;
    if (Date.now() - (d.active || 0) >= IDLE_MS) await this.cleanup();
    else {
      await this.ctx.storage.setAlarm(d.active + IDLE_MS);
      this.alarmOn = true;
    }
  }
}
