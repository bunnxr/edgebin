// Selecting across several lines of a note. Each line is its own editable box, and browsers keep a
// selection inside one box. So when a drag leaves the line it started in (or ctrl+a is pressed on
// an already-selected line), every line briefly stops being editable and the browser's normal
// selection can cover as much as you like. It starts by dragging, shift+click, shift+arrows past the
// edge of a line, or ctrl+a twice. On that selection:
//   ctrl+c copy · ctrl+x cut · ctrl+v paste over it · Backspace/Delete remove · typing replaces
//   shift+arrows / shift+click extend it · Esc, arrows or a click: back to editing
// Used by the note editor (note.js), which passes in its helpers as N.

import * as DOC from '../doc.js';
import { PLAIN, insertText } from './caret.js';
import { showCtx } from './popups.js';

export function attachMultiSelect(N) {
  const { list } = N;
  let multi = false;
  let down = null;

  const blkOf = (node) => (node?.nodeType === 1 ? node : node?.parentElement)?.closest?.('.blk') || null;
  const setEditable = (on) => {
    for (const t of list.querySelectorAll('.txt')) t.setAttribute('contenteditable', on ? (t.matches('pre') ? PLAIN : 'true') : 'false');
  };
  const pointAt = (x, y) => {
    if (document.caretPositionFromPoint) {
      const p = document.caretPositionFromPoint(x, y);
      return p ? [p.offsetNode, p.offset] : null;
    }
    const r = document.caretRangeFromPoint?.(x, y);
    return r ? [r.startContainer, r.startOffset] : null;
  };

  function enter() {
    if (multi) return;
    multi = true;
    list.classList.add('multisel');
    setEditable(false);
  }
  function exit() {
    if (!multi) return;
    multi = false;
    list.classList.remove('multisel');
    setEditable(true);
  }

  // ---- dragging from one line into another
  list.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const blk = e.target.closest('.blk');
    if (e.shiftKey && blk && !e.target.closest('input, button, .imgtools')) {
      // shift+click on another line selects everything from the caret to the click
      const sel = getSelection();
      const from = sel.rangeCount && list.contains(sel.anchorNode) ? blkOf(sel.anchorNode) : null;
      if (multi || (from && from !== blk)) {
        const a = [sel.anchorNode, sel.anchorOffset];
        const p = pointAt(e.clientX, e.clientY);
        e.preventDefault();
        enter();
        if (p) sel.setBaseAndExtent(a[0], a[1], p[0], p[1]);
        down = null;
        return;
      }
    }
    if (multi) exit();
    if (!blk || e.target.closest('input, img, button, a, .imgtools')) return (down = null);
    down = { x: e.clientX, y: e.clientY, blk };
  });
  document.addEventListener('mousemove', (e) => {
    if (!down || !(e.buttons & 1)) return;
    const over = blkOf(document.elementFromPoint(e.clientX, e.clientY));
    if (!multi) {
      if (!over || over === down.blk || !list.contains(over)) return;
      const start = pointAt(down.x, down.y);
      enter();
      const end = pointAt(e.clientX, e.clientY);
      if (start && end) getSelection().setBaseAndExtent(start[0], start[1], end[0], end[1]);
      return;
    }
    const end = pointAt(e.clientX, e.clientY);
    if (end && list.contains(end[0])) {
      try { getSelection().extend(end[0], end[1]); } catch {}
    }
  });
  document.addEventListener('mousedown', (e) => { if (multi && !list.contains(e.target) && !e.target.closest?.('.ctxmenu')) exit(); }, true);
  document.addEventListener('mouseup', () => {
    down = null;
    if (multi && getSelection().isCollapsed) exit();
  });

  // ---- ctrl+a: the line first, then the whole note
  function selectAllFrom(txt) {
    const sel = getSelection();
    const full = txt && (!txt.textContent || sel.toString() === txt.textContent);
    if (!full) return false;
    const txts = [...list.querySelectorAll('.txt')];
    if (!txts.length) return false;
    enter();
    const last = txts[txts.length - 1];
    sel.setBaseAndExtent(txts[0], 0, last, last.childNodes.length);
    return true;
  }

  // ---- remove what's selected: trim the first and last lines, drop everything in between, join
  function deleteSelection() {
    const sel = getSelection();
    if (!sel.rangeCount) return exit();
    const r = sel.getRangeAt(0);
    const els = [...list.querySelectorAll(':scope > .blk')];
    const sEl = blkOf(r.startContainer) || els[Math.min(r.startOffset, els.length - 1)];
    const eEl = blkOf(r.endContainer) || els[Math.max(0, Math.min(r.endOffset, els.length) - 1)];
    exit();
    if (!sEl || !eEl) return;
    const i0 = els.indexOf(sEl);
    const i1 = els.indexOf(eEl);
    const first = N.byId.get(sEl.dataset.id);
    const last = N.byId.get(eEl.dataset.id);
    const texty = (b) => b && (DOC.TEXTY.has(b.t) || b.t === 'code' || b.t === 'raw');
    // trim the tail of the first line and the head of the last
    const t0 = N.txtOf(sEl);
    const t1 = N.txtOf(eEl);
    // the selected part of a line (empty when the selection only touches its edge)
    const partOf = (t) => {
      const rr = document.createRange();
      rr.selectNodeContents(t);
      if (r.compareBoundaryPoints(Range.START_TO_START, rr) > 0) rr.setStart(r.startContainer, r.startOffset);
      if (r.compareBoundaryPoints(Range.END_TO_END, rr) < 0) rr.setEnd(r.endContainer, r.endOffset);
      return rr;
    };
    let keepFirst = texty(first) && t0;
    if (keepFirst) partOf(t0).deleteContents();
    let keepLast = texty(last) && t1 && last !== first;
    if (keepLast) partOf(t1).deleteContents();
    // everything strictly between goes, and non-text ends (images, dividers) go too
    for (const el of els.slice(i0 + 1, i1)) N.removeBlock(el.dataset.id);
    if (!keepLast && last !== first) N.removeBlock(last.id);
    if (!keepFirst) {
      N.removeBlock(first.id);
      if (keepLast) N.commit(last.id, true), N.focusBlock(last.id, 0);
      return;
    }
    if (keepLast) N.mergeInto(first, last); // joins and puts the caret at the seam
    else {
      N.commit(first.id, true);
      N.focusBlock(first.id, 'end');
    }
  }

  document.addEventListener('keydown', (e) => {
    if (!multi) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    if (mod && k === 'c') return; // the copy handler in note.js fills the clipboard
    if (mod && k === 'v') { deleteSelection(); return; } // the caret lands where the selection was, and the paste goes there
    if (e.shiftKey && !mod && /^(Arrow(Up|Down|Left|Right)|Home|End)$/.test(e.key)) {
      e.preventDefault();
      const fwd = e.key === 'ArrowDown' || e.key === 'ArrowRight' || e.key === 'End';
      const unit = e.key === 'Home' || e.key === 'End' ? 'lineboundary' : e.key.endsWith('Up') || e.key.endsWith('Down') ? 'line' : 'character';
      try { getSelection().modify('extend', fwd ? 'forward' : 'backward', unit); } catch {}
      return;
    }
    if (mod && k === 'a') { e.preventDefault(); return selectAllFrom(list.querySelector('.txt')); }
    if (mod && k === 'x') { e.preventDefault(); document.execCommand('copy'); return deleteSelection(); }
    if (e.key === 'Backspace' || e.key === 'Delete') { e.preventDefault(); return deleteSelection(); }
    if (e.key === 'Escape' || e.key.startsWith('Arrow')) {
      e.preventDefault();
      const sel = getSelection();
      const toStart = e.key === 'ArrowUp' || e.key === 'ArrowLeft';
      const node = toStart ? sel.anchorNode : sel.focusNode;
      const blk = blkOf(node);
      exit();
      if (blk) N.focusBlock(blk.dataset.id, toStart ? 'start' : 'end');
      return;
    }
    if (e.key.length === 1 && !mod && !e.altKey) {
      // typing replaces the selection
      e.preventDefault();
      deleteSelection();
      document.execCommand('insertText', false, e.key);
    }
  }, true);

  list.addEventListener('contextmenu', (e) => {
    if (!multi) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    showCtx(e.clientX, e.clientY, [
      ['Copy', 'ctrl+c', () => document.execCommand('copy')],
      ['Cut', 'ctrl+x', () => { document.execCommand('copy'); deleteSelection(); }],
      ['Delete', 'del', () => deleteSelection()],
    ]);
  }, true);

  // shift+arrow in a line: inside the line the browser handles it; at its edge the selection moves
  // on into the next line (returns true when it did)
  function extendAcross(txt, fwd, unit) {
    const sel = getSelection();
    if (!sel.rangeCount || !txt.contains(sel.focusNode)) return false;
    const f = document.createRange();
    f.setStart(sel.focusNode, sel.focusOffset);
    const before = document.createRange();
    before.selectNodeContents(txt);
    before.setEnd(sel.focusNode, sel.focusOffset);
    const off = before.toString().length;
    let edge;
    if (unit === 'character') edge = fwd ? off >= txt.textContent.length : off === 0;
    else {
      const rc = f.getClientRects()[0] || f.getBoundingClientRect();
      const box = txt.getBoundingClientRect();
      const lh = parseFloat(getComputedStyle(txt).lineHeight) || 24;
      edge = !rc || !rc.height ? true : fwd ? box.bottom - rc.bottom < lh * 0.8 : rc.top - box.top < lh * 0.8;
    }
    if (!edge) return false;
    const els = [...list.querySelectorAll(':scope > .blk')];
    const i = els.indexOf(blkOf(txt));
    const next = els[i + (fwd ? 1 : -1)];
    if (!next) return false;
    const a = [sel.anchorNode, sel.anchorOffset];
    const z = [sel.focusNode, sel.focusOffset];
    enter();
    sel.setBaseAndExtent(a[0], a[1], z[0], z[1]);
    const prev = [sel.focusNode, sel.focusOffset];
    try {
      sel.modify('extend', fwd ? 'forward' : 'backward', unit);
      // from the very edge of a line the first step only crosses the line break: take one more
      if (unit === 'line' && !sel.toString().trim()) sel.modify('extend', fwd ? 'forward' : 'backward', unit);
    } catch {}
    if (sel.focusNode === prev[0] && sel.focusOffset === prev[1]) {
      // the browser couldn't move: take the whole next line
      const t = N.txtOf(next) || next;
      if (fwd) sel.extend(t, t.childNodes.length);
      else sel.extend(t, 0);
    }
    return true;
  }

  return { selectAllFrom, isActive: () => multi, exit, extendAcross, deleteSelection };
}
