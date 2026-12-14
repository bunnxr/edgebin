// Image uploads on R2, served through the edge cache.

import { HttpError, json, randomId } from './util.js';
import { dirCall } from './rooms.js';

const ID_ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
const MIME = {
  png: 'image/png',
  jpg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
};
const FILE_RE = /^([A-Za-z0-9]{6,32})\.(png|jpg|gif|webp|avif|svg|bmp|ico)$/;
const IMMUTABLE = 'public, max-age=31536000, immutable';

// The images a page's text points at (/i/<id>.<ext>, also as a full address), as a Set of file names.
export function imageFiles(text) {
  const out = new Set();
  for (const m of String(text || '').matchAll(/\/i\/([A-Za-z0-9]{6,32}\.(?:png|jpg|gif|webp|avif|svg|bmp|ico))/g)) out.add(m[1]);
  return out;
}

// Trust the bytes, not the client's Content-Type.
function sniff(b) {
  const at = (i, ...xs) => xs.every((x, k) => b[i + k] === x);
  if (at(0, 0x89, 0x50, 0x4e, 0x47)) return 'png';
  if (at(0, 0xff, 0xd8, 0xff)) return 'jpg';
  if (at(0, 0x47, 0x49, 0x46, 0x38)) return 'gif';
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'webp';
  if (at(4, 0x66, 0x74, 0x79, 0x70) && (at(8, 0x61, 0x76, 0x69, 0x66) || at(8, 0x61, 0x76, 0x69, 0x73))) return 'avif';
  if (at(0, 0x42, 0x4d)) return 'bmp';
  if (at(0, 0x00, 0x00, 0x01, 0x00)) return 'ico';
  const head = new TextDecoder().decode(b.subarray(0, 1024)).replace(/^﻿/, '').trimStart();
  if ((head.startsWith('<?xml') || head.startsWith('<svg') || head.startsWith('<!--')) && head.includes('<svg')) return 'svg';
  return null;
}

const cleanName = (n) => String(n || 'image').replace(/[^\w.\- ]+/g, '').slice(0, 80) || 'image';

export async function upload(request, env, url, maxMB, by = '') {
  const max = maxMB * 1024 * 1024;
  const len = Number(request.headers.get('content-length') || 0);
  if (len > max) throw new HttpError(413, `file too large (max ${maxMB} MB)`);
  const buf = new Uint8Array(await request.arrayBuffer());
  if (!buf.length) throw new HttpError(400, 'empty body');
  if (buf.length > max) throw new HttpError(413, `file too large (max ${maxMB} MB)`);

  const ext = sniff(buf);
  if (!ext) throw new HttpError(415, 'not an image (png, jpg, gif, webp, avif, svg, bmp, ico)');

  const name = cleanName(url.searchParams.get('name') || request.headers.get('x-filename'));
  const id = randomId(10, ID_ALPHA);
  const key = `img/${id}.${ext}`;
  await env.BUCKET.put(key, buf, {
    httpMetadata: { contentType: MIME[ext], cacheControl: IMMUTABLE },
    customMetadata: { name, uploaded: String(Date.now()), by: String(by).slice(0, 24) },
  });
  const path = `/i/${id}.${ext}`;
  const alt = name.replace(/\.[a-z0-9]+$/i, '');
  return json(
    { key, path, url: url.origin + path, markdown: `![${alt}](${path})`, size: buf.length, type: MIME[ext] },
    { status: 201 },
  );
}

export async function serve(request, env, ctx, file) {
  const m = file.match(FILE_RE);
  if (!m) return new Response('not found', { status: 404 });
  const ext = m[2];
  const cache = caches.default;
  const cacheKey = new Request(new URL(`/i/${file}`, request.url).toString(), { method: 'GET' });

  let res = await cache.match(cacheKey);
  if (!res) {
    const obj = await env.BUCKET.get(`img/${file}`);
    if (!obj) return new Response('not found', { status: 404, headers: { 'cache-control': 'public, max-age=60' } });
    const headers = new Headers();
    obj.writeHttpMetadata(headers);
    headers.set('content-type', MIME[ext]);
    headers.set('etag', obj.httpEtag);
    headers.set('cache-control', IMMUTABLE);
    headers.set('content-length', String(obj.size));
    headers.set('access-control-allow-origin', '*');
    if (ext === 'svg') headers.set('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    res = new Response(obj.body, { headers });
    ctx.waitUntil(cache.put(cacheKey, res.clone()));
  }

  const inm = request.headers.get('if-none-match');
  if (inm && inm === res.headers.get('etag')) {
    return new Response(null, { status: 304, headers: { etag: inm, 'cache-control': IMMUTABLE } });
  }
  if (request.method === 'HEAD') return new Response(null, { status: res.status, headers: res.headers });
  return res;
}

export async function list(env) {
  const out = [];
  let cursor;
  do {
    const res = await env.BUCKET.list({ prefix: 'img/', cursor, limit: 1000, include: ['customMetadata'] });
    for (const o of res.objects) {
      const file = o.key.slice(4);
      out.push({
        file,
        path: `/i/${file}`,
        name: o.customMetadata?.name || file,
        by: o.customMetadata?.by || '',
        size: o.size,
        uploaded: o.uploaded ? new Date(o.uploaded).getTime() : Number(o.customMetadata?.uploaded || 0),
      });
    }
    cursor = res.truncated ? res.cursor : null;
  } while (cursor && out.length < 10000);
  out.sort((a, b) => b.uploaded - a.uploaded);
  return out;
}

// Images no page uses any more. Uploads from the last hour are left alone (they may be on their way
// into a note). dry = list them without deleting.
export async function prune(env, request, dry) {
  const all = await list(env);
  const old = all.filter((i) => Date.now() - i.uploaded > 3600_000);
  const { unused } = await dirCall(env, 'img-unused', { files: old.map((i) => i.file) });
  const set = new Set(unused);
  const gone = old.filter((i) => set.has(i.file));
  if (!dry) {
    for (const i of gone) {
      await env.BUCKET.delete(`img/${i.file}`);
      await caches.default.delete(new Request(new URL(`/i/${i.file}`, request.url).toString())).catch(() => {});
    }
  }
  return json({ dry: !!dry, images: gone, bytes: gone.reduce((n, i) => n + i.size, 0), kept: all.length - gone.length });
}

export async function remove(env, request, file) {
  if (!FILE_RE.test(file)) throw new HttpError(400, 'bad image name');
  await env.BUCKET.delete(`img/${file}`);
  await caches.default.delete(new Request(new URL(`/i/${file}`, request.url).toString()));
  return json({ deleted: file });
}
