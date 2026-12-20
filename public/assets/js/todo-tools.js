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
  // While a task is held, the others slide out of its way: each line it passes moves up or down by
  // the held task's height, leaving a gap where it will land. Positions are measured once, when the
  // drag starts, so the sliding lines never confuse the maths.
  let drag = null;
  const SLIDE_MS = 160;
  function measure(b) {
    const sy = window.scrollY;
    const el = els.get(b.id);
    const r = el.getBoundingClientRect();
    const others = blocks.filter((x) => x.id !== b.id).map((x) => {
      const q = els.get(x.id).getBoundingClientRect();
      return { b: x, el: els.get(x.id), top: q.top + sy, bottom: q.bottom + sy, mid: q.top + sy + q.height / 2 };
    });
    const o = others.filter((x) => idx(x.b.id) < idx(b.id)).length; // where it sits now, among the others
    const next = others[o], prev = others[o - 1];
    const gap = next ? next.top - (r.bottom + sy) : prev ? r.top + sy - prev.bottom : 0;
    // an empty line kept at the very end of the note is not a place to drop
    const tail = others.length && others[others.length - 1].b.t === 'p' && !others[others.length - 1].b.x;
    return { top: r.top + sy, height: r.height, others, o, shift: r.height + Math.max(0, gap), max: others.length - (tail ? 1 : 0) };
  }
  // k = how many of the other lines the held task now sits below
  function slotFor(center) {
    const g = drag.geo;
    let k = 0;
    for (const x of g.others) if (x.mid < center) k++;
    return Math.min(k, g.max);
  }
  function layout(k, settle = false) {
    const g = drag.geo;
    g.others.forEach((x, i) => {
      let dy = 0;
      if (k < g.o && i >= k && i < g.o) dy = g.shift; // passed on the way up: moves down
      else if (k > g.o && i >= g.o && i < k) dy = -g.shift; // passed on the way down: moves up
      x.el.style.transition = `transform ${SLIDE_MS}ms var(--ease, ease)`;
      x.el.style.transform = dy ? `translateY(${dy}px)` : '';
    });
    // where the held task ends up when let go
    if (!settle) return 0;
    if (k < g.o) return g.others[k].top - g.top;
    if (k > g.o) return g.others[k - 1].bottom - (g.top + g.height);
    return 0;
  }
  function frame() {
    if (!drag) return;
    const y = drag.y;
    const edge = 70;
    if (y < edge) window.scrollBy(0, -Math.ceil((edge - y) / 5));
    else if (y > innerHeight - edge) window.scrollBy(0, Math.ceil((y - (innerHeight - edge)) / 5));
    const dy = drag.y - drag.y0 + (window.scrollY - drag.s0);
    els.get(drag.b.id).style.transform = `translateY(${dy}px)`;
    const k = slotFor(drag.geo.top + drag.geo.height / 2 + dy);
    if (k !== drag.k) { drag.k = k; layout(k); }
    drag.raf = requestAnimationFrame(frame);
  }
  function end(commitIt) {
    if (!drag) return;
    const d = drag;
    drag = null;
    cancelAnimationFrame(d.raf);
    document.body.classList.remove('dragging-task');
    const el = els.get(d.b.id);
    const k = commitIt ? d.k : d.geo.o;
    drag = d; // layout() reads it
    const land = layout(k, true);
    drag = null;
    // the held task glides into its gap, then the real order changes
    el.classList.remove('dragging');
    el.style.transition = `transform ${SLIDE_MS}ms var(--ease, ease)`;
    el.style.transform = land ? `translateY(${land}px)` : '';
    setTimeout(() => {
      for (const x of d.geo.others) { x.el.style.transition = ''; x.el.style.transform = ''; x.el.style.transition = 'none'; }
      el.style.transition = 'none';
      el.style.transform = '';
      if (k !== d.geo.o) {
        const after = k > 0 ? d.geo.others[k - 1].b.id : null;
        moveTo(d.b, after);
      }
      requestAnimationFrame(() => { for (const x of d.geo.others) x.el.style.transition = ''; el.style.transition = ''; });
    }, land || k !== d.geo.o ? SLIDE_MS + 20 : 0);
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
    drag = { b, y: e.clientY, y0: e.clientY, s0: window.scrollY, geo: measure(b), k: null };
    drag.k = drag.geo.o;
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
