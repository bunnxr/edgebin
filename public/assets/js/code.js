// The code editor: textarea over a highlighted <pre>, auto-growing, line numbers, peer line markers, OT local ops and remote ops.
import { moveCaret } from './smoothcaret.js';
import * as DOC from '../doc.js';
import { $, S, h, toast } from './core.js';
import { detectLang, langLabel } from './lang.js';
import { codeLayer } from './codeview.js';
import { wrapRows } from './wraprows.js';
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
  let padTop = 2;
  let padBottom = 14;
  const hist = codeHistory();
  let selBefore = 0;
  // word wrap: the row each line starts on (wraprows.js); null while wrap is off, where line and row are the same
  const wrapped = wrapRows(inner);
  let tops = null;
  const rowOf = (i) => (tops ? tops[Math.min(i, tops.length - 1)] : i);
  const lineAt = (row) => {
    if (!tops) return row;
    let a = 0;
    let z = tops.length - 2;
    while (a < z) { const m = (a + z + 1) >> 1; if (tops[m] <= row) a = m; else z = m - 1; }
    return row >= tops[tops.length - 1] ? tops.length - 1 : a;
  };

  // line numbers, in blocks of 40 like the text, so a long file only lays out the ones near the screen
  let exact = false; // lh was measured over a full block
  function number(n, redo) {
    const last = Math.ceil(n / 40);
    while (nums.childElementCount > last) nums.lastElementChild.remove();
    for (let k = tops || redo ? 0 : Math.max(0, nums.childElementCount - 1); k < last; k++) {
      const has = Math.min(40, n - k * 40);
      const from = k * 40;
      const rows = rowOf(from + has) - rowOf(from);
      const is = rows === has ? has : tops.slice(from, from + has + 1).map((t) => t - tops[from]).join();
      let g = nums.children[k];
      if (g?._is !== is) {
        if (!g) nums.append((g = h('span', { class: 'gblk' })));
        let s = '';
        for (let i = 0; i < has; i++) s += from + i + 1 + '\n'.repeat(rowOf(from + i + 1) - rowOf(from + i));
        g.textContent = s;
        g._is = is;
      }
      const px = exact ? rows * lh : 0;
      if (px && g._px !== px) g.style.height = (g._px = px) + 'px';
    }
  }
  // the rows, for text this wide; the numbers get their width first, since that decides how much is left for the text
  function measure(L) {
    const ch = String(L.length).length + 'ch';
    if (nums.style.minWidth !== ch) nums.style.minWidth = ch;
    tops = S.wrap ? wrapped.tops(L, inner.getBoundingClientRect().width, lh) : null;
  }
  const layer = codeLayer(code, box); // the coloured text (codeview.js)
  let height = 0;
  function paint() {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(paintNow);
  }
  function paintNow() {
    const L = ta.value.split('\n');
    layer.set(L, lang);
    // the browser rounds line heights a little (to 1/64 px), which adds up over a long file: measure the real one.
    // On a line of its own: a block of the text or the numbers is 0 high while it is far from the screen
    const had = exact;
    if (!exact) {
      const probe = h('span', { class: 'probe' }, '0\n'.repeat(40));
      gutter.append(probe);
      const real = probe.getBoundingClientRect().height / 40;
      probe.remove();
      if (real) {
        lh = real;
        exact = true;
      }
    }
    const was = tops;
    measure(L);
    if (tops || was || L.length !== lines || exact !== had) number(L.length, !!was || exact !== had);
    lines = L.length;
    layer.sizes(exact ? lh : 0, tops);
    // no box: the editor grows with its content and the page scrolls, like a note
    const px = Math.ceil(Math.max(3, rowOf(lines)) * lh + padTop + padBottom);
    if (px !== height) inner.style.height = (height = px) + 'px';
    sync();
  }
  let shift = 0;
  function sync() {
    // moved, not scrolled: far-away lines are not laid out, so the layer does not know its full width
    if (ta.scrollLeft !== shift) { shift = ta.scrollLeft; code.style.transform = shift ? `translateX(${-shift}px)` : ''; }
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
    lit.style.top = padTop + rowOf(n - 1) * lh + 'px';
  }
  document.addEventListener('selectionchange', lightLine);
  ta.addEventListener('focus', lightLine);
  ta.addEventListener('blur', lightLine);
  ta.addEventListener('scroll', sync);
  // another width can mean another font size (phones), and wrapped lines break elsewhere; they do too when the code font arrives
  let width = 0;
  let size = '';
  // in time for this frame, so text and numbers never show the old wrapping (the page edge being dragged)
  const again = () => { const now = getComputedStyle(ta).fontSize; if (now !== size) { size = now; lh = parseFloat(getComputedStyle(ta).lineHeight) || lh; wrapped.forget(); } cancelAnimationFrame(raf); paintNow(); };
  const widths = new ResizeObserver(() => { const w = inner.getBoundingClientRect().width; if (width && w !== width) { exact = false; if (S.wrap) again(); else paint(); } width = w; });
  widths.observe(inner);
  const fontCame = () => { wrapped.forget(); if (S.wrap) paint(); };
  document.fonts?.addEventListener('loadingdone', fontCame);
  raf = requestAnimationFrame(() => {
    const cs = getComputedStyle(ta);
    lh = parseFloat(cs.lineHeight) || lh;
    padTop = parseFloat(cs.paddingTop) || padTop;
    padBottom = parseFloat(cs.paddingBottom) || padBottom;
    paintNow();
  });

  let curT = 0;
  const sendCursor = () => {
    clearTimeout(curT);
    curT = setTimeout(() => { if (document.activeElement === ta) LIVE.cursor({ p: ta.selectionStart, e: ta.selectionEnd }); }, 60);
  };
  function arm() {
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
  if (editable) arm();
  // The live version of the page has arrived and says the same as what is shown: go on with this editor instead of drawing it all again.
  function adopt(next, edit) {
    if (next.kind !== 'code' || next.lang !== lang || next.text !== ta.value || (editable && !edit)) return false;
    doc = next;
    if (edit && !editable) { editable = self.editable = true; ta.readOnly = false; box.classList.remove('ro'); arm(); }
    return true;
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
    const n = lineAt(Math.floor((e.clientY - r.top + gutter.scrollTop - padTop) / lh)) + 1;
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
    const y = inner.getBoundingClientRect().top + window.scrollY + padTop + rowOf(a - 1) * lh;
    window.scrollTo(0, Math.max(0, y - innerHeight / 3));
    sync();
  }

  function placeMarks() {
    if (marks.firstChild) marks.replaceChildren();
    for (const p of LIVE.st.peers) {
      if (p.cid === LIVE.st.me?.cid || p.cur?.p == null) continue;
      const line = ta.value.slice(0, Math.min(p.cur.p, ta.value.length)).split('\n').length;
      const y = padTop + rowOf(line - 1) * lh;
      const tall = (rowOf(line) - rowOf(line - 1) || 1) * lh;
      marks.append(h('div', { class: 'pmark', style: `top:${y}px;height:${tall}px;--pc:${p.color}` }, h('span', null, p.name)));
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

  const self = {
    kind: 'code', el: root, editable, slug: S.slug, adopt, remoteOp, gotoLines,
    undo: () => undoRedo(false), redo: () => undoRedo(true),
    showPeers: placeMarks,
    // for place.js: the lines, which one is at the top of the window and how far it is cut off, and where a line is on the page
    lines: () => ta.value.split('\n'),
    topLine: () => {
      const y = -inner.getBoundingClientRect().top - padTop;
      const i = y < 0 ? -1 : lineAt(Math.floor(y / lh));
      return { i, o: y - (i < 0 ? i : rowOf(i)) * lh };
    },
    lineY: (i) => inner.getBoundingClientRect().top + window.scrollY + padTop + rowOf(i) * lh,
    // the right height straight away, before the first paint measures it, so the page can be scrolled at once
    fit: () => {
      if (height) return; // already measured
      const cs = getComputedStyle(ta);
      lh = parseFloat(cs.lineHeight) || lh;
      padTop = parseFloat(cs.paddingTop) || padTop;
      const L = ta.value.split('\n');
      measure(L);
      inner.style.height = Math.max(3, rowOf(L.length)) * lh + 16 + 'px';
    },
    saveSel: () => (document.activeElement === ta ? { s: ta.selectionStart, e: ta.selectionEnd, top: ta.scrollTop } : null),
    restoreSel: (x) => { if (!x || !editable) return; ta.focus({ preventScroll: true }); ta.setSelectionRange(Math.min(x.s, ta.value.length), Math.min(x.e, ta.value.length)); sync(); },
    focus: () => ta.focus(),
    insertText: (t) => insertText(ta, t),
    setWrap: (on) => { box.classList.toggle('wrap', on); ta.setAttribute('wrap', on ? 'soft' : 'off'); height = 0; paint(); },
    destroy: () => { cancelAnimationFrame(raf); layer.destroy(); widths.disconnect(); document.fonts?.removeEventListener('loadingdone', fontCame); document.removeEventListener('selectionchange', lightLine); },
  };
  return self;
}
