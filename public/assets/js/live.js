// Live connection to the page's room (WebSocket): presence, OT for code, block sync for notes, offline replay, saved/gone messages.
import { applyBackground, moveBackground } from './background.js';
import * as DOC from '../doc.js';
import { $, CACHE, PRIV, S, api, enc, guestId, infoFrom, myHome, normSlug, toast, todoPage, touchPages, urlFor } from './core.js';
import { outside } from './folders.js';
import { movePlace } from './place.js';
import { status, updateBrand } from './layout.js';
import { ED, render, showPeers, updateHead } from './render.js';
import { go } from './nav.js';
import { updateStatus } from './status.js';
import { logoutLocal } from './cmd-misc.js';

export const LIVE = (() => {
  const st = { ready: false, edit: false, me: null, peers: [], v: 0, epoch: null, pending: [], inflight: false, queue: [], had: false, status: 'off' };
  let ws = null;
  let slug = null;
  let retry = 0;
  let rT = 0;
  let pingT = 0;
  let curT = 0;
  let lastCur = null;
  let lastSeen = 0;

  function connect(s) {
    disconnect();
    slug = s;
    Object.assign(st, { ready: false, edit: false, peers: [], pending: [], inflight: false, queue: [], had: false, epoch: null, v: 0 });
    if (!s || !S.liveOn) { st.status = 'off'; updateStatus(); return; }
    open();
  }
  function disconnect() {
    clearTimeout(rT);
    clearInterval(pingT);
    if (ws) {
      const w = ws;
      ws = null;
      try { w.close(1000, 'bye'); } catch {}
    }
    st.ready = false;
  }
  function reconnect() {
    const s = slug;
    disconnect();
    slug = s;
    if (s) open();
  }
  function open() {
    clearTimeout(rT);
    st.status = st.had ? 'offline' : 'connecting';
    st.ready = false;
    updateStatus();
    const url = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/api/live/' + enc(slug);
    const early = window.ebSocket; // opened by theme.js before the app loaded
    window.ebSocket = null;
    const sock = early?.url === url && early.readyState < 2 ? early : new WebSocket(url);
    if (early && early !== sock) early.close();
    ws = sock;
    const hello = () => { if (ws === sock) sock.send(JSON.stringify({ t: 'hello', token: S.token || '', gid: guestId() })); };
    if (sock.readyState === 1) hello();
    else sock.onopen = hello;
    sock.onmessage = (e) => {
      if (ws !== sock) return;
      lastSeen = Date.now();
      if (e.data === 'pong') return;
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      onMsg(m);
    };
    sock.onclose = (e) => {
      if (ws !== sock) return;
      ws = null;
      st.ready = false;
      clearInterval(pingT);
      if (e.code === 4003) {
        st.status = 'off';
        if (!S.token) { S.needAuth = true; S.page = null; S.doc = null; render(); }
        return;
      }
      if (e.code === 4004) { st.status = 'off'; updateStatus(); return; }
      st.status = 'offline';
      updateStatus();
      rT = setTimeout(open, Math.min(10000, 400 * 2 ** retry++));
    };
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && slug && !ws) { retry = 0; open(); }
  });
  window.addEventListener('online', () => { if (slug && !ws) { retry = 0; open(); } });

  function send(m) {
    if (ws && ws.readyState === 1 && st.ready) { ws.send(JSON.stringify(m)); return true; }
    return false;
  }

  function onMsg(m) {
    switch (m.t) {
      case 'welcome':
        retry = 0;
        st.ready = true;
        st.status = 'live';
        st.me = m.you;
        st.edit = !!m.you.edit;
        st.peers = m.peers || [];
        clearInterval(pingT);
        lastSeen = Date.now();
        // heartbeat: a connection that silently died (sleep, network switch) is replaced
        pingT = setInterval(() => {
          if (!ws || ws.readyState !== 1) return;
          if (Date.now() - lastSeen > 50000) {
            const dead = ws;
            dead.onclose({ code: 1006 });
            try { dead.close(); } catch {}
            return;
          }
          ws.send('ping');
        }, 20000);
        if (S.token && !m.you.user) logoutLocal('saved token was rejected, so you were logged out');
        adopt(m, true);
        break;
      case 'snap':
        adopt(m, false);
        break;
      case 'resync':
        st.pending = [];
        st.inflight = false;
        adopt(m, false);
        break;
      case 'ack':
        st.pending.shift();
        st.inflight = false;
        st.v = m.v;
        pump();
        break;
      case 'op': {
        let r = m.o;
        for (let k = 0; k < st.pending.length; k++) {
          const r0 = r;
          r = DOC.xform(r0, st.pending[k], true);
          st.pending[k] = DOC.xform(st.pending[k], r0, false);
        }
        st.v = m.v;
        if (S.doc?.kind === 'code') {
          S.doc.text = DOC.applyOp(S.doc.text, r);
          ED?.remoteOp?.(r);
          movePeers([r]);
          changedSoon();
        }
        break;
      }
      case 'bset':
      case 'bdel':
        if (S.doc?.kind === 'note') {
          if (ED?.remote) ED.remote(m);
          else applyBlockMsg(S.doc.blocks, m);
          changedSoon();
        }
        break;
      case 'peers':
        st.peers = m.peers || [];
        showPeers();
        updateStatus();
        break;
      case 'cur': {
        const p = st.peers.find((x) => x.cid === m.cid);
        if (p) { p.cur = m.cur; ED?.showPeers?.(); }
        break;
      }
      case 'saved':
        onSaved(m);
        break;
      case 'gone': {
        const msg = m.reason === 'moved' && m.to ? `this page moved to ~/${m.to}` : `~/${S.slug} was ${m.reason}`;
        toast(msg);
        if (m.reason === 'moved' && m.to) { movePlace(S.slug, m.to); moveBackground(S.slug, m.to); }
        setTimeout(() => go(m.to || S.slug, { push: !!m.to }), 30);
        break;
      }
      case 'err':
        toast(m.msg, 'err');
        break;
    }
  }

  // A full document from the room. On a reconnect, edits made while offline are replayed.
  function adopt(m, welcome) {
    const doc = m.doc;
    const local = S.doc;
    // keystrokes still waiting in the editor's debounce go out now, and stay on screen
    const flushed = ED?.flushAll?.() || [];
    if (!welcome && doc.kind === 'note') for (const f of flushed) applyBlockMsg(doc.blocks, f);
    if (welcome && st.had && local && !local.local) {
      if (doc.kind === 'code' && local.kind === 'code' && local.text !== doc.text && st.pending.length) {
        st.pending = DOC.diffOps(doc.text, local.text);
        st.inflight = false;
        doc.text = local.text;
      } else if (doc.kind === 'note' && local.kind === 'note' && st.queue.length) {
        if (doc.epoch === st.epoch) {
          for (const q of st.queue) applyBlockMsg(doc.blocks, q);
        } else {
          doc.blocks = local.blocks;
          st.queue = [{ t: 'replace', blocks: local.blocks.map(cleanBlock) }];
        }
      }
    }
    st.v = doc.v;
    st.epoch = doc.epoch;
    st.had = true;
    const sel = ED?.saveSel?.();
    S.doc = doc;
    S.loading = false;
    if (m.exists) {
      S.page = { slug: S.slug, content: null, meta: m.meta || S.page?.meta || {}, current: true };
      S.notFound = false;
    } else {
      S.page = null;
      S.notFound = true;
    }
    // an address that is not a page (a typed one, a link to a page not made yet, "/todo" from an old bookmark or the installed
    // app) goes on to the same name in your own folder, so new pages are never made outside it
    const to = myHome() && normSlug(myHome() + '/' + S.slug);
    if (!m.exists && S.rev == null && to && outside(S.slug)) {
      history.replaceState(null, '', urlFor(to));
      setTimeout(() => go(to, { push: false }), 0);
      return;
    }
    render();
    if (sel) ED?.restoreSel?.(sel);
    // replay offline edits
    if (st.queue.length) {
      const q = st.queue;
      st.queue = [];
      for (const msg of q) send(msg);
    }
    pump();
    changedSoon();
  }

  // ---- code: OT client (one op in flight; the rest wait, transformed as remote ops arrive)
  function localOps(ops) {
    for (const o of ops) {
      const last = st.pending[st.pending.length - 1];
      const merged = last && !(st.inflight && st.pending.length === 1) ? DOC.compose(last, o) : null;
      if (merged) st.pending[st.pending.length - 1] = merged;
      else st.pending.push(o);
    }
    pump();
  }
  function pump() {
    if (st.inflight || !st.pending.length || !st.ready || S.doc?.kind !== 'code') return;
    if (send({ t: 'op', v: st.v, o: st.pending[0] })) st.inflight = true;
  }

  // ---- notes: per-block upserts; queued while offline
  const cleanBlock = (b) => {
    const o = { ...b };
    delete o._up;
    delete o._local;
    return o;
  };
  function sendBlock(b, after) {
    if (b._up) return null;
    delete b._local;
    const m = { t: 'bset', b: cleanBlock(b), after: after || null };
    if (!send(m)) st.queue.push(m);
    return m;
  }
  function sendDel(id) {
    const m = { t: 'bdel', id };
    if (!send(m)) st.queue.push(m);
  }

  function cursor(cur) {
    const key = JSON.stringify(cur);
    if (key === lastCur) return;
    lastCur = key;
    clearTimeout(curT);
    curT = setTimeout(() => send({ t: 'cur', cur }), 120);
  }
  function save() {
    if (!send({ t: 'save' })) toast('offline: your edits will save when the connection is back', 'err');
  }
  function setLang(lang) {
    if (!send({ t: 'lang', lang })) toast('offline, try again in a moment', 'err');
  }
  const unsent = () => st.pending.length > 0 || st.queue.length > 0;

  return { st, connect, reconnect, send, localOps, sendBlock, sendDel, cursor, save, setLang, unsent };
})();

export function applyBlockMsg(blocks, m) {
  if (m.t === 'bdel') {
    const i = blocks.findIndex((b) => b.id === m.id);
    if (i >= 0) blocks.splice(i, 1);
  } else if (m.t === 'bset') {
    const i = blocks.findIndex((b) => b.id === m.b.id);
    if (i >= 0) blocks[i] = m.b;
    else {
      const a = m.after ? blocks.findIndex((b) => b.id === m.after) : -1;
      if (m.after && a < 0) blocks.push(m.b);
      else blocks.splice(a + 1, 0, m.b);
    }
  }
}

export function onSaved(m) {
  if (S.page) S.page.meta = m.meta;
  else S.page = { slug: S.slug, content: null, meta: m.meta, current: true };
  S.notFound = false;
  touchPages(infoFrom(S.slug, m.meta));
  if (m.checkpoint) toast(m.unchanged ? `no changes since rev ${m.meta.r}` : `saved ~/${S.slug} · rev ${m.meta.r}`, 'ok');
  updateHead();
  updateStatus();
  updateBrand();
  applyBackground(); // a new title can mean another default
  changedSoon();
}

export function movePeers(ops) {
  for (const p of LIVE.st.peers) {
    if (!p.cur || p.cur.p == null) continue;
    for (const o of ops) { p.cur.p = DOC.xpos(p.cur.p, o); p.cur.e = DOC.xpos(p.cur.e ?? p.cur.p, o); }
  }
  ED?.showPeers?.();
}

export const canEdit = () => LIVE.st.ready && LIVE.st.edit && !!S.doc && !S.doc.local && S.rev == null && !S.burned;
export const currentText = () => (S.doc ? (S.doc.kind === 'note' ? DOC.serializeNote(S.doc.blocks) : S.doc.text) : S.page?.content || '');

export let cacheT = 0;
export function changedSoon() {
  clearTimeout(cacheT);
  cacheT = setTimeout(() => {
    if (S.rev != null || !S.page?.meta) return;
    const page = { slug: S.slug, content: currentText(), meta: { ...S.page.meta, l: S.doc?.lang || S.page.meta.l }, current: true };
    PRIV.put(S.slug, page);
    CACHE.put(S.slug, page);
  }, 1200);
}
