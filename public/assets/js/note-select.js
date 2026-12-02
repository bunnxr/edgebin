// Selecting across several lines of a note. Each line is its own editable box, and browsers keep a
import { go } from './nav.js';
import { copy } from './core.js';
// selection inside one box. So when a drag leaves the line it started in (or ctrl+a is pressed on
// an already-selected line), every line briefly stops being editable and the browser's normal
// selection can cover as much as you like. On that selection:
//   ctrl+c copy · ctrl+x cut · Backspace/Delete remove · typing replaces · Esc/arrows/click: back to editing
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
    if (multi) exit();
    const blk = e.target.closest('.blk');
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
    let keepFirst = texty(first) && t0;
    if (keepFirst) {
      const rr = document.createRange();
      if (t0.contains(r.startContainer)) rr.setStart(r.startContainer, r.startOffset);
      else rr.setStart(t0, 0);
      rr.setEnd(t0, t0.childNodes.length);
      rr.deleteContents();
    }
    let keepLast = texty(last) && t1 && last !== first;
    if (keepLast) {
      const rr = document.createRange();
      rr.setStart(t1, 0);
      if (t1.contains(r.endContainer)) rr.setEnd(r.endContainer, r.endOffset);
      else rr.setEnd(t1, t1.childNodes.length);
      rr.deleteContents();
    }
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
    if (mod && k === 'c') return; // the browser copies the selection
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

  return { selectAllFrom, isActive: () => multi, exit };
}
