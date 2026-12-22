// The code editor: textarea over a highlighted <pre>, auto-growing, line numbers, peer line markers, OT local ops and remote ops.
import { moveCaret } from './smoothcaret.js';
import * as DOC from '../doc.js';
import { $, S, h, toast } from './core.js';
import { detectLang, hlName, langLabel, loadHljs, splitHtmlLines } from './lang.js';
import { insertText } from './caret.js';
import { top } from './layout.js';
import { LIVE, changedSoon, movePeers } from './live.js';
import { applyHash, showPeers } from './render.js';
import { openPreview } from './popups.js';
import { uploadFiles } from './images.js';
import { clampOps, codeHistory } from './undo.js';

export function mountCode(doc, editable) {
  const ta = h('textarea', { spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off', autocorrect: 'off', 'aria-label': 'code editor', readonly: !editable, wrap: S.wrap ? 'soft' : 'off' });
  ta.value = doc.text || '';
  const code = h('code');
  const hl = h('pre', { class: 'chl', 'aria-hidden': 'true' }, code);
  const gutter = h('pre', { class: 'gutter', title: 'click a line number to link to it' });
  const nums = h('span');
  const lit = h('span', { class: 'lit', hidden: true }); // the number of the line you are on, brighter
  gutter.append(nums, lit);
  const marks = h('div', { class: 'pmarks' });
  const inner = h('div', { class: 'cedin' }, hl, ta);
  const box = h('div', { class: 'ced' + (S.wrap ? ' wrap' : '') + (editable ? '' : ' ro') }, gutter, inner, marks);
  const root = h('div', { class: 'codewrap' }, box);
  let last = ta.value;
  let lang = doc.lang;
  let raf = 0;
  let lines = -1;
  let lh = 21.6;
  let padTop = 14;
  const hist = codeHistory();
  let selBefore = 0;

  // The coloured text is kept in blocks of up to 40 lines, and only blocks whose colours changed are redrawn.
  let blocks = []; // { html, n, el }
  function draw(L) {
    const text = (from, n) => L.slice(from, from + n).join('\n') + '\n';
    let a = 0; // unchanged blocks at the start, and the lines in them
    let from = 0;
    while (a < blocks.length && from + blocks[a].n <= L.length && text(from, blocks[a].n) === blocks[a].html) from += blocks[a++].n;
    let z = blocks.length; // unchanged blocks at the end
    let to = L.length;
    while (z > a && to - blocks[z - 1].n >= from && text(to - blocks[z - 1].n, blocks[z - 1].n) === blocks[z - 1].html) to -= blocks[--z].n;
    const fresh = [];
    for (let i = from; i < to; i += 40) {
      const n = Math.min(40, to - i);
      const html = text(i, n);
      fresh.push({ html, n, el: h('span', { class: 'cblk', html }) });
    }
    const before = blocks[z]?.el || null;
    for (const b of blocks.slice(a, z)) b.el.remove();
    for (const b of fresh) code.insertBefore(b.el, before);
    blocks.splice(a, z - a, ...fresh);
  }

  function paint() {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      const t = ta.value;
      const L = hlName(lang);
      let html = null;
      if (L && window.hljs && t.length < 300000 && hljs.getLanguage(L)) {
        try { html = hljs.highlight(t, { language: L, ignoreIllegals: true }).value; } catch {}
      }
      draw(splitHtmlLines(html ?? MD.esc(t)));
      const n = t.split('\n').length;
      if (n !== lines) {
        lines = n;
        let s = '';
        for (let i = 1; i <= n; i++) s += i + '\n';
        nums.textContent = s;
        // the browser rounds line heights a little, which adds up over a long file: measure the real one
        lh = nums.offsetHeight / n || lh;
      }
      // no box: the editor grows with its content and the page scrolls, like a note
      const keep = window.scrollY;
      inner.style.height = '0px';
      inner.style.height = Math.max(ta.scrollHeight, 3 * lh) + 'px';
      window.scrollTo(window.scrollX, keep);
      if (S.wrap) hl.style.paddingRight = parseFloat(getComputedStyle(ta).paddingRight) + ta.offsetWidth - ta.clientWidth + 'px';
      sync();
    });
  }
  function sync() {
    hl.scrollTop = ta.scrollTop;
    hl.scrollLeft = ta.scrollLeft;
    gutter.scrollTop = ta.scrollTop;
    placeMarks();
    lightLine();
    moveCaret(); // text may have shifted under the caret (remote edits, re-highlight)
  }
  function lightLine() {
    lit.hidden = document.activeElement !== ta;
    if (lit.hidden) return;
    const at = ta.selectionDirection === 'backward' ? ta.selectionStart : ta.selectionEnd;
    const v = ta.value;
    let n = 1;
    for (let p = v.indexOf('\n'); p !== -1 && p < at; p = v.indexOf('\n', p + 1)) n++;
    if (lit.textContent !== String(n)) lit.textContent = n;
    lit.style.top = padTop + (n - 1) * lh + 'px';
  }
  document.addEventListener('selectionchange', lightLine);
  ta.addEventListener('focus', lightLine);
  ta.addEventListener('blur', lightLine);
  if (hlName(lang) && !window.hljs) loadHljs().then(paint);
  ta.addEventListener('scroll', sync);
  requestAnimationFrame(() => {
    lh = parseFloat(getComputedStyle(ta).lineHeight) || lh;
    padTop = parseFloat(getComputedStyle(ta).paddingTop) || padTop;
    paint();
  });

  let curT = 0;
  const sendCursor = () => {
    clearTimeout(curT);
    curT = setTimeout(() => { if (document.activeElement === ta) LIVE.cursor({ p: ta.selectionStart, e: ta.selectionEnd }); }, 60);
  };
  if (editable) {
    ta.addEventListener('beforeinput', (e) => {
      if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') { e.preventDefault(); undoRedo(e.inputType === 'historyRedo'); return; }
      selBefore = ta.selectionStart;
    });
    ta.addEventListener('input', (e) => {
      const now = ta.value;
      const ops = DOC.diffOps(last, now);
      hist.local(ops, last, selBefore, e.inputType);
      last = now;
      doc.text = now;
      if (ops.length) { LIVE.localOps(ops); movePeers(ops); }
      paint();
      sendCursor();
      changedSoon();
    });
    ['keyup', 'mouseup', 'focus'].forEach((ev) => ta.addEventListener(ev, sendCursor));
    ta.addEventListener('blur', () => LIVE.cursor(null));
    ta.addEventListener('keydown', (e) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); LIVE.save(); return; }
      if (mod && !e.altKey && (e.key.toLowerCase() === 'z' || e.key.toLowerCase() === 'y')) { e.preventDefault(); undoRedo(e.key.toLowerCase() === 'y' || e.shiftKey); return; }
      if (e.altKey && e.key.toLowerCase() === 'p') { e.preventDefault(); openPreview(); return; }
      if (e.key === 'Escape') { ta.blur(); return; }
      if (e.key === 'Tab') {
        e.preventDefault();
        const v = ta.value;
        const s = ta.selectionStart;
        const en = ta.selectionEnd;
        const ls = v.lastIndexOf('\n', s - 1) + 1;
        if (s === en && !e.shiftKey) return insertText(ta, '  ');
        const le = v.indexOf('\n', en - (en > s && v[en - 1] === '\n' ? 1 : 0));
        const end = le === -1 ? v.length : le;
        const block = v.slice(ls, end);
        const out = e.shiftKey ? block.replace(/^ {1,2}/gm, '') : block.replace(/^/gm, '  ');
        ta.setSelectionRange(ls, end);
        insertText(ta, out);
        ta.setSelectionRange(ls, ls + out.length);
        return;
      }
      if (e.key === 'Enter' && !mod && !e.shiftKey) {
        const v = ta.value;
        const s = ta.selectionStart;
        const ls = v.lastIndexOf('\n', s - 1) + 1;
        const ind = v.slice(ls, s).match(/^[ \t]*/)[0];
        if (!ind) return;
        e.preventDefault();
        insertText(ta, '\n' + ind);
      }
    });
    ta.addEventListener('paste', (e) => {
      const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
      if (files.length) { e.preventDefault(); uploadFiles(files); return; }
      if (!ta.value.trim() && (lang === 'text' || lang === 'txt')) {
        const text = e.clipboardData?.getData('text/plain') || '';
        setTimeout(() => detectLang(text, 10).then((l) => {
          if (l && l !== 'text' && l !== lang) { toast(`detected ${langLabel(l)}`, 'ok'); LIVE.setLang(l); }
        }), 0);
      }
    });
  }
  // ctrl+z / ctrl+shift+z / ctrl+y (js/undo.js): only your own edits are undone
  function undoRedo(isRedo) {
    const before = ta.value;
    const apply = (ops) => {
      const done = clampOps(ops, ta.value);
      for (const o of done) {
        if (DOC.isIns(o)) ta.setRangeText(o.i, o.p, o.p, 'end');
        else ta.setRangeText('', o.p, o.p + o.d, 'end');
      }
      return done;
    };
    const r = isRedo ? hist.redo(apply, before, ta.selectionStart) : hist.undo(apply, before, ta.selectionStart);
    if (!r || !r.ops.length) return;
    const o = r.ops[r.ops.length - 1];
    const at = DOC.isIns(o) ? o.p + o.i.length : o.p;
    ta.setSelectionRange(at, at);
    last = ta.value;
    doc.text = last;
    LIVE.localOps(r.ops);
    movePeers(r.ops);
    paint();
    sendCursor();
    changedSoon();
  }

  gutter.addEventListener('click', (e) => {
    const r = gutter.getBoundingClientRect();
    const n = Math.floor((e.clientY - r.top + gutter.scrollTop - padTop) / lh) + 1;
    if (n < 1 || n > lines) return;
    const m = location.hash.match(/^#L(\d+)/);
    const hash = e.shiftKey && m ? `#L${Math.min(+m[1], n)}-L${Math.max(+m[1], n)}` : `#L${n}`;
    history.replaceState(null, '', location.pathname + hash);
    applyHash(false);
  });

  function lineStart(n) {
    let p = 0;
    for (let i = 1; i < n && p !== -1; i++) p = ta.value.indexOf('\n', p) + (p === -1 ? 0 : 1) || -1;
    return Math.max(0, p);
  }
  function gotoLines(a, b) {
    const s = lineStart(a);
    let e = lineStart(b + 1) - 1;
    if (e < s) e = ta.value.length;
    ta.focus({ preventScroll: true });
    ta.setSelectionRange(s, e);
    const y = inner.getBoundingClientRect().top + window.scrollY + padTop + (a - 1) * lh;
    window.scrollTo(0, Math.max(0, y - innerHeight / 3));
    sync();
  }

  function placeMarks() {
    marks.replaceChildren();
    if (S.wrap) return;
    for (const p of LIVE.st.peers) {
      if (p.cid === LIVE.st.me?.cid || p.cur?.p == null) continue;
      const line = ta.value.slice(0, Math.min(p.cur.p, ta.value.length)).split('\n').length;
      const y = padTop + (line - 1) * lh - ta.scrollTop;
      if (y < -lh || y > ta.clientHeight) continue;
      marks.append(h('div', { class: 'pmark', style: `top:${y}px;height:${lh}px;--pc:${p.color}` }, h('span', null, p.name)));
    }
  }

  function remoteOp(o) {
    const s = ta.selectionStart;
    const e = ta.selectionEnd;
    const st = ta.scrollTop;
    if (DOC.isIns(o)) ta.setRangeText(o.i, o.p, o.p, 'preserve');
    else ta.setRangeText('', o.p, o.p + o.d, 'preserve');
    if (document.activeElement === ta) ta.setSelectionRange(DOC.xpos(s, o), DOC.xpos(e, o));
    ta.scrollTop = st;
    last = ta.value;
    hist.remote(o);
    paint();
  }

  return {
    kind: 'code', el: root, editable, remoteOp, gotoLines,
    undo: () => undoRedo(false), redo: () => undoRedo(true),
    showPeers: placeMarks,
    // for place.js: the lines, which one is at the top of the window and how far it is cut off, and where a line is on the page
    lines: () => ta.value.split('\n'),
    topLine: () => {
      if (S.wrap) return null;
      const y = -inner.getBoundingClientRect().top - padTop;
      const i = y < 0 ? -1 : Math.floor(y / lh);
      return { i, o: y - i * lh };
    },
    lineY: (i) => inner.getBoundingClientRect().top + window.scrollY + padTop + i * lh,
    // the right height straight away, before the first paint measures it, so the page can be scrolled at once
    fit: () => {
      const cs = getComputedStyle(ta);
      lh = parseFloat(cs.lineHeight) || lh;
      padTop = parseFloat(cs.paddingTop) || padTop;
      inner.style.height = Math.max(3, ta.value.split('\n').length) * lh + 16 + 'px';
    },
    saveSel: () => (document.activeElement === ta ? { s: ta.selectionStart, e: ta.selectionEnd, top: ta.scrollTop } : null),
    restoreSel: (x) => { if (!x || !editable) return; ta.focus({ preventScroll: true }); ta.setSelectionRange(Math.min(x.s, ta.value.length), Math.min(x.e, ta.value.length)); sync(); },
    focus: () => ta.focus(),
    insertText: (t) => insertText(ta, t),
    setWrap: (on) => { box.classList.toggle('wrap', on); ta.setAttribute('wrap', on ? 'soft' : 'off'); hl.style.paddingRight = ''; paint(); },
    destroy: () => { cancelAnimationFrame(raf); document.removeEventListener('selectionchange', lightLine); },
  };
}
