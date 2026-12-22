// To-do pages only (any page with "todo" in its name): an "important" flag on each task, moving
// tasks up and down, and the other lines sliding out of the way while you do. The note editor
// (note.js) calls attachTodoTools() with the bits of itself these need.
//   * important: the task (and its sub-tasks) jump to the top of the list and get a red bar
//   * drag: grab the task itself. Mouse / pen: press on it and move up or down. Finger: press and hold
//     for a moment, then move (a quick swipe still scrolls the page). A plain click still just edits.
//   * trackpad: two fingers sideways on a task = sub-task / main task; alt + two fingers up or down moves it
//   * keyboard: alt+up / alt+down move the task, alt+shift+f flags it (see note.js)
// A task moves together with the indented sub-tasks under it.
import { h } from './core.js';
import { flip, reducedMotion } from './flip.js';
import { newId } from '../doc.js';
import { shortcut } from './registry.js';

const LISTY = new Set(['li', 'ol', 'todo']);
const buzz = (ms) => { try { navigator.vibrate?.(ms); } catch { /* not on every device */ } };

export function attachTodoTools({ list, blocks, els, byId, idx, flushTimer, sendBlock, sendDel, prevId, renumber, changedSoon, place, read, insertAfter, focusBlock, removeBlock }) {
  // a task and the indented lines right under it
  function family(b) {
    const out = [b];
    for (let j = idx(b.id) + 1; j < blocks.length; j++) {
      const x = blocks[j];
      if (LISTY.has(x.t) && (x.n || 0) > (b.n || 0)) out.push(x);
      else break;
    }
    return out;
  }

  // Move a task (with its sub-tasks) so it sits right after afterId (null = the very top).
  function moveTo(b, afterId, animate = true) {
    const fam = family(b);
    if (fam.some((m) => m.id === afterId) || prevId(b.id) === (afterId || null)) return false;
    fam.forEach((m) => flushTimer(m.id)); // anything typed goes first
    const run = () => {
      for (const m of fam) blocks.splice(idx(m.id), 1);
      blocks.splice((afterId ? idx(afterId) : -1) + 1, 0, ...fam);
      let prev = afterId || null;
      for (const m of fam) { place(els.get(m.id), prev); prev = m.id; }
      for (const m of fam) sendDel(m.id);
      prev = afterId || null;
      for (const m of fam) { sendBlock(m, prev); prev = m.id; }
      renumber();
      changedSoon();
    };
    animate ? flip(list, run) : run();
    return true;
  }

  // alt+up / alt+down: swap with the neighbour (a neighbour task brings its sub-tasks along)
  function moveBy(b, dir) {
    const fam = family(b);
    const lvl = b.n || 0;
    if (dir < 0) {
      let p = blocks[idx(b.id) - 1];
      while (p && LISTY.has(p.t) && (p.n || 0) > lvl) p = blocks[idx(p.id) - 1];
      if (!p || (LISTY.has(p.t) && (p.n || 0) < lvl)) return false; // would leave its parent
      return moveTo(b, prevId(p.id));
    }
    const nxt = blocks[idx(fam[fam.length - 1].id) + 1];
    if (!nxt || (nxt.t === 'p' && !nxt.x && idx(nxt.id) === blocks.length - 1)) return false;
    if (LISTY.has(nxt.t) && (nxt.n || 0) < lvl) return false;
    const nf = family(nxt);
    return moveTo(b, nf[nf.length - 1].id);
  }

  function toggleImportant(b) {
    if ((b.n || 0) > 0) return; // a sub-task is never flagged on its own
    flushTimer(b.id);
    b.i = !b.i;
    els.get(b.id)?.classList.toggle('imp', !!b.i);
    if (!b.i) { sendBlock(b, prevId(b.id)); changedSoon(); return; }
    const fam = family(b);
    const d = b.n || 0;
    if (d) for (const m of fam) { m.n = Math.max(0, (m.n || 0) - d); els.get(m.id)?.style.setProperty('--ind', m.n); }
    const first = blocks.find((x) => x.t === 'todo' && !fam.includes(x));
    if (!(first && moveTo(b, prevId(first.id)))) { for (const m of fam) sendBlock(m, prevId(m.id)); changedSoon(); }
  }

  // ---- dragging
  // While a task is held, the others slide out of its way: each line it passes moves up or down by the
  // held task's height, leaving a gap where it will land. Positions are measured once, when the drag
  // starts, so the sliding lines never confuse the maths.
  let drag = null;
  const slideMs = () => (reducedMotion() ? 0 : 160);
  function measure(b) {
    const sy = window.scrollY;
    const fam = family(b);
    const mine = new Set(fam);
    const fels = fam.map((m) => els.get(m.id));
    const r0 = fels[0].getBoundingClientRect();
    const r1 = fels[fels.length - 1].getBoundingClientRect();
    const top = r0.top + sy;
    const bottom = r1.bottom + sy;
    const others = blocks.filter((x) => !mine.has(x)).map((x) => {
      const q = els.get(x.id).getBoundingClientRect();
      return { b: x, el: els.get(x.id), top: q.top + sy, bottom: q.bottom + sy, mid: q.top + sy + q.height / 2 };
    });
    const o = others.filter((x) => idx(x.b.id) < idx(b.id)).length; // where it sits now, among the others
    const next = others[o], prev = others[o - 1];
    const gap = next ? next.top - bottom : prev ? top - prev.bottom : 0;
    // an empty line kept at the very end of the note is not a place to drop
    const tail = others.length && others[others.length - 1].b.t === 'p' && !others[others.length - 1].b.x;
    return { fam, els: fels, top, height: bottom - top, others, o, shift: bottom - top + Math.max(0, gap), max: others.length - (tail ? 1 : 0) };
  }
  // k = how many of the other lines the held task now sits below
  function slotFor(center) {
    let k = 0;
    for (const x of drag.geo.others) if (x.mid < center) k++;
    return Math.min(k, drag.geo.max);
  }
  function layout(g, k, ms) {
    g.others.forEach((x, i) => {
      let dy = 0;
      if (k < g.o && i >= k && i < g.o) dy = g.shift; // passed on the way up: moves down
      else if (k > g.o && i >= g.o && i < k) dy = -g.shift; // passed on the way down: moves up
      x.el.style.transition = `transform ${ms}ms var(--ease, ease)`;
      x.el.style.transform = dy ? `translateY(${dy}px)` : '';
    });
  }
  function frame() {
    if (!drag) return;
    const y = drag.y;
    const edge = 70;
    if (drag.wheel) { /* two fingers: wheelDrag() scrolls the page itself */ }
    else if (y < edge) window.scrollBy(0, -Math.ceil((edge - y) / 5));
    else if (y > innerHeight - edge) window.scrollBy(0, Math.ceil((y - (innerHeight - edge)) / 5));
    const g = drag.geo;
    const dy = drag.y - drag.y0 + (window.scrollY - drag.s0);
    for (const e of g.els) e.style.transform = `translateY(${dy}px)`;
    const k = slotFor(g.top + g.height / 2 + dy);
    if (k !== drag.k) { drag.k = k; layout(g, k, slideMs()); if (drag.touch) buzz(8); }
    drag.raf = requestAnimationFrame(frame);
  }
  function end(commitIt) {
    if (!drag) return;
    const d = drag;
    drag = null;
    cancelAnimationFrame(d.raf);
    document.body.classList.remove('dragging-task');
    const g = d.geo;
    const k = commitIt ? d.k : g.o;
    layout(g, k, slideMs());
    // the held task glides into its gap, then the real order changes
    let land = 0;
    if (k < g.o) land = g.others[k].top - g.top;
    else if (k > g.o) land = g.others[k - 1].bottom - (g.top + g.height);
    for (const e of g.els) {
      e.classList.remove('dragging');
      e.style.transition = `transform ${slideMs()}ms var(--ease, ease)`;
      e.style.transform = land ? `translateY(${land}px)` : '';
    }
    setTimeout(() => {
      const all = [...g.els, ...g.others.map((x) => x.el)];
      for (const e of all) { e.style.transition = 'none'; e.style.transform = ''; }
      if (k !== g.o) moveTo(d.b, k > 0 ? g.others[k - 1].b.id : null, false);
      requestAnimationFrame(() => { for (const e of all) e.style.transition = ''; });
    }, (land || k !== g.o) ? slideMs() + 20 : 0);
  }

  // The drag starts from the task itself, not a handle. It begins when the pointer has moved up or down
  // (mouse), or after a short hold (finger); until then it is an ordinary click / swipe.
  let pend = null;
  let swipe = null; // a task being slid sideways: { b, el, id, x0, dx }
  const HOLD_MS = 380;
  const SWIPE_PX = 42; // how far to slide before it counts
  const clearPend = () => { if (pend) clearTimeout(pend.timer); pend = null; };
  function begin(b, e, touch) {
    clearPend();
    getSelection().removeAllRanges();
    if (document.activeElement && list.contains(document.activeElement)) document.activeElement.blur();
    const geo = measure(b);
    drag = { b, y: e.clientY, y0: e.clientY, s0: window.scrollY, geo, k: geo.o, touch };
    geo.els.forEach((x) => x.classList.add('dragging'));
    document.body.classList.add('dragging-task'); // no text selection, grabbing cursor
    if (touch) buzz(14);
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
    pend = { b, id: e.pointerId, x: e.clientX, y: e.clientY, touch: e.pointerType !== 'mouse', editing: el.contains(document.activeElement) };
    if (pend.touch) pend.timer = setTimeout(() => pend && begin(pend.b, { clientY: pend.y }, true), HOLD_MS);
  });
  // Sliding a task sideways: right makes it a sub-task of the task above (one level only), left makes it a main
  // task again. With a finger anywhere on the task; with a mouse on a task you are not typing in (there a
  // sideways drag selects text, as usual).
  function swipeAction(b, dx) {
    if (dx > 0) { const above = blocks[idx(b.id) - 1]; return (b.n || 0) === 0 && above && above.t === 'todo' ? 1 : 0; }
    return (b.n || 0) > 0 ? -1 : 0;
  }
  function beginSwipe(p) {
    clearPend();
    if (!p.wheel) { // two fingers on a trackpad select nothing, so the cursor can stay where it is
      getSelection().removeAllRanges();
      if (document.activeElement && list.contains(document.activeElement)) document.activeElement.blur();
    }
    const el = els.get(p.b.id);
    swipe = { b: p.b, el, id: p.id, x0: p.x, dx: 0, touch: p.touch, wheel: p.wheel };
    el.classList.add('swiping');
  }
  function moveSwipe(x) {
    swipe.dx = x - swipe.x0;
    const dx = Math.max(-70, Math.min(70, swipe.dx * 0.7));
    swipe.el.style.transform = `translateX(${dx}px)`;
    swipe.el.classList.toggle('swipe-ready', Math.abs(swipe.dx) >= SWIPE_PX && swipeAction(swipe.b, swipe.dx) !== 0);
  }
  function endSwipe(apply) {
    const s = swipe;
    swipe = null;
    s.el.classList.remove('swiping', 'swipe-ready');
    s.el.style.transition = `transform ${reducedMotion() ? 0 : 160}ms var(--ease, ease)`;
    s.el.style.transform = '';
    setTimeout(() => { s.el.style.transition = ''; }, 200);
    const act = apply && Math.abs(s.dx) >= SWIPE_PX ? swipeAction(s.b, s.dx) : 0;
    if (act) { setLevel(s.b, act > 0 ? 1 : 0); if (s.touch) buzz(10); }
    if (!s.wheel) stopClick();
  }
  document.addEventListener('pointermove', (e) => {
    if (swipe && !swipe.wheel) { if (e.pointerId === swipe.id) moveSwipe(e.clientX); return; }
    if (drag) { if (!drag.wheel) drag.y = e.clientY; return; }
    if (!pend || e.pointerId !== pend.id) return;
    const dx = e.clientX - pend.x;
    const dy = e.clientY - pend.y;
    const sideways = Math.abs(dx) > 14 && Math.abs(dx) > 1.6 * Math.abs(dy);
    if (sideways && (pend.touch || !pend.editing)) return beginSwipe(pend);
    if (pend.touch) { if (Math.hypot(dx, dy) > 10) clearPend(); return; } // a vertical swipe: let the page scroll
    if (Math.abs(dy) > 6 && Math.abs(dy) > Math.abs(dx)) begin(pend.b, { clientY: pend.y }, false);
  }, true);
  // while dragging, the note's own drag-to-select-lines must stay out of it
  document.addEventListener('mousemove', (e) => { if (drag || (swipe && !swipe.wheel)) { e.stopImmediatePropagation(); getSelection().removeAllRanges(); } }, true);
  document.addEventListener('selectstart', (e) => { if (drag || swipe || (pend && pend.touch)) e.preventDefault(); }, true);
  document.addEventListener('contextmenu', (e) => { if (drag || swipe || (pend && pend.touch)) e.preventDefault(); }, true);
  document.addEventListener('touchmove', (e) => { if ((drag || swipe) && e.cancelable) e.preventDefault(); }, { passive: false, capture: true });
  const release = (ok) => {
    if (swipe) return swipe.wheel ? undefined : endSwipe(ok);
    const was = !!drag;
    clearPend();
    if (was) { end(ok); stopClick(); }
  };
  document.addEventListener('pointerup', () => release(true), true);
  document.addEventListener('pointercancel', () => release(false), true);

  // ---- trackpad: two fingers. A browser only reports them as scrolling (wheel events): no "fingers down" or
  // "fingers up", and the scrolling glides on after they lift. So a gesture is a run of events with no pause in it.
  //   * sideways on a task: it slides along and switches as soon as it has gone far enough, once per gesture;
  //     the glide that follows is swallowed (sliding back the other way starts a new gesture)
  //   * up / down: scrolls the page as always. With alt held it moves the task under the pointer instead,
  //     until alt is let go (alt stands in for the "hold" of a finger)
  const PAUSE_MS = 140; // this long without an event = the gesture is over
  const PAD_PX = 60; // how far two fingers slide before it counts
  let pad = null; // { b, dx, dy, axis: '' | 'x' | 'y' | 'done', dir, timer }
  const taskAt = (e) => { const el = e.target.closest?.('.blk.t-todo'); return el ? byId.get(el.dataset.id) : null; };
  function padOver() {
    if (swipe && swipe.wheel) endSwipe(false); // stopped short: it springs back
    pad = null;
  }
  function wheelDrag(e) {
    e.preventDefault();
    e.stopPropagation();
    const lo = Math.min(70, drag.y0);
    const hi = Math.max(innerHeight - 70, drag.y0);
    const to = drag.y - Math.max(-60, Math.min(60, e.deltaY)); // the cap keeps one notch of a mouse wheel from leaping
    drag.y = Math.max(lo, Math.min(hi, to));
    if (to !== drag.y) window.scrollBy(0, to - drag.y); // at the edge of the screen the page moves instead
  }
  function wheelDrop(e) {
    if (e.type === 'keyup' && e.key !== 'Alt') return;
    e.preventDefault(); // alt on its own would jump to the browser's menu
    document.removeEventListener('wheel', wheelDrag, { capture: true });
    document.removeEventListener('keyup', wheelDrop, true);
    window.removeEventListener('blur', wheelDrop);
    if (drag && drag.wheel) end(true);
    pad = { axis: 'done', dir: 0, timer: setTimeout(padOver, PAUSE_MS) }; // the glide must not scroll the page
  }
  list.addEventListener('wheel', (e) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.deltaMode || drag || (swipe && !swipe.wheel)) return; // pinch, mouse wheel sideways
    if (!pad) {
      const b = taskAt(e);
      if (!b) return;
      pad = { b, dx: 0, dy: 0, axis: '', dir: 0, timer: 0 };
    }
    clearTimeout(pad.timer);
    pad.timer = setTimeout(padOver, PAUSE_MS);
    const flat = Math.abs(e.deltaX) > Math.abs(e.deltaY);
    if (pad.axis === 'done') {
      const back = flat && pad.dir && Math.sign(-e.deltaX) === -pad.dir && Math.abs(e.deltaX) > 3;
      if (!back) { if (flat || !pad.dir) e.preventDefault(); return; }
      const b = taskAt(e);
      if (!b) return;
      Object.assign(pad, { b, dx: 0, dy: 0, axis: '' });
    }
    if (pad.axis === 'y') return;
    pad.dx -= e.deltaX; // the task goes where the fingers go
    pad.dy -= e.deltaY;
    if (!pad.axis) {
      if (e.altKey && !flat && e.deltaY) {
        e.preventDefault();
        clearTimeout(pad.timer);
        const { b } = pad;
        pad = null;
        begin(b, e, false);
        drag.wheel = true;
        wheelDrag(e);
        document.addEventListener('wheel', wheelDrag, { passive: false, capture: true });
        document.addEventListener('keyup', wheelDrop, true);
        window.addEventListener('blur', wheelDrop);
        return;
      }
      if (flat) e.preventDefault(); // from the first event, or the browser starts going back a page
      if (Math.abs(pad.dy) > 8 && Math.abs(pad.dy) >= Math.abs(pad.dx)) { pad.axis = 'y'; return; }
      if (Math.abs(pad.dx) < 10 || Math.abs(pad.dx) < 1.6 * Math.abs(pad.dy)) return;
      pad.axis = 'x';
      beginSwipe({ b: pad.b, x: 0, wheel: true });
    }
    e.preventDefault();
    if (!swipe) return;
    moveSwipe(pad.dx * (SWIPE_PX / PAD_PX));
    if (Math.abs(pad.dx) < PAD_PX || !swipeAction(pad.b, pad.dx)) return;
    pad.axis = 'done';
    pad.dir = Math.sign(pad.dx);
    endSwipe(true);
  }, { passive: false });

  // ---- keyboard: with no cursor in a task, the arrow keys move a highlight from task to task (instead of
  // scrolling the page). From there:  right = cursor at the end of the task, left = at the start, enter = edit,
  // space = tick, delete = delete, tab / shift+tab = sub-task, alt+up / alt+down = move it, alt+shift+f = flag,
  // esc = let go. Esc inside a task comes back to the highlight, so you can go round without the mouse.
  let sel = null;
  let hintEl = null;
  const tasks = () => blocks.filter((x) => x.t === 'todo');
  function showHint() {
    if (!hintEl) {
      hintEl = h('div', { class: 'kbd-hint', 'aria-hidden': 'true' });
      hintEl.innerHTML = '<kbd>↑</kbd><kbd>↓</kbd> select <i>·</i> <kbd>space</kbd> tick <i>·</i> <kbd>enter</kbd> or <kbd>→</kbd> edit <i>·</i> <kbd>←</kbd> start <i>·</i> <kbd>del</kbd> delete <i>·</i> <kbd>tab</kbd> sub-task <i>·</i> <kbd>alt</kbd>+<kbd>↑↓</kbd> move <i>·</i> <kbd>esc</kbd> done';
    }
    if (!hintEl.isConnected) document.body.append(hintEl);
    document.body.classList.add('kbd-on');
  }
  function clearSel() {
    if (sel) els.get(sel)?.classList.remove('kbd-sel');
    sel = null;
    hintEl?.remove();
    document.body.classList.remove('kbd-on');
  }
  function select(id) {
    const el = els.get(id);
    if (!el || !byId.get(id)) return clearSel();
    if (sel && sel !== id) els.get(sel)?.classList.remove('kbd-sel');
    sel = id;
    el.classList.add('kbd-sel');
    const a = document.activeElement;
    if (a && a !== document.body && a.blur) a.blur();
    getSelection().removeAllRanges();
    el.scrollIntoView({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' });
    showHint();
  }
  const editing = (a) => a && a !== document.body && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName));
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || !list.isConnected) return;
    if (editing(document.activeElement) || document.querySelector('.modal-back, .pal-back, .findbar')) return;
    const ts = tasks();
    if (!ts.length) return;
    const k = e.key;
    const cur = sel && byId.get(sel) && byId.get(sel).t === 'todo' ? byId.get(sel) : null;
    const go = (b) => { e.preventDefault(); select(b.id); };
    if ((k === 'ArrowDown' || k === 'ArrowUp') && !e.shiftKey && !e.altKey) {
      if (!cur) return go(k === 'ArrowDown' ? ts[0] : ts[ts.length - 1]);
      const i = ts.indexOf(cur);
      if (k === 'ArrowDown') return go(ts[Math.min(i + 1, ts.length - 1)]);
      if (i === 0) { e.preventDefault(); clearSel(); document.querySelector('.qadd')?.focus(); return; } // up from the first task: the "Add a task" line
      return go(ts[i - 1]);
    }
    if (k === 'Home' || k === 'End') return go(k === 'Home' ? ts[0] : ts[ts.length - 1]);
    if (!cur) return;
    const onButton = e.target?.closest?.('button, a');
    if (k === 'Escape') { e.preventDefault(); return clearSel(); }
    if (k === 'ArrowRight' || k === 'ArrowLeft' || (k === 'Enter' && !onButton)) {
      e.preventDefault();
      const id = cur.id;
      clearSel();
      focusBlock(id, k === 'ArrowLeft' ? 'start' : 'end');
      return;
    }
    if (k === ' ' && !onButton) { e.preventDefault(); els.get(cur.id)?.querySelector('input[type=checkbox]')?.click(); return; }
    if (k === 'Delete' || k === 'Backspace') {
      e.preventDefault();
      const i = ts.indexOf(cur);
      deleteTask(cur);
      const left = tasks();
      if (left.length) select(left[Math.min(i, left.length - 1)].id); else clearSel();
      return;
    }
    if (k === 'Tab') {
      e.preventDefault();
      tab(cur, e.shiftKey);
      if (editing(document.activeElement)) clearSel(); // a new sub-task took the cursor
      return;
    }
    if (e.altKey && (k === 'ArrowUp' || k === 'ArrowDown')) {
      e.preventDefault();
      moveBy(cur, k === 'ArrowUp' ? -1 : 1);
      setTimeout(() => els.get(cur.id)?.scrollIntoView({ block: 'nearest' }), 260);
      return;
    }
    if (e.altKey && e.shiftKey && k.toLowerCase() === 'f') { e.preventDefault(); toggleImportant(cur); }
  });
  document.addEventListener('focusin', (e) => { if (sel && editing(e.target)) clearSel(); }); // a cursor anywhere ends the highlight
  document.addEventListener('pointerdown', (e) => { if (sel && !e.target.closest?.('.kbd-hint')) clearSel(); }, true);

  // a flagged task shows a red bar (CSS); there are no buttons on a task row: everything is keys, drag and swipe
  function decorate(el, b) {
    el.classList.toggle('imp', !!b.i);
  }

  // delete a task (the Delete key on a highlighted task), and with a main task its sub-tasks too
  function deleteTask(b) {
    const gone = (b.n || 0) === 0 ? family(b) : [b];
    gone.forEach((m) => cancelFlush(m.id));
    flip(list, () => { for (const m of gone) removeBlock(m.id); });
  }
  const cancelFlush = (id) => flushTimer(id);

  // ---- ticking: a main task and its sub-tasks go together
  //   tick (or untick) a main task -> all its sub-tasks follow;  every sub-task ticked -> the main task ticks itself;
  //   a sub-task unticked -> the main task unticks.  A main task with no sub-tasks is on its own.
  function setChecked(m, v) {
    if (!!m.c === v) return;
    m.c = v;
    const el = els.get(m.id);
    el?.classList.toggle('done', v);
    const cb = el?.querySelector('input[type=checkbox]');
    if (cb) {
      cb.checked = v;
      if (v) { cb.classList.add('pop'); setTimeout(() => cb.classList.remove('pop'), 400); }
    }
    sendBlock(m, prevId(m.id));
  }
  function syncChecks(b) {
    if ((b.n || 0) === 0) {
      for (const sub of family(b).slice(1)) setChecked(sub, !!b.c);
    } else {
      let main = null;
      for (let j = idx(b.id) - 1; j >= 0; j--) { const x = blocks[j]; if (x.t === 'todo' && !(x.n > 0)) { main = x; break; } if (!LISTY.has(x.t)) break; }
      if (main) setChecked(main, family(main).slice(1).every((s) => s.c));
    }
    changedSoon();
  }

  // ---- sub-tasks: one level only (a sub-task cannot have sub-tasks of its own)
  const isEmpty = (b) => !String(b.x || '').trim();
  function setLevel(b, n) {
    flushTimer(b.id);
    b.n = n;
    els.get(b.id)?.style.setProperty('--ind', n);
    sendBlock(b, prevId(b.id));
    renumber();
    changedSoon();
  }
  // Tab:  a task with text gets a new empty sub-task right under it (and the cursor goes there);
  //       an empty task is nested under the task above.   Shift+Tab: a sub-task goes back to a main task.
  function tab(b, back = false) {
    read(b);
    const n = b.n || 0;
    if (back) { if (n > 0) setLevel(b, 0); return; }
    if (n > 0) return; // already a sub-task: no deeper
    if (isEmpty(b)) {
      const above = blocks[idx(b.id) - 1];
      if (above && above.t === 'todo') setLevel(b, 1);
      return;
    }
    const fam = family(b);
    const nb = { id: newId(), t: 'todo', c: false, n: 1, x: '' };
    flip(list, () => insertAfter(nb, fam[fam.length - 1].id));
    focusBlock(nb.id, 0);
    changedSoon();
  }


  return { decorate, toggleImportant, moveTo, moveBy, family, tab, syncChecks, select, selectFirst: () => { const t = tasks()[0]; if (t) select(t.id); } };
}

shortcut('To-do pages', 'tab', 'On a task with text: add a sub-task under it. On an empty task: nest it under the task above');
shortcut('To-do pages', 'shift+tab', 'Turn a sub-task back into a main task');
shortcut('To-do pages', 'alt+up / alt+down', 'Move the task you are in up or down (its sub-tasks go with it)');
shortcut('To-do pages', 'alt+shift+f', 'Flag the task as important: it jumps to the top, with a red bar');
shortcut('To-do pages', 'enter', 'In the "Add a task" line: add the task at the top (start with !! for important)');
shortcut('To-do pages', 'swipe right / left', 'Slide a task right: it becomes a sub-task of the task above. Slide it left: a main task again (finger, or drag sideways with the mouse on a task you are not typing in)');
shortcut('To-do pages', 'two fingers right / left', 'On a trackpad: slide two fingers sideways over a task to make it a sub-task, or a main task again');
shortcut('To-do pages', 'alt + two fingers up / down', 'On a trackpad: move the task under the pointer. Let go of alt to drop it');
shortcut('To-do pages', 'press and drag', 'Move a task: press on it and drag up or down (mouse)');
shortcut('To-do pages', 'press and hold', 'On a phone: hold a task for a moment, then drag');
shortcut('To-do pages', 'backspace', 'Empty a task and it goes a few seconds later (holding it stays on that task)');

shortcut('To-do pages', 'up / down', 'With no cursor in a task: highlight the previous / next task (the page does not scroll). From the first task, up goes to "Add a task"; in "Add a task", down goes to the first task');
shortcut('To-do pages', 'right / enter', 'On a highlighted task: put the cursor at the end of it');
shortcut('To-do pages', 'left', 'On a highlighted task: put the cursor at the start of it');
shortcut('To-do pages', 'esc', 'In a task: back to the highlight. On a highlighted task: let go');
shortcut('To-do pages', 'space', 'On a highlighted task: tick or untick it');
shortcut('To-do pages', 'delete', 'On a highlighted task: delete it (ctrl+z brings it back)');
shortcut('To-do pages', 'home / end', 'Highlight the first / last task');
