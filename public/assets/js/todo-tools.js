// To-do pages only (any page with "todo" in its name): an "important" flag on each task, and
// dragging tasks up or down. The note editor (note.js) calls attachTodoTools() with the bits of
// itself these need, and then asks for a grip + flag button on each checklist line.
//   * important: the task moves to the top of the list and gets a red bar; press the flag again to clear it
//   * drag: press the grip (the dots on the left) and move; works with a mouse, a pen or a finger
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
  function start(e, b) {
    if (e.button) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag = { b, y: e.clientY, y0: e.clientY, s0: window.scrollY, slot: null };
    els.get(b.id).classList.add('dragging');
    document.body.classList.add('dragging-task'); // no text selection, grabbing cursor
    drag.raf = requestAnimationFrame(frame);
  }

  // the two controls on a checklist line
  function decorate(el, b) {
    el.classList.toggle('imp', !!b.i);
    const grip = h('span', { class: 'grip', title: 'drag to reorder', 'aria-label': 'drag to reorder', role: 'button' }, h('i'), h('i'), h('i'), h('i'), h('i'), h('i'));
    grip.addEventListener('pointerdown', (e) => start(e, byId.get(b.id) || b));
    grip.addEventListener('pointermove', (e) => { if (drag) drag.y = e.clientY; });
    grip.addEventListener('pointerup', () => end(true));
    grip.addEventListener('pointercancel', () => end(false));
    const flag = h('button', { class: 'flag', type: 'button', tabindex: '-1', title: 'important (moves to the top)', 'aria-label': 'important', onclick: () => toggleImportant(byId.get(b.id) || b) });
    flag.innerHTML = '<svg viewBox="0 0 24 24"><path d="M5 21V4m0 0h12l-2 4 2 4H5"/></svg>';
    el.prepend(grip);
    el.append(flag);
  }

  return { decorate, toggleImportant, moveTo };
}
