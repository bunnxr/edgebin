// The live side of a page's room: WebSocket messages, presence, and applying edits.
//   * notes sync per block (last writer wins on a block); code syncs character ranges with OT
//   * Hibernation API: an idle room leaves memory while sockets stay open, and wakes from its
//     own storage on the next message
// These are methods of Room (src/room.js), mixed into its prototype.

import { cfg, loginWith, canAccess } from './util.js';
import { parseNote, cleanBlock, cleanOp, isNoteLang, toTodoBlocks, xform, applyOp, noteToText, textToNote, newId, newPageLang } from '../public/assets/doc.js';

const HIST = 500; // ops kept to transform late code edits against
const MAX_BLOCKS = 20000;

const FIXED_COLORS = { bunnxr: '#7aa2f7', sanji: '#ff9e64', root: '#9ece6a', claude: '#d97757' };
const COLORS = ['#bb9af7', '#7dcfff', '#e0af68', '#73daca', '#f7768e', '#9ece6a', '#ff9e64', '#7aa2f7'];
function colorFor(name) {
  if (FIXED_COLORS[name]) return FIXED_COLORS[name];
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return COLORS[h % COLORS.length];
}

const normLang = (l) => (/^[a-z0-9+#._-]{1,24}$/i.test(String(l || '')) ? String(l).toLowerCase() : 'md');

// A page (or nothing) -> the live document the room edits.
export function fromPage(slug, p) {
  const lang = p ? p.meta.l || 'md' : newPageLang(slug);
  const content = p ? p.content : '';
  const d = { slug, epoch: newId(), exists: !!p, meta: p ? p.meta : null, lang, kind: isNoteLang(lang) ? 'note' : 'code', v: 0, hist: [], dirty: false, gen: 0, author: '', active: Date.now() };
  if (d.kind === 'note') d.blocks = lang === 'todo' ? toTodoBlocks(parseNote(content)) : parseNote(content);
  else d.text = content;
  return d;
}

export const docMsg = (d) => ({ kind: d.kind, lang: d.lang, v: d.v, epoch: d.epoch, ...(d.kind === 'note' ? { blocks: d.blocks } : { text: d.text }) });

function cleanCur(c) {
  if (!c || typeof c !== 'object') return null;
  if (typeof c.b === 'string' && /^[\w-]{1,24}$/.test(c.b)) return { b: c.b };
  if (Number.isInteger(c.p) && c.p >= 0) return { p: c.p, e: Number.isInteger(c.e) && c.e >= c.p ? c.e : c.p };
  return null;
}

export const liveMethods = {
  sockets() {
    return this.ctx.getWebSockets().filter((ws) => {
      try {
        return ws.readyState === 1 && ws.deserializeAttachment()?.hello;
      } catch {
        return false;
      }
    });
  },

  peers() {
    return this.sockets().map((ws) => {
      const a = ws.deserializeAttachment();
      return { cid: a.cid, name: a.name, color: a.color, cur: a.cur || null, edit: a.edit, user: a.user };
    });
  },

  send(ws, m) {
    try {
      ws.send(JSON.stringify(m));
    } catch {}
  },

  broadcast(m, exceptCid = null) {
    const s = JSON.stringify(m);
    for (const ws of this.sockets()) {
      if (exceptCid && ws.deserializeAttachment().cid === exceptCid) continue;
      try {
        ws.send(s);
      } catch {}
    }
  },

  snap(d) {
    return { t: 'snap', doc: docMsg(d), meta: d.meta, exists: d.exists };
  },

  accept(slug, ip) {
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ cid: newId(6), slug, ip, hello: false });
    return new Response(null, { status: 101, webSocket: client });
  },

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
        if (d.lang === 'todo') d.blocks = toTodoBlocks(d.blocks);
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
        if (lang === 'todo' && d.kind === 'note') d.blocks = toTodoBlocks(d.blocks); // everything on the page becomes a task (the old text stays in the history)
        d.v++;
        d.hist = [];
        this.touch(at.name);
        this.broadcast(this.snap(d));
        return;
      }
    }
  },

  // remember a code change, to fit edits that were made before it arrived
  keepOp(d, o) {
    d.hist.push(o);
    if (d.hist.length > HIST) d.hist.splice(0, d.hist.length - HIST);
  },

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
    this.keepOp(d, o);
    this.touch(at.name);
    this.send(ws, { t: 'ack', v: d.v });
    this.broadcast({ t: 'op', v: d.v, o, cid: at.cid }, at.cid);
  },

  onBlock(ws, at, d, m) {
    if (d.kind !== 'note') return this.send(ws, this.snap(d));
    let b = cleanBlock(m.b);
    if (!b) return;
    if (d.lang === 'todo' && b.t !== 'todo') { [b] = toTodoBlocks([b]); if (!b) return; } // a to-do list holds tasks only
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
  },

  async hello(ws, at, m) {
    let user = null;
    try { user = await loginWith(this.env, m.token, at.ip); } catch (e) { this.send(ws, { t: 'err', msg: e.message }); } // locked out: a guest, whatever the token
    const d = await this.load(at.slug);
    if (d.meta?.b) {
      ws.close(4004, 'burn-after-read');
      return;
    }
    if (d.meta && !canAccess(d.meta, user, this.env)) { // common pages need a login too
      ws.close(4003, 'private');
      return;
    }
    const gid = String(m.gid || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 6) || at.cid.slice(0, 4);
    const name = user || 'guest-' + gid;
    Object.assign(at, { hello: true, name, user: !!user, edit: !!user || at.slug === 'index', color: colorFor(name), cur: null });
    ws.serializeAttachment(at);
    this.send(ws, { t: 'welcome', you: { cid: at.cid, name, color: at.color, edit: at.edit, user: !!user }, doc: docMsg(d), meta: d.meta, exists: d.exists, peers: this.peers() });
    this.broadcast({ t: 'peers', peers: this.peers() }, at.cid);
  },

  async webSocketClose(ws, code) {
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, 'bye');
    } catch {}
    await this.left();
  },

  async webSocketError() {
    await this.left();
  },
};
