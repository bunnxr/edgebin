// Minimal in-memory stand-ins for KV, R2, Cache API and static assets, so the Worker can be
// exercised with plain Node (no wrangler needed). Used by test/smoke.mjs and test/serve.mjs.
import { readFile } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { Room } from '../src/room.js';
import { Directory } from '../src/directory.js';

export class MockKV {
  constructor() { this.m = new Map(); this.ops = { get: 0, put: 0, list: 0, delete: 0 }; }
  _live(k) {
    const e = this.m.get(k);
    if (!e) return null;
    if (e.exp && e.exp * 1000 <= Date.now()) { this.m.delete(k); return null; }
    return e;
  }
  async get(k, opts) { this.ops.get++; const e = this._live(k); if (!e) return null; return (typeof opts === 'object' && opts?.type === 'json') || opts === 'json' ? JSON.parse(e.v) : e.v; }
  async getWithMetadata(k) { this.ops.get++; const e = this._live(k); return e ? { value: e.v, metadata: e.md ?? null } : { value: null, metadata: null }; }
  async put(k, v, o = {}) {
    this.ops.put++;
    if (o.expiration && o.expiration * 1000 < Date.now() + 60000) throw new Error('KV expiration must be >= 60s in the future');
    if (o.metadata && JSON.stringify(o.metadata).length > 1024) throw new Error('KV metadata > 1024 bytes');
    this.m.set(k, { v: String(v), md: o.metadata ?? null, exp: o.expiration || (o.expirationTtl ? Math.floor(Date.now() / 1000) + o.expirationTtl : 0) });
  }
  async delete(k) { this.ops.delete++; this.m.delete(k); }
  async list({ prefix = '', cursor, limit = 1000 } = {}) {
    this.ops.list++;
    const keys = [...this.m.keys()].filter((k) => k.startsWith(prefix) && this._live(k)).sort();
    const start = cursor ? Number(cursor) : 0;
    const slice = keys.slice(start, start + limit);
    const done = start + limit >= keys.length;
    return { keys: slice.map((name) => ({ name, metadata: this.m.get(name).md ?? undefined })), list_complete: done, cursor: done ? undefined : String(start + limit) };
  }
}

export class MockR2 {
  constructor() { this.m = new Map(); }
  async put(key, buf, o = {}) {
    const bytes = new Uint8Array(buf);
    this.m.set(key, { bytes, http: o.httpMetadata || {}, custom: o.customMetadata || {}, uploaded: new Date(), etag: 'e' + bytes.length + '-' + key.length });
    return {};
  }
  async get(key) {
    const o = this.m.get(key);
    if (!o) return null;
    return {
      key, size: o.bytes.length, httpEtag: `"${o.etag}"`, customMetadata: o.custom, uploaded: o.uploaded,
      body: new Blob([o.bytes]).stream(),
      writeHttpMetadata(h) { if (o.http.contentType) h.set('content-type', o.http.contentType); if (o.http.cacheControl) h.set('cache-control', o.http.cacheControl); },
    };
  }
  async delete(key) { this.m.delete(key); }
  async list({ prefix = '' } = {}) {
    const objects = [...this.m.entries()].filter(([k]) => k.startsWith(prefix)).map(([key, o]) => ({ key, size: o.bytes.length, uploaded: o.uploaded, customMetadata: o.custom }));
    return { objects, truncated: false };
  }
}

export class MockCache {
  constructor() { this.m = new Map(); this.hits = 0; }
  async match(req) { const r = this.m.get(typeof req === 'string' ? req : req.url); if (r) { this.hits++; return new Response(r.body, r); } return undefined; }
  async put(req, res) { const body = await res.arrayBuffer(); this.m.set(typeof req === 'string' ? req : req.url, { body, status: res.status, headers: res.headers }); }
  async delete(req) { return this.m.delete(typeof req === 'string' ? req : req.url); }
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
export function mockAssets(dir) {
  return {
    async fetch(req) {
      const p = new URL(req.url).pathname;
      try {
        const body = await readFile(join(dir, p));
        return new Response(body, { headers: { 'content-type': TYPES[extname(p)] || 'application/octet-stream' } });
      } catch { return new Response('not found', { status: 404 }); }
    },
  };
}

// Durable Object storage + namespace stand-ins (no WebSockets: those are tested with wrangler dev).
export class MockStorage {
  constructor() { this.m = new Map(); this.alarm = null; this.writes = 0; }
  async get(k) {
    if (Array.isArray(k)) return new Map(k.filter((x) => this.m.has(x)).map((x) => [x, structuredClone(this.m.get(x))]));
    return this.m.has(k) ? structuredClone(this.m.get(k)) : undefined;
  }
  async put(k, v) {
    if (typeof k === 'object') { for (const [a, b] of Object.entries(k)) await this.put(a, b); return; }
    this.writes++;
    this.m.set(k, structuredClone(v));
  }
  async delete(k) { if (Array.isArray(k)) { let n = 0; for (const x of k) n += this.m.delete(x) ? 1 : 0; return n; } return this.m.delete(k); }
  async deleteAll() { this.m.clear(); }
  async list({ prefix = '', limit = Infinity, startAfter = '' } = {}) {
    return new Map([...this.m.keys()].filter((k) => k.startsWith(prefix) && k > startAfter).sort().slice(0, limit).map((k) => [k, structuredClone(this.m.get(k))]));
  }
  async getAlarm() { return this.alarm; }
  async setAlarm(t) { this.alarm = t; }
  async deleteAlarm() { this.alarm = null; }
}

export class MockNamespace {
  constructor(Class, env) { this.Class = Class; this.env = env; this.objs = new Map(); }
  idFromName(name) { return name; }
  get(id) {
    return {
      fetch: async (url, init) => {
        let o = this.objs.get(id);
        if (!o) {
          const ctx = { storage: new MockStorage(), getWebSockets: () => [], acceptWebSocket() {}, setWebSocketAutoResponse() {} };
          o = new this.Class(ctx, this.env);
          this.objs.set(id, o);
        }
        return o.fetch(new Request(url, init));
      },
    };
  }
}

export function makeEnv(publicDir, extra = {}) {
  globalThis.caches = { default: new MockCache() };
  const env = {
    BUCKET: new MockR2(),
    ASSETS: mockAssets(publicDir),
    CF_VERSION_METADATA: { id: 'test-version' },
    ADMIN_TOKEN: 'test-token-0123456789abcdef',
    SITE_NAME: 'charlie',
    ...extra,
  };
  env.ROOMS = new MockNamespace(Room, env);
  env.DIR = new MockNamespace(Directory, env);
  return env;
}

export function makeCtx() {
  const pending = [];
  return { waitUntil: (p) => pending.push(Promise.resolve(p).catch((e) => console.error('waitUntil', e))), passThroughOnException() {}, flush: () => Promise.all(pending) };
}
