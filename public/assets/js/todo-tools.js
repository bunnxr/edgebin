// To-do pages only (any page with "todo" in its name): an "important" flag on each task, and
// dragging tasks up or down. The note editor (note.js) calls attachTodoTools() with the bits of
// itself these need, and then asks for a flag button on each checklist line.
//   * important: the task moves to the top of the list and gets a red bar; press the flag again to clear it
//   * drag: grab the task itself. Mouse / pen: press on it and move up or down. Finger: press and hold
//     for a moment, then move (a quick swipe still scrolls the page). A plain click still just edits.
import { h } from './core.js';

export function attachTodoTools({ list, blocks, els, byId, idx, commit, sendBlock, sendDel, prevId, renumber, changedSoon, place }) {
  // Move a task so it sits right after afterId (null = the very top).
  function moveTo(b, afterId) {
    if (afterId === b.id || prevId(b.id) === (afterId || null)) return false;
    commit(b.id, true); // anything typed in it goes first
    blocks.splice(idx(b.id), 1);
    const a = afterId ? idx(afterId) : -1;
    blocks.splice(a + 1, 0, b);
    place(els.get(b.id), afterId || null);
    sendDel(b.id);
    sendBlock(b, afterId || null);
    renumber();
    changedSoon();
    return true;
  }

  function toggleImportant(b) {
    commit(b.id, true);
    b.i = !b.i;
    els.get(b.id)?.classList.toggle('imp', !!b.i);
    if (b.i) {
      b.n = 0;
      els.get(b.id)?.style.setProperty('--ind', 0);
      const first = blocks.find((x) => x.t === 'todo' && x.id !== b.id);
      if (!first || !moveTo(b, first ? prevId(first.id) : null)) { sendBlock(b, prevId(b.id)); changedSoon(); }
    } else { sendBlock(b, prevId(b.id)); changedSoon(); }
  }

  // ---- dragging
  let drag = null;
  function slotFor(y) {
    // the line the dragged task goes before: the first other line whose middle is below the pointer
    const others = blocks.filter((x) => x.id !== drag.b.id);
    for (const x of others) {
      const r = els.get(x.id).getBoundingClientRect();
      if (y < r.top + r.height / 2) return { before: x, after: prevIdSkipping(x) };
    }
    let last = others[others.length - 1];
    if (last && last.t === 'p' && !last.x && others.length > 1) last = others[others.length - 2]; // the empty line kept at the end
    return { before: null, after: last ? last.id : null };
  }
  const prevIdSkipping = (x) => { let i = idx(x.id) - 1; if (blocks[i]?.id === drag.b.id) i--; return i >= 0 ? blocks[i].id : null; };
  function mark(slot) {
    list.querySelectorAll('.drop-before,.drop-after').forEach((n) => n.classList.remove('drop-before', 'drop-after'));
    if (!slot) return;
    if (slot.before) els.get(slot.before.id)?.classList.add('drop-before');
    else if (slot.after) els.get(slot.after)?.classList.add('drop-after');
  }
  function frame() {
    if (!drag) return;
    const y = drag.y;
    const edge = 70;
    if (y < edge) window.scrollBy(0, -Math.ceil((edge - y) / 5));
    else if (y > innerHeight - edge) window.scrollBy(0, Math.ceil((y - (innerHeight - edge)) / 5));
    const el = els.get(drag.b.id);
    el.style.transform = `translateY(${drag.y - drag.y0 + (window.scrollY - drag.s0)}px)`;
    drag.slot = slotFor(drag.y);
    mark(drag.slot);
    drag.raf = requestAnimationFrame(frame);
  }
  function end(commitIt) {
    if (!drag) return;
    const d = drag;
    drag = null;
    cancelAnimationFrame(d.raf);
    mark(null);
    const el = els.get(d.b.id);
    if (el) { el.style.transform = ''; el.classList.remove('dragging'); }
    document.body.classList.remove('dragging-task');
    if (commitIt && d.slot) moveTo(d.b, d.slot.after);
  }
  // The drag starts from the task itself, not a handle. It begins when the pointer has moved up or down
  // (mouse), or after a short hold (finger); until then it is an ordinary click / swipe.
  let pend = null;
  const HOLD_MS = 380;
  const clearPend = () => { if (pend) clearTimeout(pend.timer); pend = null; };
  function begin(b, e) {
    clearPend();
    getSelection().removeAllRanges();
    if (document.activeElement && list.contains(document.activeElement)) document.activeElement.blur();
    drag = { b, y: e.clientY, y0: e.clientY, s0: window.scrollY, slot: null };
    els.get(b.id).classList.add('dragging');
    document.body.classList.add('dragging-task'); // no text selection, grabbing cursor
    drag.raf = requestAnimationFrame(frame);
  }
  function stopClick() {
    // the click that follows letting go must not put the caret in the task (or open the keyboard)
    const eat = (ev) => { ev.preventDefault(); ev.stopPropagation(); };
    window.addEventListener('click', eat, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', eat, true), 400);
  }
  list.addEventListener('pointerdown', (e) => {
    if (e.button || (e.pointerType === 'mouse' && e.buttons !== 1)) return;
    const el = e.target.closest?.('.blk.t-todo');
    if (!el || e.target.closest('input, button, a')) return;
    const b = byId.get(el.dataset.id);
    if (!b) return;
    pend = { b, id: e.pointerId, x: e.clientX, y: e.clientY, touch: e.pointerType !== 'mouse', e };
    if (pend.touch) pend.timer = setTimeout(() => pend && begin(pend.b, { clientY: pend.y }), HOLD_MS);
  });
  document.addEventListener('pointermove', (e) => {
    if (drag) { drag.y = e.clientY; return; }
    if (!pend || e.pointerId !== pend.id) return;
    const dx = e.clientX - pend.x;
    const dy = e.clientY - pend.y;
    if (pend.touch) { if (Math.hypot(dx, dy) > 10) clearPend(); return; } // a swipe: let the page scroll
    if (Math.abs(dy) > 6 && Math.abs(dy) > Math.abs(dx)) begin(pend.b, { clientY: pend.y });
  }, true);
  // while dragging, the note's own drag-to-select-lines must stay out of it
  document.addEventListener('mousemove', (e) => { if (drag) { e.stopImmediatePropagation(); getSelection().removeAllRanges(); } }, true);
  document.addEventListener('selectstart', (e) => { if (drag || (pend && pend.touch)) e.preventDefault(); }, true);
  document.addEventListener('contextmenu', (e) => { if (drag || (pend && pend.touch)) e.preventDefault(); }, true);
  document.addEventListener('touchmove', (e) => { if (drag && e.cancelable) e.preventDefault(); }, { passive: false, capture: true });
  const release = (ok) => { const was = !!drag; clearPend(); if (was) { end(ok); stopClick(); } };
  document.addEventListener('pointerup', () => release(true), true);
  document.addEventListener('pointercancel', () => release(false), true);

  // the flag button on a checklist line
  function decorate(el, b) {
    el.classList.toggle('imp', !!b.i);
    const flag = h('button', { class: 'flag', type: 'button', tabindex: '-1', title: 'important (moves to the top)', 'aria-label': 'important', onclick: () => toggleImportant(byId.get(b.id) || b) });
    flag.innerHTML = '<svg viewBox="0 0 24 24"><path d="M5 21V4m0 0h12l-2 4 2 4H5"/></svg>';
    el.append(flag);
  }

  return { decorate, toggleImportant, moveTo };
}
