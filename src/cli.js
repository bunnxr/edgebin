// curl shortcuts and request-body parsing shared with the JSON API.
//   POST /        curl --data-binary @file  -> new random paste, prints its URL
//   PUT  /<page>  curl -T file              -> create or replace a named page

import { cfg, text, userOf, requireAuth, normSlug, randomId, HttpError } from './util.js';
import { roomCall, dirCall } from './rooms.js';
import { HOMES } from '../public/assets/doc.js';

export const pathOf = (slug) => '/' + (slug === 'index' ? '' : slug);

export async function readInput(request, url) {
  const ct = request.headers.get('content-type') || '';
  const q = url.searchParams;
  let input = {};
  if (ct.includes('application/json')) {
    try {
      input = await request.json();
    } catch {
      throw new HttpError(400, 'invalid JSON body');
    }
    if (!input || typeof input !== 'object') throw new HttpError(400, 'invalid JSON body');
  } else {
    input.content = await request.text();
  }
  // query params work for both (handy from curl)
  for (const [k, alias] of [['title'], ['lang'], ['visibility', 'vis'], ['expires', 'exp'], ['burn']]) {
    const v = q.get(k) ?? (alias ? q.get(alias) : null);
    if (v !== null && input[k] === undefined) input[k] = v;
  }
  if (input.burn === 'false' || input.burn === '0') input.burn = false;
  return input;
}

// a page made without a name goes in the folder of the person who made it
export async function newRandomSlug(env, user) {
  const home = HOMES[user] ? HOMES[user] + '/' : '';
  for (let i = 0; i < 5; i++) {
    const s = home + randomId(6);
    if (!(await dirCall(env, 'has', { slug: s })).exists) return s;
  }
  return home + randomId(10);
}

// Every write goes through the page's room, so people editing it live see it at once.
export const writePage = (env, slug, input, opts) => roomCall(env, slug, 'write', { input, as: opts?.author || '', ...opts });

export async function cliCreate(request, env, url) {
  const user = await userOf(request, env);
  requireAuth(!!user);
  const input = await readInput(request, url);
  if (!input.content) return text('empty body\n', 400);
  const slug = await newRandomSlug(env, user);
  await writePage(env, slug, input, { createOnly: true, author: user });
  return text(`${url.origin}/${slug}\n`, 201);
}

export async function cliPut(request, env, url, ref) {
  cfg(env);
  const user = await userOf(request, env);
  requireAuth(!!user);
  const slug = normSlug(ref);
  if (!slug) return text('invalid page name\n', 400);
  const input = await readInput(request, url);
  const r = await writePage(env, slug, input, { author: user });
  return text(`${url.origin}${pathOf(slug)}  (rev ${r.meta.r})\n`, r.created ? 201 : 200);
}
