// To-do pages: any page with "todo" in its name.
//   * ticking an item leaves it on the page for the rest of the day
//   * at 3:00 AM (India time unless changed: the `todo tz` / `todo hour` commands) every ticked item
//     is taken off the page and kept in that page's task history (the history button, to-do pages only)
// The room (src/room.js) calls these; they hold no state of their own.

export const isTodo = (slug) => /todo/i.test(String(slug || ''));
// A to-do page is one whose type is "todo", or (older pages) a plain note with "todo" in its name.
export const isTodoDoc = (slug, lang) => lang === 'todo' || (isTodo(slug) && (!lang || lang === 'md' || lang === 'note'));

export const DEFAULT_TZ = 'Asia/Kolkata';
export const DEFAULT_HOUR = 3;
export const HISTORY_MAX = 5000;
const DAY = 86_400_000;

export const validTz = (tz) => {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return typeof tz === 'string' && tz.length < 60; } catch { return false; }
};

// how far the wall clock in `tz` is ahead of UTC at this moment, in ms
function offsetAt(ms, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
    .formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}
// the UTC moment when the clock in `tz` reads hour:00 on that calendar day
function localToUtc(y, m, d, hour, tz) {
  const guess = Date.UTC(y, m - 1, d, hour);
  return guess - offsetAt(guess - offsetAt(guess, tz), tz);
}
const dayOf = (ms, tz) => { const l = new Date(ms + offsetAt(ms, tz)); return [l.getUTCFullYear(), l.getUTCMonth() + 1, l.getUTCDate()]; };

// the most recent time the clock in `tz` read hour:00
export function lastCutoff(now, tz = DEFAULT_TZ, hour = DEFAULT_HOUR) {
  let [y, m, d] = dayOf(now, tz);
  let c = localToUtc(y, m, d, hour, tz);
  if (c > now) { const p = new Date(Date.UTC(y, m - 1, d - 1)); c = localToUtc(p.getUTCFullYear(), p.getUTCMonth() + 1, p.getUTCDate(), hour, tz); }
  return c;
}
export function nextCutoff(now, tz = DEFAULT_TZ, hour = DEFAULT_HOUR) {
  const last = lastCutoff(now, tz, hour);
  const [y, m, d] = dayOf(last, tz);
  const n = new Date(Date.UTC(y, m - 1, d + 1));
  return Math.max(last + DAY / 2, localToUtc(n.getUTCFullYear(), n.getUTCMonth() + 1, n.getUTCDate(), hour, tz));
}

// Remember when each ticked item was first seen ticked (chk: { blockId: ms }); forget the rest.
export function trackChecked(blocks, chk, now) {
  const seen = new Set();
  let changed = false;
  for (const b of blocks) {
    if (b.t !== 'todo' || !b.c) continue;
    seen.add(b.id);
    if (!(b.id in chk)) { chk[b.id] = now; changed = true; }
  }
  for (const id of Object.keys(chk)) if (!seen.has(id)) { delete chk[id]; changed = true; }
  return changed;
}

// The ticked items that were ticked before the last cutoff, as history entries.
// A ticked sub-task waits for its ticked main task: they go to the history together.
export function dueItems(blocks, chk, now, tz = DEFAULT_TZ, hour = DEFAULT_HOUR) {
  const cut = lastCutoff(now, tz, hour);
  const due = (b) => b.t === 'todo' && b.c && (chk[b.id] ?? now) < cut;
  const out = [];
  let main = null;
  for (const b of blocks) {
    if (b.t === 'todo' && !(b.n > 0)) main = b;
    else if (b.t !== 'todo' && !['li', 'ol'].includes(b.t)) main = null;
    if (!due(b)) continue;
    if (b.t === 'todo' && b.n > 0 && main && main.c && !due(main)) continue;
    out.push({ id: b.id, x: b.x || '', n: b.n || 0, i: !!b.i, done: chk[b.id] ?? cut - 1 });
  }
  return out;
}
