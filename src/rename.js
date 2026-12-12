// After a page is renamed, links to it in other notes are rewritten so they keep working:
// [[old]], [[old|label]] and [label](/old) become the new name. Uses the same live block edits
// as the MCP server, so open tabs update without losing what is being typed.

import { roomCall, dirCall } from './rooms.js';

export async function relink(env, from, to, author = '') {
  const { slugs } = await dirCall(env, 'refs', { q: from, as: author });
  let pages = 0;
  for (const slug of slugs) {
    if (slug === from) continue;
    try {
      const r = await roomCall(env, slug, 'edit', { edit: { op: 'relink', from, to }, author, as: author });
      if (r.changed) pages++;
    } catch {
      // code or plain-text pages have no links to fix
    }
  }
  return pages;
}
