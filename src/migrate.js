// One-time move off Workers KV. While the old KV binding is still attached:
//   * a room that has never stored its page pulls it (with history) from KV on first use
//   * `migrate` in the terminal (POST /api/migrate) walks every KV page so the page list and search
//     are complete; run it until it says done, then remove the KV binding from wrangler.toml
// Old KV layout: p:<slug> (content + metadata), r:<slug>:<rev> (older revisions).

import { roomCall } from './rooms.js';

export async function legacyDump(KV, slug) {
  const cur = await KV.getWithMetadata('p:' + slug, { type: 'text' });
  if (cur.value === null) return null;
  const meta = cur.metadata || {};
  if (meta.x && meta.x <= Date.now()) return null;
  const revs = [];
  let cursor;
  do {
    const res = await KV.list({ prefix: `r:${slug}:`, cursor });
    for (const k of res.keys) revs.push({ rev: Number(k.name.split(':').pop()), content: await KV.get(k.name), meta: k.metadata || {} });
    cursor = res.list_complete ? null : res.cursor;
  } while (cursor);
  return { content: cur.value, meta, revs };
}

// Moves up to `batch` pages per call (Workers limit sub-requests); returns where to continue.
export async function migrateBatch(env, cursor, batch = 20) {
  if (!env.KV) return { done: true, moved: 0, note: 'no KV binding — nothing to migrate' };
  const res = await env.KV.list({ prefix: 'p:', cursor: cursor || undefined, limit: batch });
  let moved = 0;
  for (const k of res.keys) {
    const r = await roomCall(env, k.name.slice(2), 'import', {});
    if (r.exists) moved++;
  }
  return { done: res.list_complete, cursor: res.list_complete ? null : res.cursor, moved };
}
