// Comparing two texts line by line. Shared by the Worker (src/store.js keeps old versions as small patches) and the
// browser (js/history.js shows what a version changed). Works on any two lists of strings.

// The steps that turn `a` into `b`: [' ', n] keep n, ['-', n] drop n of a's, ['+', n] take n of b's.
// Shortest answer (Myers) up to `max` changed lines; past that, lines that occur once on both sides hold it together.
export function diffList(a, b, max = 1500) {
  const ids = new Map();
  const num = (s) => { let n = ids.get(s); if (n === undefined) ids.set(s, (n = ids.size)); return n; };
  const A = Int32Array.from(a, num);
  const B = Int32Array.from(b, num);
  const out = [];
  const push = (t, n) => { if (!n) return; const l = out[out.length - 1]; if (l && l[0] === t) l[1] += n; else out.push([t, n]); };
  range(A, B, 0, A.length, 0, B.length, max, push, true);
  return tidy(out, A, B);
}

function range(A, B, a0, a1, b0, b1, max, push, anchors) {
  let head = 0;
  while (a0 + head < a1 && b0 + head < b1 && A[a0 + head] === B[b0 + head]) head++;
  a0 += head; b0 += head;
  let tail = 0;
  while (a1 - tail > a0 && b1 - tail > b0 && A[a1 - tail - 1] === B[b1 - tail - 1]) tail++;
  a1 -= tail; b1 -= tail;
  push(' ', head);
  if (a0 === a1 || b0 === b1) { push('-', a1 - a0); push('+', b1 - b0); }
  else if (!myers(A, B, a0, a1, b0, b1, max, push)) {
    let i = a0;
    let j = b0;
    for (const [x, y] of anchors ? unique(A, B, a0, a1, b0, b1) : []) {
      range(A, B, i, x, j, y, 200, push, false);
      push(' ', 1);
      i = x + 1;
      j = y + 1;
    }
    if (i > a0) range(A, B, i, a1, j, b1, 200, push, false);
    else { push('-', a1 - a0); push('+', b1 - b0); }
  }
  push(' ', tail);
}

function myers(A, B, a0, a1, b0, b1, max, push) {
  const n = a1 - a0;
  const m = b1 - b0;
  const lim = Math.min(n + m, max);
  const V = new Int32Array(2 * lim + 3);
  const o = lim + 1;
  const trace = [];
  let d = 0;
  search: for (; ; d++) {
    if (d > lim) return false;
    trace.push(V.slice(o - d - 1, o + d + 2)); // what V held before this round, diagonals -d-1 .. d+1
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && V[o + k - 1] < V[o + k + 1]) ? V[o + k + 1] : V[o + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && A[a0 + x] === B[b0 + y]) { x++; y++; }
      V[o + k] = x;
      if (x >= n && y >= m) break search;
    }
  }
  const steps = []; // walked from the end back to the start
  let x = n;
  let y = m;
  for (; d > 0; d--) {
    const T = trace[d];
    const at = (k) => T[k + d + 1];
    const k = x - y;
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
    const px = at(down ? k + 1 : k - 1);
    const py = px - (down ? k + 1 : k - 1);
    steps.push([' ', x - (down ? px : px + 1)], [down ? '+' : '-', 1]);
    x = px;
    y = py;
  }
  push(' ', x);
  for (let i = steps.length - 1; i >= 0; i--) push(...steps[i]);
  return true;
}

// lines found exactly once on both sides, in the longest order both sides agree on
function unique(A, B, a0, a1, b0, b1) {
  const seen = new Map();
  for (let i = a0; i < a1; i++) { const e = seen.get(A[i]); if (e) e.n++; else seen.set(A[i], { n: 1, m: 0, i, j: 0 }); }
  for (let j = b0; j < b1; j++) { const e = seen.get(B[j]); if (e) { e.m++; e.j = j; } }
  const all = [...seen.values()].filter((e) => e.n === 1 && e.m === 1);
  const piles = [];
  for (const e of all) {
    let lo = 0;
    let hi = piles.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (piles[mid].j < e.j) lo = mid + 1; else hi = mid; }
    e.back = piles[lo - 1];
    piles[lo] = e;
  }
  const out = [];
  for (let e = piles[piles.length - 1]; e; e = e.back) out.push([e.i, e.j]);
  return out.reverse();
}

// In each changed stretch the removed lines come first, then the added ones. A stretch that only adds (or only removes)
// slides down while that says the same thing: a new function then starts at its own first line, not at the last "}" above.
function tidy(steps, A, B) {
  const runs = []; // { keep, del, add }: keep lines, then a change
  for (const [t, n] of steps) {
    if (t === ' ') runs.push({ keep: n, del: 0, add: 0 });
    else { if (!runs.length) runs.push({ keep: 0, del: 0, add: 0 }); runs[runs.length - 1][t === '-' ? 'del' : 'add'] += n; }
  }
  let i = 0;
  let j = 0;
  runs.forEach((r, at) => {
    i += r.keep;
    j += r.keep;
    const next = runs[at + 1];
    if (next && !r.del !== !r.add) {
      const [L, s, n] = r.del ? [A, i, r.del] : [B, j, r.add];
      let by = 0;
      while (by < next.keep && L[s + by] === L[s + by + n]) by++;
      if (by === next.keep && (next.del || next.add)) by = 0; // would run into the next change
      r.keep += by; next.keep -= by; i += by; j += by;
    }
    i += r.del;
    j += r.add;
  });
  const out = [];
  const push = (t, n) => { if (!n) return; const l = out[out.length - 1]; if (l && l[0] === t) l[1] += n; else out.push([t, n]); };
  for (const r of runs) { push(' ', r.keep); push('-', r.del); push('+', r.add); }
  return out;
}

// [added, removed]: how many of b's lines are new and how many of a's are gone, not counting empty ones
export function countDiff(steps, a, b, blank = (l) => !l.trim()) {
  const c = [0, 0];
  let i = 0;
  let j = 0;
  for (const [t, n] of steps) {
    if (t === '+') for (let k = 0; k < n; k++) c[0] += blank(b[j + k]) ? 0 : 1;
    if (t === '-') for (let k = 0; k < n; k++) c[1] += blank(a[i + k]) ? 0 : 1;
    if (t !== '+') i += n;
    if (t !== '-') j += n;
  }
  return c;
}

// ---- patches: only what is needed to get `to` back out of `from`
// JSON list: 12 = copy 12 lines, -3 = skip 3 lines, ["…"] = these lines.
export function makePatch(from, to) {
  const b = to.split('\n');
  const steps = diffList(from.split('\n'), b);
  let j = 0;
  const p = steps.map(([t, n]) => { if (t === '-') return -n; j += n; return t === ' ' ? n : b.slice(j - n, j); });
  return { patch: JSON.stringify(p), steps };
}
export function applyPatch(from, patch) {
  const a = from.split('\n');
  const out = [];
  let i = 0;
  for (const p of JSON.parse(patch)) {
    if (Array.isArray(p)) for (const l of p) out.push(l);
    else if (p < 0) i -= p;
    else for (const end = i + p; i < end; i++) out.push(a[i]);
  }
  return out.join('\n');
}
