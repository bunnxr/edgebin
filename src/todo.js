// To-do pages: any page with "todo" in its name.
//   * ticking an item leaves it on the page for the rest of the day
//   * at 3:00 AM India time (21:30 UTC) every ticked item is taken off the page and kept in that
//     page's task history (shown by the history button in the browser, only on to-do pages)
// The room (src/room.js) calls these; they hold no state of their own.

export const isTodo = (slug) => /todo/i.test(String(slug || ''));

const DAY = 86_400_000;
const CUT = 21.5 * 3_600_000; // 03:00 IST = 21:30 UTC, as ms into the UTC day
export const lastCutoff = (now) => Math.floor((now - CUT) / DAY) * DAY + CUT;
export const nextCutoff = (now) => lastCutoff(now) + DAY;
export const HISTORY_MAX = 5000;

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

// The ticked items that were ticked before the last 3 AM cutoff, as history entries.
export function dueItems(blocks, chk, now) {
  const cut = lastCutoff(now);
  return blocks.filter((b) => b.t === 'todo' && b.c && (chk[b.id] ?? now) < cut).map((b) => ({ id: b.id, x: b.x || '', n: b.n || 0, done: chk[b.id] ?? cut - 1 }));
}
