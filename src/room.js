// A page's room: one Durable Object per page. It is the page's home:
//   * stores the page and its revisions in its own built-in storage (no KV)
//   * runs the live editing session (src/room-live.js): presence, sync, offline replay
//   * saves about a second after each change; typing goes into one revision until the page
//     has been left alone for 10 minutes (an hour at most); ctrl+s finishes it at once
//   * tells the directory (src/directory.js) about the page, at most every 10 s while typing
//
// HTTP actions from the Worker (src/rooms.js): /ws /read /write /history /delete /dump /load /import

import * as store from './store.js';
import { cfg, canAccess, markOf } from './util.js';
import { doKV } from './dokv.js';
import { dirCall } from './rooms.js';
import { legacyDump } from './migrate.js';
import { serializeNote, parseNote, newId, toTodoBlocks, newPageLang, onlyTasks } from '../public/assets/doc.js';
import { liveMethods, fromPage } from './room-live.js';
import { applyEdits, replaceInCode, diffBlocks } from './edit.js';
import { imageFiles } from './images.js';
import { isTodo, isTodoDoc, trackChecked, dueItems, lastCutoff, nextCutoff, validTz, DEFAULT_TZ, DEFAULT_HOUR, HISTORY_MAX } from './todo.js';

const SAVE_MS = 1000; // a change reaches storage this long after typing
const DIR_MS = 10_000; // max rate of page-list / search updates while typing
const IDLE_MS = 10 * 60_000; // keep the live session state this long after everyone leaves
const REV_WINDOW = 10 * 60_000; // left alone this long, the next change starts a new revision

const json = (d, status = 200) => Response.json(d, { status });
const textOf = (d) => (d.kind === 'note' ? serializeNote(d.blocks) : d.text);
const fail = (status, message) => Object.assign(new Error(message), { status });

export class Room {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.pages = { KV: doKV(ctx.storage) }; // store.js runs on this room's storage
    this.doc = null;
    this.loading = null;
    this.saveT = null;
    this.flushing = null;
    this.lastDir = 0;
    this.dirStale = false;
    try {
      // answered by the runtime without waking the room
      ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    } catch {}
  }

  // ---------------------------------------------------------------- the stored page
  async readPage(slug) {
    let p = await store.readLatest(this.pages, slug);
    // first visit after moving off KV: bring this page (and its history) over, once
    if (!p && this.env.KV && !(await this.ctx.storage.get('kvdone'))) {
      const data = await legacyDump(this.env.KV, slug);
      await this.ctx.storage.put('kvdone', true);
      if (data) {
        await store.load(this.pages, slug, data);
        p = await store.readLatest(this.pages, slug);
        if (p) await this.pushDir(slug, p.meta, p.content, true);
      }
    }
    return p;
  }

  async pushDir(slug, meta, content, force = false) {
    if (!force && Date.now() - this.lastDir < DIR_MS) {
      this.dirStale = true;
      return;
    }
    this.lastDir = Date.now();
    this.dirStale = false;
    try {
      await dirCall(this.env, 'upsert', { slug, info: store.pageInfo(slug, meta), content });
    } catch (e) {
      this.dirStale = true;
      console.error('directory update', e);
    }
  }

  // ---------------------------------------------------------------- images that leave the page
  // The images this page's saved text uses. When a save drops some (removed from the note), the
  // directory deletes them from R2 a few minutes later, unless another page uses them.
  async imgInit(slug) {
    if (!this.imgs) this.imgs = imageFiles((await store.readLatest(this.pages, slug))?.content);
  }
  async imgDone(slug, meta, content) {
    const now = imageFiles(content);
    const gone = [...(this.imgs || [])].filter((f) => !now.has(f));
    this.imgs = now;
    if (!gone.length) return;
    await this.pushDir(slug, meta, content, true); // the directory must see the new text before it checks
    await dirCall(this.env, 'img-drop', { files: gone }).catch((e) => console.error('image cleanup', e));
  }

  // ---------------------------------------------------------------- the live document
  load(slug) {
    if (this.doc) return Promise.resolve(this.doc);
    return (this.loading ||= (async () => {
      try {
        let d = await this.ctx.storage.get('doc');
        if (d && d.meta?.x && d.meta.x <= Date.now()) d = null; // the page expired
        // opened once but never written: its type follows the name, like any new page
        if (d && !d.exists && d.lang === 'md' && newPageLang(slug) !== 'md' && !textOf(d).trim()) d = null;
        if (!d) {
          d = fromPage(slug, await this.readPage(slug));
          await this.keepTicks(d, (await this.ctx.storage.get('ticked')) || {});
          await this.ctx.storage.put('doc', d); // block ids must survive hibernation
        }
        this.doc = d;
        await this.sweep(d).catch((e) => console.error('todo sweep', e));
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
    if (this.saveT) return;
    this.saveT = setTimeout(() => {
      this.saveT = null;
      this.flush().catch((e) => console.error('save', e));
    }, SAVE_MS);
  }

  // Write the live document to the page (and the directory). Serialised so saves never race.
  async flush({ checkpoint = false, author = '', forceDir = false, claude = false, summary = '' } = {}) {
    while (this.flushing) await this.flushing.catch(() => {});
    const d = this.doc;
    if (!d) return null;
    const run = (async () => {
      if (isTodoDoc(d.slug, d.lang) && d.kind === 'note') {
        this.chk ||= (await this.ctx.storage.get('chk')) || {};
        if (trackChecked(d.blocks, this.chk, Date.now())) await this.ctx.storage.put('chk', this.chk);
      }
      if (!d.dirty && !checkpoint) {
        if (forceDir && this.dirStale && d.meta) await this.pushDir(d.slug, d.meta, textOf(d), true);
        return null;
      }
      const gen = d.gen;
      const content = textOf(d);
      if (!d.exists && !content.trim()) {
        if (d.gen === gen) d.dirty = false;
        await this.ctx.storage.put('doc', d);
        return null;
      }
      await this.imgInit(d.slug);
      // the live document is stored once, after the page (it then carries the new revision); if the page is refused, it is still kept
      const r = await store.write(this.pages, d.slug, { content, lang: d.lang, summary, ...(!d.exists && d.vis ? { visibility: d.vis } : {}) }, cfg(this.env), {
        author: author || d.author,
        coalesce: claude ? 0 : REV_WINDOW, // every change Claude makes is its own revision
        close: checkpoint,
        claude,
      }).catch(async (e) => { await this.ctx.storage.put('doc', d); throw e; });
      d.meta = r.meta;
      d.exists = true;
      if (d.gen === gen) d.dirty = false;
      await this.ctx.storage.put('doc', d); // straight after the page: a restart in between must never find an older document
      await this.imgDone(d.slug, r.meta, content);
      this.broadcast({ t: 'saved', meta: r.meta, checkpoint, unchanged: !!r.unchanged });
      await this.pushDir(d.slug, r.meta, content, checkpoint || forceDir);
      if (this.dirStale) await this.armAlarm(this.lastDir + DIR_MS);
      return r;
    })();
    this.flushing = run;
    try {
      return await run;
    } finally {
      this.flushing = null;
    }
  }

  // ---------------------------------------------------------------- to-do pages (src/todo.js)
  // When the to-do day turns over: the time zone and hour from the site settings (cached a minute).
  async todoTime() {
    if (this.tt && Date.now() - this.tt.at < 60_000) return this.tt;
    let s = {};
    try { s = (await dirCall(this.env, 'settings-get')).settings || {}; } catch {}
    this.tt = { at: Date.now(), tz: validTz(s.todoTz) ? s.todoTz : DEFAULT_TZ, hour: Number.isInteger(s.todoHour) && s.todoHour >= 0 && s.todoHour < 24 ? s.todoHour : DEFAULT_HOUR };
    return this.tt;
  }

  // Move the ticked items into the task history: all of them once the day has turned over, however long the page
  // was closed; otherwise those from before the last cutoff. Safe to call often.
  async sweep(d) {
    if (!isTodoDoc(d.slug, d.lang) || d.kind !== 'note' || !d.exists) return;
    const now = Date.now();
    const { tz, hour } = await this.todoTime();
    const cut = lastCutoff(now, tz, hour);
    this.chk ||= (await this.ctx.storage.get('chk')) || {};
    if (trackChecked(d.blocks, this.chk, now)) await this.ctx.storage.put('chk', this.chk);
    const next = nextCutoff(now, tz, hour);
    await this.armAlarm(next + 2000);
    const night = await this.ctx.storage.get('night'); // { slug, at }: when the day was going to turn over
    const over = !!night && now >= night.at;
    if (night?.at !== next || night.slug !== d.slug) await this.ctx.storage.put('night', { slug: d.slug, at: next });
    if (this.sweptAt >= cut && !over) return;
    const items = over
      ? d.blocks.filter((b) => b.t === 'todo' && b.c).map((b) => ({ id: b.id, x: b.x || '', n: b.n || 0, i: !!b.i, done: Math.min(this.chk[b.id] ?? now, night.at - 1) }))
      : dueItems(d.blocks, this.chk, now, tz, hour);
    this.sweptAt = cut;
    if (!items.length) return;
    const hist = (await this.ctx.storage.get('tdone')) || [];
    hist.push(...items.map(({ x, n, i, done }) => ({ k: newId(6), x, n, ...(i ? { i: true } : {}), done })));
    await this.ctx.storage.put('tdone', hist.slice(-HISTORY_MAX));
    const gone = new Set(items.map((i) => i.id));
    d.blocks = d.blocks.filter((b) => !gone.has(b.id));
    for (const id of gone) { delete this.chk[id]; this.broadcast({ t: 'bdel', id, cid: 'todo' }); }
    await this.ctx.storage.put('chk', this.chk);
    this.touch('todo');
  }

  // When each ticked task was ticked, by its text. Lines get new ids when a page is loaded again or its whole text is
  // replaced; keepTicks gives the new lines their times back.
  tickTimes(d) {
    const out = {};
    if (d.kind === 'note') for (const b of d.blocks) if (b.t === 'todo' && b.c && this.chk?.[b.id]) out[b.x] = this.chk[b.id];
    return out;
  }
  async keepTicks(d, times) {
    if (d.kind !== 'note' || !Object.keys(times).length) return;
    this.chk ||= (await this.ctx.storage.get('chk')) || {};
    for (const b of d.blocks) if (b.t === 'todo' && b.c && Object.hasOwn(times, b.x)) this.chk[b.id] = times[b.x];
    trackChecked(d.blocks, this.chk, Date.now());
    await this.ctx.storage.put('chk', this.chk);
  }

  // The task history, newest first (with the clock it is grouped by).
  async tasks(slug) {
    const p = await this.readPage(slug);
    if (p && isTodoDoc(slug, p.meta?.l)) await this.sweep(await this.load(slug));
    let hist = (await this.ctx.storage.get('tdone')) || [];
    if (hist.some((t) => !t.k)) { hist = hist.map((t) => (t.k ? t : { ...t, k: newId(6) })); await this.ctx.storage.put('tdone', hist); }
    const { tz, hour } = await this.todoTime();
    return { tasks: hist.slice().reverse(), tz, hour };
  }

  // Put a finished task from the history back on the page, unticked.
  async untask(slug, { k }) {
    const hist = (await this.ctx.storage.get('tdone')) || [];
    const i = hist.findIndex((t) => t.k === k);
    if (i < 0) throw fail(404, 'that task is not in the history any more');
    const d = await this.load(slug);
    if (d.kind !== 'note' || !d.exists) throw fail(400, 'this page is not a note');
    const [t] = hist.splice(i, 1);
    await this.ctx.storage.put('tdone', hist);
    const b = { id: newId(), t: 'todo', c: false, n: t.n || 0, x: t.x, ...(t.i ? { i: true } : {}) };
    // flagged tasks go to the top; the rest after the last open task (or the last task, or the end)
    const todos = d.blocks.filter((x) => x.t === 'todo');
    let at;
    if (t.i && todos.length) at = d.blocks.indexOf(todos[0]) - 1;
    else {
      const open = todos.filter((x) => !x.c);
      const ref = open[open.length - 1] || todos[todos.length - 1];
      at = ref ? d.blocks.indexOf(ref) : d.blocks.length - 1;
      while (ref && d.blocks[at + 1] && ['li', 'ol', 'todo'].includes(d.blocks[at + 1].t) && (d.blocks[at + 1].n || 0) > (ref.n || 0)) at++;
      if (!ref) while (at >= 0 && d.blocks[at].t === 'p' && !d.blocks[at].x) at--;
    }
    d.blocks.splice(at + 1, 0, b);
    this.broadcast({ t: 'bset', b, after: at >= 0 ? d.blocks[at].id : null, cid: 'todo' });
    this.touch('todo');
    return { ok: true };
  }

  // anything typed but not yet saved goes to storage first
  async settle() {
    clearTimeout(this.saveT);
    this.saveT = null;
    if (this.doc?.dirty) await this.flush();
  }

  async armAlarm(at) {
    const cur = await this.ctx.storage.getAlarm();
    if (cur == null || cur > at) await this.ctx.storage.setAlarm(at);
  }

  async left() {
    this.broadcast({ t: 'peers', peers: this.peers() });
    if (this.sockets().length) return;
    const d = await this.current();
    if (!d) return;
    this.doc = d;
    d.active = Date.now();
    clearTimeout(this.saveT);
    this.saveT = null;
    try {
      await this.flush({ forceDir: true });
    } catch (e) {
      console.error('save on leave', e);
    }
    await this.armAlarm(Date.now() + IDLE_MS);
  }

  async alarm() {
    let d = await this.current();
    const woken = !d; // nobody was here: a to-do list wakes up when its day turns over, clears the ticked tasks, and sleeps again
    if (woken) {
      const night = await this.ctx.storage.get('night');
      if (!night || Date.now() < night.at) return;
      d = await this.load(night.slug); // from the saved page; this also sweeps it
    }
    this.doc = d;
    await this.sweep(d).catch((e) => console.error('todo sweep', e));
    try {
      await this.flush({ forceDir: true });
      if (d.meta && d.exists) await this.pushDir(d.slug, d.meta, textOf(d), true);
    } catch (e) {
      console.error('alarm save', e);
      return this.armAlarm(Date.now() + 5000);
    }
    if (this.sockets().length) return;
    if (woken || Date.now() - (d.active || 0) >= IDLE_MS) {
      clearTimeout(this.saveT);
      this.saveT = null;
      // everyone left a while ago: drop the live session; the page itself stays stored
      this.doc = null;
      await this.ctx.storage.put('ticked', this.tickTimes(d)); // the line ids go with it
      await this.ctx.storage.delete('doc');
    } else await this.armAlarm(d.active + IDLE_MS);
  }

  // close the live session (page deleted, moved or replaced)
  endLive(reason, to = null) {
    this.broadcast({ t: 'gone', reason, to });
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.close(4000, 'page changed');
      } catch {}
    }
    clearTimeout(this.saveT);
    this.saveT = null;
    this.doc = null;
  }

  // ---------------------------------------------------------------- HTTP actions
  async fetch(request) {
    const url = new URL(request.url);
    const slug = request.headers.get('x-slug');
    if (!slug) return new Response('missing page', { status: 400 });
    if (url.pathname === '/ws') {
      if ((request.headers.get('upgrade') || '').toLowerCase() !== 'websocket') return new Response('expected a websocket', { status: 426 });
      return this.accept(slug, request.headers.get('x-ip') || '');
    }
    const body = await request.json().catch(() => ({}));
    try {
      // Private pages are only for their owner. Callers say who they act for in body.as; leaving it
      // out counts as a guest, so a forgotten caller fails closed. (/import is the one-time KV migration.)
      if (url.pathname !== '/import') {
        await this.settle();
        const cur = await this.readPage(slug);
        // a page whose custom link serves the raw file is public to read as raw text (never to edit)
        const rawPublic = url.pathname === '/read' && body.rawPublic && cur?.meta.km === 'raw' && cur?.meta.k && !cur.meta.b;
        // older versions are only for people who are logged in, also when the page itself is public
        const oldGuest = !body.as && (url.pathname === '/history' || (url.pathname === '/read' && body.rev != null));
        if (cur && (oldGuest || (!rawPublic && !canAccess(cur.meta, body.as || '', this.env)))) {
          switch (url.pathname) {
            case '/read': return json({ page: null, denied: true });
            case '/history': return json({ history: null });
            case '/tasks': return json({ tasks: [] });
            case '/untask': return json({ error: `no such page: ${slug}` }, 404);
            case '/dump': return json({ data: null });
            case '/delete': return json({ existed: false });
            case '/edit': return json({ error: `no such page: ${slug}` }, 404);
            default: return json({ error: `page "${slug}" already exists` }, 409);
          }
        }
      }
      switch (url.pathname) {
        case '/read': return json(await this.read(slug, body));
        case '/write': return json(await this.write(slug, body));
        case '/edit': return json(await this.edit(slug, body));
        case '/history': await this.settle(); return json({ history: await store.history(this.pages, slug) });
        case '/tasks': return json(await this.tasks(slug));
        case '/untask': return json(await this.untask(slug, body));
        case '/delete': return json(await this.destroy(slug, body.reason || 'deleted', body.to));
        case '/dump': await this.settle(); await this.readPage(slug); return json({ data: await store.dump(this.pages, slug), tasks: (await this.ctx.storage.get('tdone')) || [] });
        case '/load': return json(await this.loadData(slug, body));
        case '/import': return json({ exists: !!(await this.readPage(slug)) });
      }
    } catch (e) {
      return json({ error: e.message || 'room error' }, e.status || 500);
    }
    return new Response('not found', { status: 404 });
  }

  // A page (or an old revision). Guests reading a burn-after-read page destroy it.
  async read(slug, { rev = null, guest = false }) {
    await this.settle();
    await this.readPage(slug);
    if (rev == null && this.doc && isTodoDoc(slug, this.doc.lang)) await this.sweep(this.doc).catch(() => {});
    const p = await store.read(this.pages, slug, rev, cfg(this.env));
    if (!p) return { page: null };
    if (p.meta.b && guest && p.current && p.meta.v !== 'private') {
      await this.destroy(slug, 'burned');
      return { page: p, burned: true };
    }
    return { page: p };
  }

  // A small block-level edit (src/edit.js) from the MCP server. Open tabs get the same per-block
  // changes a second editor would send, so nothing they are typing is replaced.
  // `edits` is a list made as one change: one save, one version, or nothing if any of them fails.
  async edit(slug, { edit, edits = [edit], author = '', visibility = '', claude = false, summary = '', code = false }) {
    const d = await this.load(slug);
    while (this.flushing) await this.flushing.catch(() => {}); // a save under way must not pick this change up as its own
    if (code && !d.exists) throw fail(404, `no such page: ${slug}`);
    if (code && d.kind === 'note') throw fail(400, 'this page is a note, not a script: change it with edit_note');
    if (!d.exists && visibility) d.vis = visibility; // a page this edit creates starts with this visibility
    if (code) return this.replaceCode(d, { edits, author, claude, summary });
    if (d.kind !== 'note') throw fail(400, 'this page is a script or plain text, not a note: change it with replace_text');
    const r = applyEdits(d.blocks, edits);
    if (!d.exists && d.lang === 'todo' && !onlyTasks(r.blocks)) { d.lang = 'md'; this.broadcast(this.snap(d)); } // only its name said to-do list, and this would not fit in one
    if (d.lang === 'todo') r.blocks = toTodoBlocks(r.blocks); // a to-do list keeps only tasks, whatever an edit tried to add
    const msgs = diffBlocks(d.blocks, r.blocks);
    if (msgs.length) {
      d.blocks = r.blocks;
      for (const m of msgs) this.broadcast({ ...m, cid: 'api' });
      this.touch(author || 'api');
      await this.flush({ author, claude, summary: summary || (claude ? r.summary : '') });
    }
    return { slug, summary: r.summary, changed: msgs.length, lines: d.blocks.length };
  }

  // The same for a script, only the pieces of text that change: open tabs get character changes, as if someone typed them.
  async replaceCode(d, { edits, author, claude, summary }) {
    const r = replaceInCode(d.text, edits);
    const max = cfg(this.env).maxPageKB;
    if (new TextEncoder().encode(r.text).length > max * 1024) throw fail(413, `page too large (max ${max} KB)`);
    if (r.ops.length) {
      d.text = r.text;
      for (const o of r.ops) {
        d.v++;
        this.keepOp(d, o);
        this.broadcast({ t: 'op', v: d.v, o, cid: 'api' });
      }
      this.touch(author || 'api');
      await this.flush({ author, claude, summary: summary || (claude ? r.summary : '') });
    }
    return { slug: d.slug, summary: r.summary, changed: r.ops.length };
  }

  // A write through the HTTP API (curl, restore, settings). Everyone connected gets the result.
  // ifMark: only write if the page still has the text with this mark (files.js)
  async write(slug, { input = {}, author = '', createOnly = false, link, linkRaw, claude = false, ifMark }) {
    const d = await this.load(slug);
    await this.settle();
    if (ifMark) {
      const cur = await store.readLatest(this.pages, slug);
      if (!cur || (await markOf(cur.content)) !== ifMark || d.dirty) throw fail(409, `${slug} was changed since then, so nothing was saved. Look at the page again before replacing it`);
    }
    // a new page with "todo" in its name is a to-do list, unless the text it starts with would not fit in one
    if (!d.exists && input.lang === undefined) input = { ...input, lang: newPageLang(slug) === 'todo' && onlyTasks(parseNote(String(input.content ?? textOf(d)))) ? 'todo' : 'md' };
    // a to-do list holds tasks only, however the text arrives (curl, restore, an editor's save)
    if ((input.lang ?? d.lang) === 'todo') input = { ...input, content: serializeNote(toTodoBlocks(parseNote(typeof input.content === 'string' ? input.content : textOf(d)))) };
    const before = textOf(d);
    await this.imgInit(slug);
    const r = await store.write(this.pages, slug, input, cfg(this.env), { createOnly, author, link, linkRaw, claude });
    if (!r.unchanged) await this.imgDone(slug, r.meta, r.content);
    if (!r.unchanged) {
      if (r.content === before && r.meta.l === d.lang && d.exists) d.meta = r.meta;
      else {
        const fresh = fromPage(slug, { content: r.content, meta: r.meta });
        fresh.epoch = d.epoch;
        fresh.v = d.v + 1;
        await this.keepTicks(fresh, this.tickTimes(d));
        this.doc = fresh;
        this.broadcast(this.snap(fresh));
      }
      this.doc.meta = r.meta;
      this.doc.exists = true;
      await this.ctx.storage.put('doc', this.doc);
      this.broadcast({ t: 'saved', meta: r.meta });
      await this.pushDir(slug, r.meta, r.content, true);
    }
    return { slug, meta: r.meta, unchanged: !!r.unchanged, created: !!r.created };
  }

  async destroy(slug, reason, to = null) {
    await this.readPage(slug); // a page still waiting on KV is "there" too
    const last = await store.readLatest(this.pages, slug);
    const existed = !!last;
    this.endLive(reason, to);
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    await this.ctx.storage.put('kvdone', true); // never bring a deleted page back from KV
    await dirCall(this.env, 'remove', { slug, to: reason === 'moved' ? to : null }).catch(() => {});
    this.imgs = null;
    // the images in a deleted page go too (a moved page still uses them, so they stay)
    if (last && reason !== 'moved' && reason !== 'replaced') {
      const files = [...imageFiles(last.content)];
      if (files.length) await dirCall(this.env, 'img-drop', { files }).catch((e) => console.error('image cleanup', e));
    }
    return { existed };
  }

  // Receive a page from another room (move / copy).
  async loadData(slug, { data, keepHistory = true, createOnly = true, tasks = null }) {
    if (!data) throw fail(400, 'nothing to load');
    if (createOnly && (await this.readPage(slug))) throw fail(409, `page "${slug}" already exists`);
    this.endLive('replaced');
    await this.ctx.storage.delete('doc');
    await store.remove(this.pages, slug);
    const r = await store.load(this.pages, slug, data, { keepHistory });
    await this.ctx.storage.put('kvdone', true);
    if (Array.isArray(tasks) && tasks.length) await this.ctx.storage.put('tdone', tasks.slice(-HISTORY_MAX)); // a moved to-do page keeps its task history
    this.imgs = null; // this page's images are now whatever arrived
    await this.pushDir(slug, r.meta, data.content, true);
    return { slug, meta: r.meta };
  }
}

Object.assign(Room.prototype, liveMethods);
