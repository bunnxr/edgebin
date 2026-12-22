// The note editor (block editor): checklists, lists, headings, code blocks, inline images, keys, paste, drop, right-click menus, remote block updates, presence tags.
import { moveCaret } from './smoothcaret.js';
import { attachMultiSelect } from './note-select.js';
import * as DOC from '../doc.js';
import { $, S, canUpload, copy, fmtSize, h, isTodoSlug, toast, uploadCap } from './core.js';
import { attachTodoTools } from './todo-tools.js';
import { flip } from './flip.js';
import { detectLang, hlName, langLabel, loadHljs } from './lang.js';
import { PLAIN, atEnd, atStart, caretOffset, inlineHtml, insertText, onFirstLine, onLastLine, preText, safeSrc, setCaret, toInline } from './caret.js';
import { filePick } from './layout.js';
import { LIVE, changedSoon } from './live.js';
import { showPeers } from './render.js';
import { go } from './nav.js';
import { showCtx } from './popups.js';
import { uploadImage } from './images.js';
import { TERM } from './terminal.js';
import { cmd, shortcut } from './registry.js';
import { noteHistory, sameBlock } from './undo.js';
import { htmlToBlocks, looksLikeCode } from './html-paste.js';
import { selectedBlocks, writeClipboard, readClipboard } from './clipboard.js';

const URL_RE = /https?:\/\/\S/i;

// block types offered when you right-click a line without selecting text
export const NOTE_TOOLS = [
  ['p', 'Text'], ['todo', 'Checklist'], ['li', 'Bullet list'], ['ol', 'Numbered list'], ['h1', 'Heading 1'],
  ['h2', 'Heading 2'], ['h3', 'Heading 3'], ['quote', 'Quote'], ['code', 'Code block'], ['hr', 'Divider'], ['img', 'Image'],
];
export const LISTY = new Set(['li', 'ol', 'todo']);

export function mountNote(doc, editable) {
  const blocks = doc.blocks;
  const byId = new Map(blocks.map((b) => [b.id, b]));
  const els = new Map();
  const timers = new Map();
  let lastFocus = null;
  let pickAt = null;
  let plainNext = false; // ctrl+shift+v: paste as plain text

  const list = h('div', { class: 'blocks' });
  const root = h('div', { class: 'note' + (editable ? ' editable' : '') + (blocks.length > 150 && doc.lang !== 'todo' && !isTodoSlug(S.slug) ? ' long' : '') + (doc.lang === 'todo' || (isTodoSlug(S.slug) && DOC.isNoteLang(doc.lang)) ? ' todo-page' : '') });
  root.append(list);

  const idx = (id) => blocks.findIndex((b) => b.id === id);
  const prevId = (id) => { const i = idx(id); return i > 0 ? blocks[i - 1].id : null; };
  const nextOf = (id) => blocks[idx(id) + 1] || null;
  const prevOf = (id) => blocks[idx(id) - 1] || null;
  const txtOf = (el) => el?.querySelector(':scope > .txt, :scope > pre.txt');

  // every line change you make goes through these two, so undo/redo (js/undo.js) sees it
  const hist = noteHistory(blocks);
  const sendBlock = (b, after) => { const m = LIVE.sendBlock(b, after); hist.local(m); return m; };
  const sendDel = (id) => { LIVE.sendDel(id); hist.local({ t: 'bdel', id }); };

  function textEl(b) {
    const d = h('div', { class: 'txt', contenteditable: editable ? 'true' : 'false', spellcheck: 'false' });
    d.innerHTML = inlineHtml(b.x);
    d.classList.toggle('is-empty', !d.textContent);
    return d;
  }
  function make(b) {
    const el = h('div', { class: `blk t-${b.t}${b.c ? ' done' : ''}${b._up ? ' uploading' : ''}`, 'data-id': b.id });
    if (b.n) el.style.setProperty('--ind', b.n);
    switch (b.t) {
      case 'todo': {
        const cb = h('input', { type: 'checkbox', tabindex: '-1', 'aria-label': 'done' });
        cb.checked = !!b.c;
        cb.disabled = !editable;
        el.append(cb, textEl(b));
        if (TODO) TODO.decorate(el, b);
        else if (b.i) el.classList.add('imp');
        break;
      }
      case 'li': el.append(h('span', { class: 'bul', 'aria-hidden': 'true' }), textEl(b)); break;
      case 'ol': el.append(h('span', { class: 'num', 'aria-hidden': 'true' }), textEl(b)); break;
      case 'code': {
        const pre = h('pre', { class: 'txt code', contenteditable: editable ? PLAIN : 'false', spellcheck: 'false' });
        pre.textContent = b.x || '';
        el.append(pre, h('span', { class: 'lang-tag' }, b.l || ''),
          h('button', { class: 'copybtn', tabindex: '-1', onclick: () => copy(byId.get(b.id)?.x || '', 'code copied') }, 'copy'));
        paintCode(pre, b.l);
        break;
      }
      case 'img': {
        el.tabIndex = editable ? 0 : -1;
        const src = safeSrc(b.s);
        el.append(h('img', { src, alt: b.a || '', loading: 'lazy', decoding: 'async', draggable: 'false' }));
        if (editable) {
          el.append(h('div', { class: 'imgtools' },
            src && !src.startsWith('blob:') ? h('a', { href: src, target: '_blank', rel: 'noopener' }, 'open') : null,
            h('button', { onclick: () => removeBlock(b.id, 'next') }, 'remove')));
        }
        break;
      }
      case 'hr':
        el.tabIndex = editable ? 0 : -1;
        el.append(h('hr'));
        break;
      case 'raw': {
        const rv = h('div', { class: 'rawview prose', html: window.MD ? MD.render(b.x || '') : '', title: editable ? 'click to edit' : null });
        const pre = h('pre', { class: 'txt rawsrc', contenteditable: editable ? PLAIN : 'false', spellcheck: 'false', hidden: true });
        pre.textContent = b.x || '';
        if (editable) rv.addEventListener('click', () => { rv.hidden = true; pre.hidden = false; pre.focus(); });
        pre.addEventListener('blur', () => { rv.innerHTML = window.MD ? MD.render(preText(pre)) : ''; rv.hidden = false; pre.hidden = true; });
        el.append(rv, pre);
        break;
      }
      default:
        el.append(textEl(b));
    }
    return el;
  }
  function paintCode(pre, lang) {
    const L = hlName(lang);
    if (!L || document.activeElement === pre) return;
    loadHljs().then((hl) => {
      if (!hl || !hl.getLanguage(L) || document.activeElement === pre || !pre.isConnected) return;
      try { pre.innerHTML = hl.highlight(pre.textContent, { language: L, ignoreIllegals: true }).value; } catch {}
    });
  }
  function renumber() {
    let cnt = [];
    for (const b of blocks) {
      const n = b.n || 0;
      if (b.t === 'ol') {
        cnt.length = n + 1;
        cnt[n] = (cnt[n] || 0) + 1;
        const s = els.get(b.id)?.querySelector('.num');
        if (s) s.textContent = cnt[n] + '.';
      } else if (LISTY.has(b.t)) { cnt.length = n + 1; cnt[n] = 0; }
      else cnt = [];
    }
    root.classList.toggle('blank', blocks.length === 1 && blocks[0].t === 'p' && !blocks[0].x);
    if (typeof hint !== 'undefined' && hint) hint.hidden = blocks.some((x) => x.t === 'todo');
  }
  function place(el, afterId) {
    const a = afterId ? els.get(afterId) : null;
    if (a) a.after(el);
    else if (afterId === null || afterId === undefined) list.prepend(el);
    else list.append(el);
  }

  // a to-do page you can edit: important flag + drag to reorder (js/todo-tools.js)
  // A page of type "to-do list" holds tasks and nothing else. (An older plain note named *todo* gets the same
  // task tools without that limit.)
  const STRICT = doc.lang === 'todo';
  const TODO = editable && (STRICT || (isTodoSlug(S.slug) && DOC.isNoteLang(doc.lang)))
    ? attachTodoTools({ list, blocks, els, byId, idx, flushTimer: (id) => flushTimer(id), read, insertAfter, focusBlock, removeBlock, sendBlock, sendDel, prevId, renumber, changedSoon, place })
    : null;

  // To-do pages: a line at the top to add a task without hunting for the end of the list, and a hint
  // while the page has no tasks yet. "!! task" adds it as important.
  const quick = TODO ? h('input', { class: 'qadd', placeholder: 'Add a task', enterkeyhint: 'done', autocomplete: 'off', autocapitalize: 'sentences', 'aria-label': 'add a task' }) : null;
  const hint = TODO ? h('div', { class: 'todo-hint' }, 'A new to-do list. Add a task above, or type ', h('code', null, '[]'), ' in the note for a checklist. The flag marks a task important (it jumps to the top), and you can hold a task and drag it to reorder.') : null;
  if (TODO) {
    root.prepend(h('div', { class: 'qrow' }, h('span', { class: 'qbox', 'aria-hidden': 'true' }), quick), hint);
    quick.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); quick.blur(); return; }
      if (e.key === 'ArrowDown') { e.preventDefault(); TODO.selectFirst(); return; } // on to the tasks
      if (e.key !== 'Enter' || e.isComposing) return;
      e.preventDefault();
      quickAdd(quick.value);
      quick.value = '';
    });
  }
  // On a to-do page an empty task is not kept: empty it (or leave it empty) and, a few seconds later, it goes.
  // The wait means holding backspace only ever empties the task you are in, and gives you time to retype.
  const DROP_MS = 3000;
  const dropTimers = new Map();
  const emptyTask = (b) => b && b.t === 'todo' && !String(b.x || '').trim();
  function cancelDrop(id) { clearTimeout(dropTimers.get(id)); dropTimers.delete(id); }
  function scheduleDrop(id) {
    if (!TODO) return;
    cancelDrop(id);
    dropTimers.set(id, setTimeout(() => {
      dropTimers.delete(id);
      const b = byId.get(id);
      if (!b || b.t !== 'todo') return;
      read(b);
      if (!emptyTask(b)) return;
      const focused = !!els.get(id)?.contains(document.activeElement);
      flip(list, () => removeBlock(id, focused ? 'prev' : null));
    }, DROP_MS));
  }
  function quickAdd(raw) {
    let text = String(raw || '').trim();
    const imp = /^!!(\s|$)/.test(text);
    if (imp) text = text.replace(/^!!\s*/, '');
    if (!text) return;
    const b = { id: DOC.newId(), t: 'todo', c: false, n: 0, x: DOC.escInline(text), ...(imp ? { i: true } : {}) };
    // new tasks go to the top of the list; important ones stay above them
    const todos = blocks.filter((x) => x.t === 'todo');
    let after = null;
    if (!todos.length) { let i = blocks.length - 1; while (i >= 0 && blocks[i].t === 'p' && !blocks[i].x) i--; after = i >= 0 ? blocks[i].id : null; }
    else if (imp) after = prevId(todos[0].id);
    else {
      let ref = null;
      for (const x of todos) { if ((x.i && !(x.n > 0)) || (ref && x.n > 0)) ref = x; else break; }
      after = ref ? TODO.family(ref).at(-1).id : prevId(todos[0].id);
    }
    flip(list, () => insertAfter(b, after));
    changedSoon();
    els.get(b.id)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  for (const b of blocks) {
    const el = make(b);
    els.set(b.id, el);
    list.append(el);
  }
  // Always leave a line to type on at the end (after an image, divider or code block too).
  // It's local-only until you type in it, and dropped if someone else's text arrives first.
  function ensureTail() {
    if (!editable || STRICT) return;
    const last = blocks[blocks.length - 1];
    if (last && DOC.TEXTY.has(last.t)) return;
    const b = { id: DOC.newId(), t: 'p', x: '', _local: true };
    blocks.push(b);
    byId.set(b.id, b);
    const el = make(b);
    els.set(b.id, el);
    list.append(el);
  }
  ensureTail();
  renumber();
  if (TODO) for (const b of blocks.filter((x) => x.t === 'todo' && !String(x.x || '').trim())) removeBlock(b.id);
  if (TODO) for (const b of blocks) if (b.t === 'todo' && (b.n || 0) > 1) { b.n = 1; els.get(b.id)?.style.setProperty('--ind', 1); sendBlock(b, prevId(b.id)); } // one level of sub-tasks only

  // ---- local edits -> room
  function read(b) {
    const el = els.get(b.id);
    if (!el || !el.isConnected) return; // a line being swapped out (undo, remote edit) is not the truth any more
    if (b.t === 'code' || b.t === 'raw') b.x = preText(txtOf(el));
    else if (DOC.TEXTY.has(b.t)) b.x = toInline(txtOf(el)).replace(/\n$/, '');
  }
  function commit(id, now = false) {
    clearTimeout(timers.get(id));
    const run = () => {
      timers.delete(id);
      const b = byId.get(id);
      if (!b) return null;
      read(b);
      changedSoon();
      return sendBlock(b, prevId(id));
    };
    if (now) return run();
    timers.set(id, setTimeout(run, 200));
    return null;
  }
  const flushTimer = (id) => { if (timers.has(id)) commit(id, true); };

  function insertAfter(b, afterId, { send = true } = {}) {
    const i = afterId ? idx(afterId) : -1;
    blocks.splice(i + 1, 0, b);
    byId.set(b.id, b);
    const el = make(b);
    els.set(b.id, el);
    place(el, afterId ?? null);
    if (send) sendBlock(b, afterId);
    renumber();
    return el;
  }
  function removeBlock(id, focusTo = null) {
    const i = idx(id);
    if (i < 0) return;
    const neighbour = focusTo === 'next' ? blocks[i + 1] || blocks[i - 1] : blocks[i - 1] || blocks[i + 1];
    clearTimeout(timers.get(id));
    timers.delete(id);
    blocks.splice(i, 1);
    byId.delete(id);
    els.get(id)?.remove();
    els.delete(id);
    sendDel(id);
    if (!blocks.length) {
      if (!STRICT) {
        const p = { id: DOC.newId(), t: 'p', x: '' };
        insertAfter(p, null, { send: false });
        focusBlock(p.id, 0);
      }
    } else if (focusTo && neighbour) focusBlock(neighbour.id, focusTo === 'next' ? 0 : 'end');
    ensureTail();
    renumber();
    changedSoon();
  }
  function remake(b, caret = null) {
    const old = els.get(b.id);
    const el = make(b);
    els.set(b.id, el); // first: replacing a focused line fires focusout, which must not read the old one
    old.replaceWith(el);
    renumber();
    if (caret !== null) focusBlock(b.id, caret);
    return el;
  }
  function setType(b, t, caret = null) {
    if (STRICT && t !== 'todo') return;
    flushTimer(b.id);
    read(b);
    if (t === b.t) return;
    const wasCode = b.t === 'code' || b.t === 'raw';
    if (t === 'code') { b.x = wasCode ? b.x : DOC.unescInline(b.x || ''); b.l = b.l || ''; }
    else if (wasCode && DOC.TEXTY.has(t)) b.x = DOC.escInline(b.x || '');
    b.t = t;
    if (t === 'todo') b.c = !!b.c;
    else delete b.c;
    if (LISTY.has(t)) b.n = b.n || 0;
    else delete b.n;
    if (t !== 'code') delete b.l;
    remake(b, caret ?? 'end');
    sendBlock(b, prevId(b.id));
    changedSoon();
  }
  function indent(b, d) {
    const n = Math.max(0, Math.min(6, (b.n || 0) + d));
    if (n === (b.n || 0)) return;
    flushTimer(b.id);
    b.n = n;
    els.get(b.id).style.setProperty('--ind', n);
    renumber();
    sendBlock(b, prevId(b.id));
  }
  function focusBlock(id, where = 'end') {
    const el = els.get(id);
    const b = byId.get(id);
    if (!el || !b) return;
    if (b.t === 'img' || b.t === 'hr') { el.focus(); return; }
    let t = txtOf(el);
    if (b.t === 'raw') {
      el.querySelector('.rawview').hidden = true;
      t.hidden = false;
    }
    t.focus();
    setCaret(t, where === 'end' ? t.textContent.length : where === 'start' ? 0 : where);
  }

  // The block toolbar: change the current block, or add a new one.
  function tool(t) {
    if (!editable || STRICT) return;
    const cur = lastFocus && byId.get(lastFocus) ? byId.get(lastFocus) : blocks[blocks.length - 1];
    if (t === 'img') {
      pickAt = cur?.id || null;
      filePick.click();
      return;
    }
    if (t === 'hr') {
      const hr = { id: DOC.newId(), t: 'hr' };
      insertAfter(hr, cur?.id || null);
      const p = { id: DOC.newId(), t: 'p', x: '' };
      insertAfter(p, hr.id, { send: false });
      focusBlock(p.id, 0);
      return;
    }
    if (!cur || cur.t === 'img' || cur.t === 'hr') {
      const b = { id: DOC.newId(), t, x: '' };
      if (t === 'todo') b.c = false;
      if (LISTY.has(t)) b.n = 0;
      if (t === 'code') b.l = '';
      insertAfter(b, cur?.id || null);
      focusBlock(b.id, 0);
      return;
    }
    setType(cur, cur.t === t && t !== 'p' ? 'p' : t);
  }

  // Enter splits the block at the caret. In lists and checklists the new block continues the
  // list; on an empty item it ends the list.
  function onEnter(b, el, txt) {
    const text = txt.textContent.replace(/ /g, ' ');
    if (STRICT && b.t === 'todo' && !txt.textContent.trim()) { if (b.n) indent(b, -1); else removeBlock(b.id, 'prev'); return; } // an empty task: out of the sub-task level, or gone
    if (b.t === 'p') {
      const fence = text.match(/^```([\w+#.-]*)$/);
      if (fence) {
        b.x = '';
        b.l = fence[1];
        txt.textContent = '';
        setType(b, 'code', 0);
        return;
      }
      if (/^\s*(---|\*\*\*|___)\s*$/.test(text)) {
        txt.textContent = '';
        setType(b, 'hr');
        const p = { id: DOC.newId(), t: 'p', x: '' };
        insertAfter(p, b.id, { send: false });
        focusBlock(p.id, 0);
        return;
      }
    }
    if ((LISTY.has(b.t) || b.t === 'quote') && !text.trim()) {
      if (b.n) return indent(b, -1);
      return setType(b, 'p', 0);
    }
    flushTimer(b.id);
    const cont = LISTY.has(b.t) || b.t === 'quote' ? b.t : 'p';
    const nb = { id: DOC.newId(), t: cont, x: '' };
    if (cont === 'todo') nb.c = false;
    if (LISTY.has(cont)) nb.n = b.n || 0;
    if (text && atStart(txt)) {
      // caret at the very start: open a new empty block above
      insertAfter(nb, prevId(b.id));
      return;
    }
    const sel = getSelection();
    const r = sel.getRangeAt(0);
    r.deleteContents();
    const tail = document.createRange();
    tail.selectNodeContents(txt);
    tail.setStart(r.startContainer, r.startOffset);
    const tmp = document.createElement('div');
    tmp.append(tail.extractContents());
    nb.x = toInline(tmp).replace(/\n$/, '');
    read(b);
    txt.classList.toggle('is-empty', !txt.textContent);
    sendBlock(b, prevId(b.id));
    insertAfter(nb, b.id);
    focusBlock(nb.id, 0);
    changedSoon();
  }

  function onBackspace(b, el, txt) {
    if (STRICT && b.t === 'todo') {
      if (b.n) return indent(b, -1);
      if (!String(txt.textContent).trim()) return removeBlock(b.id, 'prev');
      const above = prevOf(b.id);
      if (above?.t === 'todo') mergeInto(above, b);
      return;
    }
    if (b.t !== 'p') {
      if (LISTY.has(b.t) && b.n) return indent(b, -1);
      return setType(b, 'p', 0);
    }
    const prev = prevOf(b.id);
    if (!prev) return;
    if (prev.t === 'img' || prev.t === 'hr') { removeBlock(prev.id); focusBlock(b.id, 0); return; }
    if (prev.t === 'code' || prev.t === 'raw') {
      if (!txt.textContent) removeBlock(b.id);
      focusBlock(prev.id, 'end');
      return;
    }
    mergeInto(prev, b);
  }
  function onDelete(b) {
    const next = nextOf(b.id);
    if (!next) return;
    if (next.t === 'img' || next.t === 'hr') { removeBlock(next.id); focusBlock(b.id, 'end'); return; }
    if (!DOC.TEXTY.has(next.t)) return;
    mergeInto(b, next);
  }
  // append block `b`'s text to `into` and drop `b`
  function mergeInto(into, b) {
    flushTimer(into.id);
    flushTimer(b.id);
    const t1 = txtOf(els.get(into.id));
    const t2 = txtOf(els.get(b.id));
    const off = t1.textContent.length;
    if (t1.lastChild?.nodeName === 'BR') t1.lastChild.remove();
    while (t2.firstChild) t1.append(t2.firstChild);
    t1.normalize();
    read(into);
    t1.classList.toggle('is-empty', !t1.textContent);
    sendBlock(into, prevId(into.id));
    removeBlock(b.id);
    t1.focus();
    setCaret(t1, off);
  }

  // "# ", "- ", "1. ", "[] ", "> " at the start of a block turn it into that block type
  const SHORT = { '#': 'h1', '##': 'h2', '###': 'h3', '-': 'li', '*': 'li', '+': 'li', '1.': 'ol', '[]': 'todo', '[ ]': 'todo', '-[]': 'todo', '- []': 'todo', '[x]': 'todo', '>': 'quote' };
  function shortcut(b, txt) {
    if (b.t !== 'p' && !(b.t === 'li' && /^\[[ x]?\]$/.test(txt.textContent))) return false;
    const sel = getSelection();
    if (!sel.rangeCount || !sel.isCollapsed) return false;
    const off = caretOffset(txt);
    const before = txt.textContent.slice(0, off).replace(/ /g, ' ');
    const t = SHORT[before];
    if (!t || (b.t === 'li' && t !== 'todo')) return false;
    const r = document.createRange();
    r.setStart(txt, 0);
    r.setEnd(sel.anchorNode, sel.anchorOffset);
    r.deleteContents();
    if (t === 'todo') b.c = before === '[x]';
    setType(b, t, 0);
    return true;
  }

  function codeKeys(e, b, el, pre) {
    const mod = e.ctrlKey || e.metaKey;
    if (e.key === 'Enter' && !mod && !e.shiftKey) {
      e.preventDefault();
      const t = preText(pre);
      if (b.t === 'code' && atEnd(pre) && t.endsWith('\n')) {
        // Enter on an empty last line leaves the code block
        pre.textContent = t.replace(/\n$/, '');
        commit(b.id, true);
        const p = { id: DOC.newId(), t: 'p', x: '' };
        insertAfter(p, b.id, { send: false });
        focusBlock(p.id, 0);
        return;
      }
      const line = t.slice(0, caretOffset(pre)).split('\n').pop();
      document.execCommand('insertText', false, '\n' + (line.match(/^[ \t]*/)?.[0] || ''));
      return;
    }
    if (e.key === 'Tab') { e.preventDefault(); document.execCommand('insertText', false, '  '); return; }
    if (e.key === 'Escape' || (e.key === 'ArrowDown' && atEnd(pre)) || (e.key === 'ArrowRight' && atEnd(pre))) {
      e.preventDefault();
      const next = nextOf(b.id);
      if (next) focusBlock(next.id, 0);
      else { const p = { id: DOC.newId(), t: 'p', x: '' }; insertAfter(p, b.id, { send: false }); focusBlock(p.id, 0); }
      return;
    }
    if ((e.key === 'ArrowUp' || e.key === 'ArrowLeft') && atStart(pre)) {
      const prev = prevOf(b.id);
      if (prev) { e.preventDefault(); focusBlock(prev.id, 'end'); }
      return;
    }
    if (e.key === 'Backspace' && atStart(pre) && !preText(pre)) { e.preventDefault(); setType(b, 'p', 0); }
  }

  if (editable) {
    list.addEventListener('input', (e) => {
      const el = e.target.closest('.blk');
      if (!el) return;
      const t = e.target.closest('.txt');
      if (t) t.classList.toggle('is-empty', !t.textContent);
      commit(el.dataset.id);
      // a to-do task emptied by deleting: it goes a few seconds later (typing again keeps it)
      const eb = byId.get(el.dataset.id);
      if (TODO && eb?.t === 'todo' && t) {
        if (t.textContent.trim()) cancelDrop(eb.id);
        else if (/^delete/.test(e.inputType || '')) scheduleDrop(eb.id);
      }
    });
    list.addEventListener('change', (e) => {
      if (e.target.type !== 'checkbox') return;
      const el = e.target.closest('.blk');
      const b = byId.get(el?.dataset.id);
      if (!b) return;
      flushTimer(b.id);
      b.c = e.target.checked;
      el.classList.toggle('done', b.c);
      if (b.c) { e.target.classList.add('pop'); setTimeout(() => e.target.classList.remove('pop'), 400); }
      sendBlock(b, prevId(b.id));
      if (TODO && b.t === 'todo') TODO.syncChecks(b); // main task <-> its sub-tasks
      changedSoon();
    });
    list.addEventListener('beforeinput', (e) => {
      if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') { e.preventDefault(); undoRedo(e.inputType === 'historyRedo'); }
    });
    list.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'v') plainNext = true;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && /^[zy]$/i.test(e.key)) {
        e.preventDefault();
        undoRedo(e.key.toLowerCase() === 'y' || e.shiftKey);
        return;
      }
      const el = e.target.closest('.blk');
      const b = el && byId.get(el.dataset.id);
      if (!b) return;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (TODO && b.t === 'todo' && e.key === 'Escape' && !mod && !e.altKey && !TERM.isOpen()) { e.preventDefault(); TODO.select(b.id); return; } // back to the highlight
      if (TODO && b.t === 'todo' && e.altKey && !mod) {
        const flag = e.shiftKey && k === 'f';
        if (flag || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          const off = caretOffset(txtOf(els.get(b.id)));
          if (flag) TODO.toggleImportant(b);
          else TODO.moveBy(b, e.key === 'ArrowUp' ? -1 : 1);
          focusBlock(b.id, off);
          return;
        }
      }
      if (mod && k === 's') { e.preventDefault(); flushAll(); LIVE.save(); return; }
      // ctrl+a on an already-selected line selects the whole note (see note-select.js)
      if (mod && k === 'a' && MS?.selectAllFrom(e.target.closest('.txt'))) { e.preventDefault(); return; }
      if (b.t === 'img' || b.t === 'hr') {
        if (e.target !== el) return;
        if (e.key === 'Backspace' || e.key === 'Delete') { e.preventDefault(); removeBlock(b.id, e.key === 'Delete' ? 'next' : 'prev'); }
        else if (e.key === 'Enter') { e.preventDefault(); const p = { id: DOC.newId(), t: 'p', x: '' }; insertAfter(p, b.id, { send: false }); focusBlock(p.id, 0); }
        else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') { const p = prevOf(b.id); if (p) { e.preventDefault(); focusBlock(p.id, 'end'); } }
        else if (e.key === 'ArrowDown' || e.key === 'ArrowRight') { const n = nextOf(b.id); if (n) { e.preventDefault(); focusBlock(n.id, 0); } }
        return;
      }
      const txt = e.target.closest('.txt');
      if (!txt) return;
      if (b.t === 'code' || b.t === 'raw') return codeKeys(e, b, el, txt);
      if (mod && !e.shiftKey && !e.altKey && (k === 'b' || k === 'i' || k === 'u')) { e.preventDefault(); fmt({ b: 'bold', i: 'italic', u: 'underline' }[k]); return; }
      if (mod && e.shiftKey && k === 'x') { e.preventDefault(); fmt('strikeThrough'); return; }
      if (mod && e.key === 'Enter' && b.t === 'todo') {
        e.preventDefault();
        const cb = el.querySelector('input');
        cb.checked = !cb.checked;
        cb.dispatchEvent(new Event('change', { bubbles: true }));
        return;
      }
      if (e.key === 'Enter' && (!e.shiftKey || !['p', 'quote'].includes(b.t))) { e.preventDefault(); onEnter(b, el, txt); return; }
      if (TODO && b.t === 'todo' && e.key === 'Backspace' && e.repeat && atStart(txt)) { e.preventDefault(); return; } // holding backspace stops at this task
      if (e.key === 'Backspace' && atStart(txt)) { e.preventDefault(); onBackspace(b, el, txt); return; }
      if (e.key === 'Delete' && atEnd(txt)) { e.preventDefault(); onDelete(b); return; }
      if (e.key === 'Tab') {
        e.preventDefault();
        if (TODO && b.t === 'todo') TODO.tab(b, e.shiftKey);
        else if (LISTY.has(b.t)) indent(b, e.shiftKey ? -1 : 1);
        else if (!e.shiftKey) document.execCommand('insertText', false, '  ');
        return;
      }
      if (e.key === ' ' && !mod && shortcut(b, txt)) { e.preventDefault(); return; }
      if (e.shiftKey && !mod && /^Arrow(Up|Down|Left|Right)$/.test(e.key)) {
        // past the edge of this line the selection carries on into the next ones
        const fwd = e.key === 'ArrowDown' || e.key === 'ArrowRight';
        if (MS?.extendAcross(txt, fwd, e.key.endsWith('Up') || e.key.endsWith('Down') ? 'line' : 'character')) e.preventDefault();
        return;
      }
      if (e.key === 'ArrowUp' && onFirstLine(txt)) { const p = prevOf(b.id); if (p) { e.preventDefault(); focusBlock(p.id, 'end'); } return; }
      if (e.key === 'ArrowDown' && onLastLine(txt)) { const n = nextOf(b.id); if (n) { e.preventDefault(); focusBlock(n.id, 0); } return; }
      if (e.key === 'ArrowLeft' && atStart(txt)) { const p = prevOf(b.id); if (p) { e.preventDefault(); focusBlock(p.id, 'end'); } return; }
      if (e.key === 'ArrowRight' && atEnd(txt)) { const n = nextOf(b.id); if (n) { e.preventDefault(); focusBlock(n.id, 0); } }
    });
    list.addEventListener('focusin', (e) => {
      const el = e.target.closest('.blk');
      if (!el) return;
      lastFocus = el.dataset.id;
      LIVE.cursor({ b: lastFocus });
    });
    list.addEventListener('focusout', (e) => {
      const el = e.target.closest('.blk');
      const b = el && byId.get(el.dataset.id);
      if (b?.t === 'code') { flushTimer(b.id); setTimeout(() => paintCode(txtOf(el), b.l), 0); }
      else if (b) linkify(b.id); // links typed on this line become clickable once you leave it
      if (TODO && b?.t === 'todo') setTimeout(() => { read(b); if (emptyTask(b) && !els.get(b.id)?.contains(document.activeElement)) scheduleDrop(b.id); }, 0);
      if (!list.contains(e.relatedTarget)) setTimeout(() => { if (!list.contains(document.activeElement)) LIVE.cursor(null); }, 0);
    });
    list.addEventListener('paste', (e) => {
      const el = e.target.closest('.blk');
      const b = el && byId.get(el.dataset.id);
      const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
      if (files.length) {
        e.preventDefault();
        insertImages(files, b ? insertionPoint(b) : blocks[blocks.length - 1]?.id || null);
        return;
      }
      // copied from edgebin: blocks come back exactly as they were (types, checkboxes, links, images)
      const own = !plainNext && b && b.t !== 'code' && b.t !== 'raw' ? readClipboard(e.clipboardData) : null;
      if (own) {
        e.preventDefault();
        if (own.inline && DOC.TEXTY.has(b.t)) return pasteInline(b, own.blocks[0].x);
        return pasteBlocks('', b, own.blocks);
      }
      const text = (e.clipboardData?.getData('text/plain') || '').replace(/\r\n?/g, '\n');
      const html = plainNext ? '' : e.clipboardData?.getData('text/html') || '';
      plainNext = false;
      if (!b || (!text && !html)) return;
      e.preventDefault();
      // formatted copy (web page, Docs, Notion…) keeps its look: see html-paste.js
      const rich = html && DOC.TEXTY.has(b.t) && !looksLikeCode(html) ? htmlToBlocks(html) : null;
      if (rich?.length === 1 && rich[0].t === 'p' && !rich[0].x.includes('\n')) return pasteInline(b, rich[0].x);
      if (b.t === 'code' || b.t === 'raw' || (!rich?.length && !text.includes('\n'))) {
        document.execCommand('insertText', false, text);
        if (URL_RE.test(text) && DOC.TEXTY.has(b.t)) linkify(b.id); // pasted links are clickable at once
        return;
      }
      pasteBlocks(text, b, rich?.length ? rich : null);
    });
    list.addEventListener('contextmenu', (e) => {
      const sel = getSelection();
      const txt = e.target.closest('.txt');
      const blk = e.target.closest('.blk');
      // no text selected: right-click turns the line into a checklist, heading, list…
      if (!STRICT && blk && (!txt || sel.isCollapsed || !txt.contains(sel.anchorNode))) {
        if (txt?.matches('pre')) return;
        e.preventDefault();
        lastFocus = blk.dataset.id;
        const cur = byId.get(lastFocus)?.t;
        showCtx(e.clientX, e.clientY, [
          ...NOTE_TOOLS.filter(([t]) => t !== 'img' && t !== 'hr').map(([t, label]) => [label, { todo: '[] ', li: '- ', ol: '1. ', h1: '# ', h2: '## ', h3: '### ', quote: '> ', code: '```' }[t] || '', () => tool(t), cur === t]),
          '-',
          ['Image…', '', () => tool('img')],
          ['Divider', '', () => tool('hr')],
        ]);
        return;
      }
      if (!txt || txt.matches('pre') || sel.isCollapsed || !txt.contains(sel.anchorNode)) return;
      e.preventDefault();
      const on = (c) => { try { return document.queryCommandState(c); } catch { return false; } };
      showCtx(e.clientX, e.clientY, [
        ['Bold', 'ctrl+b', () => fmt('bold'), on('bold')],
        ['Italic', 'ctrl+i', () => fmt('italic'), on('italic')],
        ['Underline', 'ctrl+u', () => fmt('underline'), on('underline')],
        ['Strikethrough', 'ctrl+shift+x', () => fmt('strikeThrough'), on('strikeThrough')],
        ['Code', '', () => wrapSel('code')],
        ['Highlight', '', () => wrapSel('mark')],
        '-',
        ['Clear formatting', '', () => { fmt('removeFormat'); unwrapAll(txt, 'code, mark'); }],
        '-',
        ['Copy', 'ctrl+c', () => document.execCommand('copy')],
      ]);
    });
    list.addEventListener('dragover', (e) => { if (e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); list.classList.add('drag'); } });
    list.addEventListener('dragleave', (e) => { if (!list.contains(e.relatedTarget)) list.classList.remove('drag'); });
    list.addEventListener('drop', (e) => {
      list.classList.remove('drag');
      const files = [...(e.dataTransfer?.files || [])].filter((f) => f.type.startsWith('image/'));
      if (!files.length) return;
      e.preventDefault();
      e.stopPropagation();
      const el = e.target.closest('.blk');
      let at = el ? el.dataset.id : blocks[blocks.length - 1]?.id || null;
      if (el && e.clientY < el.getBoundingClientRect().top + el.offsetHeight / 2) at = prevId(el.dataset.id);
      insertImages(files, at);
    });
  }
  // Links: when reading, a click follows them. While editing, a plain click puts the caret in the
  // link text and offers "Open link" / "Copy link" (works on phones); ctrl/cmd+click opens straight away.
  const openLink = (a) => {
    const href = a.getAttribute('href') || '';
    if (a.classList.contains('wiki') || (href.startsWith('/') && !href.startsWith('//') && !href.startsWith('/i/') && !href.startsWith('/raw/'))) {
      go(decodeURIComponent(href.slice(1)) || 'index');
    } else window.open(href, '_blank', 'noopener');
  };
  list.addEventListener('click', (e) => {
    const a = e.target.closest('a');
    if (!a || !list.contains(a) || a.closest('.imgtools')) return;
    const href = a.getAttribute('href') || '';
    const internal = a.classList.contains('wiki') || (href.startsWith('/') && !href.startsWith('//') && !href.startsWith('/i/') && !href.startsWith('/raw/'));
    if (editable && a.closest('.txt') && !(e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      if (!getSelection().isCollapsed) return; // selecting text in the link, not clicking it
      const r = a.getBoundingClientRect();
      const full = internal ? '/' + decodeURIComponent(href.replace(/^\//, '')) : href;
      showCtx(Math.min(r.left, innerWidth - 220), r.bottom + 4, [
        ['Open link', 'ctrl+click', () => openLink(a)],
        ['Copy link', '', () => copy(internal ? location.origin + full : href, 'link copied')],
      ]);
      return;
    }
    if (internal || editable) {
      e.preventDefault();
      openLink(a);
    }
  });

  // Bare http(s) links in a line become real links (the stored text stays the same; only the
  // line's HTML is redrawn, keeping the caret where it was).
  function linkify(id) {
    const b = byId.get(id);
    const el = els.get(id);
    if (!b || !el || !DOC.TEXTY.has(b.t)) return;
    if (!el.isConnected) return;
    const t = txtOf(el);
    read(b);
    if (!URL_RE.test(b.x)) return;
    const html = inlineHtml(b.x);
    const tmp = document.createElement('div');
    tmp.innerHTML = html;
    if (tmp.querySelectorAll('a').length === t.querySelectorAll('a').length) return; // nothing new
    const focused = t.contains(getSelection().anchorNode);
    const off = focused ? caretOffset(t) : 0;
    t.innerHTML = html;
    if (focused) setCaret(t, off);
    showPeersHere();
  }

  // where pasted/dropped images go: split the block at the caret when it's mid-text
  function insertionPoint(b) {
    if (!DOC.TEXTY.has(b.t)) return b.id;
    const txt = txtOf(els.get(b.id));
    if (!txt.textContent.trim()) return prevId(b.id); // goes above the empty line you're on
    if (!txt.contains(getSelection().anchorNode) || atEnd(txt)) return b.id;
    if (atStart(txt)) return prevId(b.id);
    const cont = LISTY.has(b.t) || b.t === 'quote' ? b.t : 'p';
    const sel = getSelection();
    const r = sel.getRangeAt(0);
    r.deleteContents();
    const tail = document.createRange();
    tail.selectNodeContents(txt);
    tail.setStart(r.startContainer, r.startOffset);
    const tmp = document.createElement('div');
    tmp.append(tail.extractContents());
    const nb = { id: DOC.newId(), t: cont, x: toInline(tmp).replace(/\n$/, '') };
    if (cont === 'todo') nb.c = false;
    if (LISTY.has(cont)) nb.n = b.n || 0;
    flushTimer(b.id);
    read(b);
    sendBlock(b, prevId(b.id));
    insertAfter(nb, b.id);
    return b.id;
  }

  // Images appear right where they were pasted, at once (local preview), and are shared with
  // everyone as soon as the upload finishes.
  function insertImages(files, at) {
    if (STRICT) { toast('a to-do list holds tasks only, no images', 'err'); return; }
    if (!canUpload()) { TERM.open(); TERM.print('upload: login required', 'err'); return; }
    let last = at;
    for (const f of files) {
      if (!f.type.startsWith('image/')) { toast(`${f.name}: not an image`, 'err'); continue; }
      if (f.size > uploadCap() * 1048576) { toast(`${f.name}: larger than ${uploadCap()} MB`, 'err'); continue; }
      const name = f.name && f.name !== 'image.png' ? f.name : `paste-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}.png`;
      const b = { id: DOC.newId(), t: 'img', s: URL.createObjectURL(f), a: name.replace(/\.[a-z0-9]+$/i, ''), _up: true };
      insertAfter(b, last, { send: false });
      last = b.id;
      uploadImage(f, name).then((r) => {
        const cur = byId.get(b.id);
        if (!cur) return;
        URL.revokeObjectURL(cur.s);
        cur.s = r.path;
        delete cur._up;
        remake(cur);
        sendBlock(cur, prevId(cur.id));
        changedSoon();
        toast(`added ${name} · ${fmtSize(r.size)}`, 'ok');
      }).catch((err) => {
        if (byId.has(b.id)) removeBlock(b.id);
        toast(`upload failed: ${err.message}`, 'err');
      });
    }
    if (last === at) return;
    const next = nextOf(last);
    if (next && DOC.TEXTY.has(next.t)) focusBlock(next.id, 0);
    else {
      const p = { id: DOC.newId(), t: 'p', x: '' };
      insertAfter(p, last, { send: false });
      focusBlock(p.id, 0);
    }
  }

  // Multi-line paste: code becomes a highlighted code block (or the whole page, if it's
  // empty); anything else is read as markdown, so pasted checklists stay checklists.
  async function pasteBlocks(text, b, rich = null) {
    if (STRICT) { // a to-do list: every pasted line is a task
      const nbs = rich ? DOC.toTodoBlocks(rich) : text.split('\n').flatMap((l) => (l.trim() ? DOC.toTodoBlocks(DOC.parseNote(l)) : []));
      if (!nbs.length) return;
      flushTimer(b.id);
      read(b);
      const replace = b.t === 'todo' && !String(b.x || '').trim();
      let at = replace ? prevId(b.id) : b.id;
      for (const nb of nbs) { insertAfter(nb, at); at = nb.id; }
      if (replace && byId.has(b.id)) removeBlock(b.id);
      focusBlock(at, 'end');
      changedSoon();
      return;
    }
    const empty = blocks.every((x) => x.t === 'p' && !x.x);
    const lang = rich ? null : await detectLang(text, 10);
    const code = lang && lang !== 'text' && lang !== 'markdown';
    const nbs = code ? [{ id: DOC.newId(), t: 'code', l: lang, x: text.replace(/\n$/, '') }] : rich || DOC.parseNote(text);
    if (!nbs.length) return;
    flushTimer(b.id);
    read(b);
    const replace = b.t === 'p' && !b.x;
    let at = replace ? prevId(b.id) : insertionPoint(b);
    for (const nb of nbs) {
      insertAfter(nb, at);
      at = nb.id;
    }
    if (replace && byId.has(b.id)) removeBlock(b.id);
    if (code && empty) {
      toast(`looks like ${langLabel(lang)}, so this page is now ${langLabel(lang)}`, 'ok');
      LIVE.setLang(lang);
      return;
    }
    if (code) toast(`pasted as ${langLabel(lang)} code`);
    // the caret goes after the paste; a table, image or code block at the end isn't opened for editing
    ensureTail();
    const lastB = byId.get(at);
    const after = !code && lastB && !DOC.TEXTY.has(lastB.t) ? nextOf(at) : null;
    if (after) focusBlock(after.id, 0);
    else focusBlock(at, 'end');
    changedSoon();
  }

  // one formatted line (a bold phrase, a link…) goes in at the caret, formatting kept
  function pasteInline(b, x) {
    const txt = txtOf(els.get(b.id));
    const sel = getSelection();
    if (!txt || !sel.rangeCount || !txt.contains(sel.anchorNode)) return;
    const r = sel.getRangeAt(0);
    r.deleteContents();
    const tpl = document.createElement('template');
    tpl.innerHTML = inlineHtml(x);
    const last = tpl.content.lastChild;
    r.insertNode(tpl.content);
    if (last) { r.setStartAfter(last); r.collapse(true); sel.removeAllRanges(); sel.addRange(r); }
    txt.classList.toggle('is-empty', !txt.textContent);
    commit(b.id);
    moveCaret();
  }

  function flushAll() {
    return [...timers.keys()].map((id) => commit(id, true)).filter(Boolean);
  }

  // ---- remote edits
  function remote(m) {
    const structural = m.t === 'bdel' || !byId.has(m.b?.id);
    if (structural) flip(list, () => remoteApply(m));
    else remoteApply(m);
    // a quick coloured flash + name on the line someone else just changed
    if (m.t === 'bset' && m.cid) {
      const el = els.get(m.b.id);
      const who = LIVE.st.peers.find((p) => p.cid === m.cid);
      if (el && !el.contains(document.activeElement)) {
        el.style.setProperty('--pc', who?.color || '#9aa0a6');
        el.dataset.by = who?.name || (m.cid === 'todo' ? 'to-do' : m.cid === 'api' ? 'api' : 'someone');
        el.classList.remove('rflash');
        void el.offsetWidth;
        el.classList.add('rflash');
        setTimeout(() => el.classList.remove('rflash'), 2200);
      }
    }
  }
  function remoteApply(m) {
    hist.remote(m);
    if (m.t === 'bdel') {
      const el = els.get(m.id);
      const hadFocus = el?.contains(document.activeElement);
      const i = idx(m.id);
      if (i < 0) return;
      const neighbour = blocks[i - 1] || blocks[i + 1];
      clearTimeout(timers.get(m.id));
      timers.delete(m.id);
      blocks.splice(i, 1);
      byId.delete(m.id);
      el?.remove();
      els.delete(m.id);
      if (hadFocus && neighbour) focusBlock(neighbour.id, 'end');
      ensureTail();
      renumber();
      showPeersHere();
      return;
    }
    const nb = m.b;
    const cur = byId.get(nb.id);
    if (!cur) {
      for (const b of blocks.filter((x) => x._local && !x.x && !timers.has(x.id))) {
        if (els.get(b.id)?.contains(document.activeElement)) continue;
        blocks.splice(idx(b.id), 1);
        byId.delete(b.id);
        els.get(b.id)?.remove();
        els.delete(b.id);
      }
      const a = m.after ? idx(m.after) : -1;
      if (m.after && a < 0) blocks.push(nb);
      else blocks.splice(a + 1, 0, nb);
      byId.set(nb.id, nb);
      const el = make(nb);
      els.set(nb.id, el);
      if (m.after && a < 0) list.append(el);
      else place(el, m.after || null);
      ensureTail();
      renumber();
      showPeersHere();
      return;
    }
    const el = els.get(nb.id);
    const focused = el && el.contains(document.activeElement);
    if (focused && timers.has(nb.id)) return; // you're typing here; your version is about to win
    const sameShape = cur.t === nb.t && DOC.TEXTY.has(nb.t);
    for (const k of Object.keys(cur)) delete cur[k];
    Object.assign(cur, nb);
    if (focused && sameShape) {
      const t = txtOf(el);
      const off = caretOffset(t);
      t.innerHTML = inlineHtml(cur.x);
      t.classList.toggle('is-empty', !t.textContent);
      setCaret(t, off);
      el.classList.toggle('done', !!cur.c);
      el.classList.toggle('imp', !!cur.i);
      const cb = el.querySelector('input[type=checkbox]');
      if (cb) cb.checked = !!cur.c;
      el.style.setProperty('--ind', cur.n || 0);
    } else if (focused && (cur.t === 'code' || cur.t === 'raw')) {
      const t = txtOf(el);
      const off = caretOffset(t);
      t.textContent = cur.x || '';
      setCaret(t, off);
    } else remake(cur);
    ensureTail();
    renumber();
    showPeersHere();
  }

  // ---- undo / redo: put the lines back the way a snapshot has them, sending only what differs
  function undoRedo(isRedo) {
    if (!editable) return;
    MS?.exit();
    flushAll(); // typing not yet sent becomes its own step first
    const sel = getSelection();
    const curId = sel.anchorNode && list.contains(sel.anchorNode) ? sel.anchorNode.parentElement?.closest('.blk')?.dataset.id : null;
    let first = null;
    const ok = (isRedo ? hist.redo : hist.undo)((target) => {
      const want = new Set(target.map((b) => b.id));
      for (const b of [...blocks]) {
        if (want.has(b.id) || (b._local && !b.x)) continue;
        if (first === null) first = prevId(b.id) || '';
        removeBlock(b.id);
      }
      let prev = null;
      for (const tb of target) {
        const cur = byId.get(tb.id);
        let p = cur ? prevId(cur.id) : null;
        while (p && byId.get(p)?._local && !byId.get(p).x) p = prevId(p);
        if (!cur) {
          insertAfter({ ...tb }, prev);
          first ||= tb.id;
        } else if (p !== prev) {
          removeBlock(cur.id);
          insertAfter({ ...tb }, prev);
          first ||= tb.id;
        } else if (!sameBlock(cur, tb)) {
          for (const k of Object.keys(cur)) delete cur[k];
          Object.assign(cur, { ...tb });
          remake(cur);
          sendBlock(cur, prev);
          first ||= tb.id;
        }
        prev = tb.id;
      }
    });
    if (!ok) return toast(isRedo ? 'nothing to redo' : 'nothing to undo');
    ensureTail();
    renumber();
    changedSoon();
    showPeersHere();
    const go2 = (first && byId.has(first) && first) || (curId && byId.has(curId) && curId) || blocks[blocks.length - 1]?.id;
    if (go2) focusBlock(go2, 'end');
  }

  function showPeersHere() {
    moveCaret(); // remote edits can move your line
    list.querySelectorAll('.peer-tag').forEach((n) => n.remove());
    list.querySelectorAll('.blk.peered').forEach((n) => { n.classList.remove('peered'); n.style.removeProperty('--pc'); });
    for (const p of LIVE.st.peers) {
      if (p.cid === LIVE.st.me?.cid || !p.cur?.b) continue;
      const el = els.get(p.cur.b);
      if (!el) continue;
      el.classList.add('peered');
      el.style.setProperty('--pc', p.color);
      el.append(h('span', { class: 'peer-tag', style: `--pc:${p.color}` }, p.name));
    }
  }

  function saveSel() {
    const a = document.activeElement;
    const el = a && list.contains(a) ? a.closest('.blk') : null;
    if (!el) return null;
    const t = txtOf(el);
    return { id: el.dataset.id, off: t && t.contains(a) ? caretOffset(t) : 0 };
  }
  function restoreSel(s) {
    if (s && els.has(s.id) && editable) focusBlock(s.id, s.off);
  }
  function focus() {
    const b = (lastFocus && byId.get(lastFocus)) || blocks[blocks.length - 1];
    if (b) focusBlock(b.id, 'end');
  }
  function insertFiles(files) {
    const at = pickAt !== null ? pickAt : lastFocus && byId.get(lastFocus) ? insertionPoint(byId.get(lastFocus)) : blocks[blocks.length - 1]?.id || null;
    pickAt = null;
    insertImages(files, at);
  }

  // selecting across lines (drag, shift+arrows, shift+click, or ctrl+a twice)
  const MS = editable ? attachMultiSelect({ list, byId, txtOf, removeBlock, mergeInto, commit, focusBlock }) : null;

  // copy and cut keep everything: block types, checkboxes, indents, code language, links, images
  function onCopy(e, cut) {
    const sel = getSelection();
    if (!sel.rangeCount || sel.isCollapsed || !root.isConnected) return;
    const range = sel.getRangeAt(0);
    if (!list.contains(range.commonAncestorContainer)) return;
    const n = range.startContainer;
    const inPre = (n.nodeType === 1 ? n : n.parentElement)?.closest('pre.txt');
    if (inPre && inPre.contains(range.endContainer)) return; // inside one code block: plain text is right
    const picked = selectedBlocks(list, byId, txtOf, range);
    if (!writeClipboard(e.clipboardData, picked, sel.toString())) return;
    e.preventDefault();
    if (!cut || !editable) return;
    if (MS?.isActive()) MS.deleteSelection();
    else document.execCommand('delete');
  }
  document.addEventListener('copy', (e) => onCopy(e, false));
  document.addEventListener('cut', (e) => onCopy(e, true));

  return {
    kind: 'note', el: root, editable, remote, showPeers: showPeersHere,
    undo: () => undoRedo(false), redo: () => undoRedo(true), saveSel, restoreSel, focus, insertFiles, flushAll,
    destroy: () => { flushAll(); },
    hasPending: () => timers.size > 0,
  };
}

// Formatting the selection (right-click menu and ctrl+b / i / u / shift+x).
export function fmt(cmd) {
  document.execCommand('styleWithCSS', false, false);
  document.execCommand(cmd, false, null);
}
export function wrapSel(tag) {
  const sel = getSelection();
  if (!sel.rangeCount || sel.isCollapsed) return;
  const r = sel.getRangeAt(0);
  const base = r.commonAncestorContainer.nodeType === 1 ? r.commonAncestorContainer : r.commonAncestorContainer.parentElement;
  const txt = base.closest('.txt');
  if (!txt) return;
  const inside = base.closest(tag);
  if (inside && txt.contains(inside)) inside.replaceWith(...inside.childNodes);
  else {
    const w = document.createElement(tag);
    const frag = r.extractContents();
    if (tag === 'code') w.textContent = frag.textContent;
    else w.append(frag);
    r.insertNode(w);
    const nr = document.createRange();
    nr.selectNodeContents(w);
    sel.removeAllRanges();
    sel.addRange(nr);
  }
  txt.dispatchEvent(new Event('input', { bubbles: true }));
}
// unwrap the matching elements that touch the selection
export function unwrapAll(root, sel) {
  const s = getSelection();
  root.querySelectorAll(sel).forEach((n) => { if (s.containsNode(n, true)) n.replaceWith(...n.childNodes); });
  root.dispatchEvent(new Event('input', { bubbles: true }));
}

shortcut('Notes', 'enter', 'New line (a new item inside a list)');
shortcut('Notes', 'ctrl+enter', 'Tick or untick a checklist item');
shortcut('Notes', 'tab / shift+tab', 'Indent / outdent a list item');
shortcut('Notes', 'ctrl+b / ctrl+i / ctrl+u', 'Bold / italic / underline the selection');
shortcut('Notes', 'ctrl+shift+x', 'Strikethrough the selection');
shortcut('Notes', 'ctrl+a', 'Press twice to select the whole note');
shortcut('Notes', 'shift+arrows', 'Select across lines; copy, cut, delete or type over them');
shortcut('Notes', '- / 1. / [] / # / > / ``` / ---', 'At the start of a line: bullet, numbered list, checklist, heading, quote, code block, divider');
shortcut('Notes', 'right-click', 'On selected text: bold, italic, code…  On an empty spot: turn the line into a checklist, heading…');
