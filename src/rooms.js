// Talking to the Durable Objects from the Worker (and from rooms to the directory).
//   ROOMS: one room per page — holds the page, its revisions and the live editing session.
//   DIR:   one directory — the list of pages (for ls / palette) and their text (for grep).

import { HttpError } from './util.js';

const call = async (stub, action, slug, body) => {
  const r = await stub.fetch('https://do/' + action, {
    method: 'POST',
    headers: { 'x-slug': slug || '', 'content-type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new HttpError(r.status, d.error || `${action} failed`);
  return d;
};

export const roomStub = (env, slug) => env.ROOMS.get(env.ROOMS.idFromName(slug));
export const roomCall = (env, slug, action, body) => call(roomStub(env, slug), action, slug, body);
export const dirCall = (env, action, body) => call(env.DIR.get(env.DIR.idFromName('directory')), action, '', body);
