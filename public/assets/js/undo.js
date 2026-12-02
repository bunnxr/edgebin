// Undo / redo for the editors (ctrl+z, ctrl+shift+z, ctrl+y). The browser's own undo can't be
// used: it is wiped whenever someone else's edit lands, and it doesn't know about lines being
// split, joined or pasted as blocks. Both histories only ever undo YOUR edits: what other people
// changed in the meantime stays.
//
//   codeHistory()  for the code editor: each step stores the inverse ops of your edit, and
//                  other people's ops are transformed into the stored steps as they arrive.
//   noteHistory()  for notes: each step is a snapshot of the lines before your edit; other
//                  people's line changes are written into every stored snapshot.

import * as DOC from '../doc.js';

const MAX = 300; // steps kept
const IDLE = 700; // ms of pause that starts a new step
const SPAN = 2500; // a step never covers more than this much continuous typing

// ------------------------------------------------------------------ code
// The ops that undo `ops` (applied in order to `before`).
export function inverse(ops, before) {
  let s = before;
  const inv = [];
  for (const o of ops) {
    inv.unshift(DOC.isIns(o) ? { p: o.p, d: o.i.length } : { p: o.p, i: s.slice(o.p, o.p + o.d) });
    s = DOC.applyOp(s, o);
  }
  return inv;
}

// Rewrite a sequence of ops so it applies after the concurrent op r; also returns r moved past it.
function past(ops, r) {
  const out = [];
  for (const o of ops) {
    out.push(DOC.xform(o, r, false));
    r = DOC.xform(r, o, true);
  }
  return [out, r];
}

export function codeHistory() {
  const undo = [];
  const redo = [];
  let lastT = 0;
  let startT = 0;
  let kind = '';

  return {
    // you changed the text: `ops` turned `before` into the current text
    local(ops, before, sel, inputType = '') {
      if (!ops.length) return;
      const now = Date.now();
      const k = /delete/i.test(inputType) ? 'del' : /paste|drop|cut|history/i.test(inputType) ? 'big' : 'ins';
      const inv = inverse(ops, before);
      const top = undo[undo.length - 1];
      if (top && k !== 'big' && k === kind && now - lastT < IDLE && now - startT < SPAN) top.inv = inv.concat(top.inv);
      else {
        undo.push({ inv, sel });
        if (undo.length > MAX) undo.shift();
        startT = now;
      }
      kind = k;
      lastT = now;
      redo.length = 0;
    },
    // someone else's op, already applied to the text
    remote(o) {
      for (const stack of [undo, redo]) {
        let r = o;
        for (let i = stack.length - 1; i >= 0; i--) [stack[i].inv, r] = past(stack[i].inv, r);
      }
    },
    // take one step; `apply(ops)` applies them and returns what it really applied
    undo(apply, before, sel) { return step(undo, redo, apply, before, sel); },
    redo(apply, before, sel) { return step(redo, undo, apply, before, sel); },
    clear() { undo.length = 0; redo.length = 0; },
  };

  function step(from, to, apply, before, sel) {
    const e = from.pop();
    if (!e) return null;
    const done = apply(e.inv);
    to.push({ inv: inverse(done, before), sel });
    kind = '';
    return { ops: done, sel: e.sel };
  }
}

// Clamp ops to a text of length n (after concurrent edits a stored op can reach past the end).
export function clampOps(ops, s) {
  const out = [];
  for (const o of ops) {
    const p = Math.min(o.p, s.length);
    const c = DOC.isIns(o) ? { p, i: o.i } : { p, d: Math.max(0, Math.min(o.d, s.length - p)) };
    if (DOC.isIns(c) ? !c.i : !c.d) continue;
    out.push(c);
    s = DOC.applyOp(s, c);
  }
  return out;
}

// ------------------------------------------------------------------ notes
const plain = (b) => {
  const o = { ...b };
  delete o._up;
  delete o._local;
  return o;
};
// a block message (bset / bdel) applied to a list of blocks
function applyMsg(arr, m) {
  if (m.t === 'bdel') {
    const i = arr.findIndex((b) => b.id === m.id);
    if (i >= 0) arr.splice(i, 1);
    return;
  }
  const nb = plain(m.b);
  const i = arr.findIndex((b) => b.id === nb.id);
  if (i >= 0) { arr[i] = nb; return; }
  const a = m.after ? arr.findIndex((b) => b.id === m.after) : -1;
  if (m.after && a < 0) arr.push(nb);
  else arr.splice(a + 1, 0, nb);
}
export const sameBlock = (a, b) =>
  a.t === b.t && (a.x ?? '') === (b.x ?? '') && !!a.c === !!b.c && (a.n | 0) === (b.n | 0) &&
  (a.l ?? '') === (b.l ?? '') && (a.s ?? '') === (b.s ?? '') && (a.a ?? '') === (b.a ?? '');

export function noteHistory(blocks) {
  let base = blocks.filter((b) => !b._local && !b._up).map(plain); // the lines as last sent
  const undo = [];
  const redo = [];
  let lastT = 0;
  let startT = 0;
  let open = false;
  let replaying = false;
  const copy = () => base.map(plain);

  return {
    // you sent a line change (bset / bdel)
    local(m) {
      if (!m) return;
      if (!replaying) {
        const now = Date.now();
        if (!open || now - lastT > IDLE || now - startT > SPAN) {
          undo.push({ blocks: copy() });
          if (undo.length > MAX) undo.shift();
          startT = now;
          open = true;
        }
        lastT = now;
        redo.length = 0;
      }
      applyMsg(base, m);
    },
    // a line change from someone else
    remote(m) {
      applyMsg(base, m);
      for (const e of undo) applyMsg(e.blocks, m);
      for (const e of redo) applyMsg(e.blocks, m);
    },
    // the next edit starts a new step (e.g. after Enter, or a click elsewhere)
    cut() { open = false; },
    undo(restore) { return step(undo, redo, restore); },
    redo(restore) { return step(redo, undo, restore); },
    clear() { undo.length = 0; redo.length = 0; base = copy(); },
  };

  function step(from, to, restore) {
    const e = from.pop();
    if (!e) return false;
    to.push({ blocks: copy() });
    open = false;
    replaying = true;
    try { restore(e.blocks); } finally { replaying = false; }
    return true;
  }
}
