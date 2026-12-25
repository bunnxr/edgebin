// Shared helpers: config, responses, auth, slugs.

import { HL_URL } from './assets.js';
import { login } from './guard.js';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const num = (v, d) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : d;
};

// Every value here can be set in the dashboard (Settings -> Variables and Secrets).
// "common" is what used to be called "unlisted" (pages stored with the old name read as common)
export const normVis = (v) => (v === 'unlisted' ? 'common' : v);

export function cfg(env) {
  return {
    siteName: (env.SITE_NAME || 'bunnxr').slice(0, 40),
    maxUploadMB: num(env.MAX_UPLOAD_MB, 25),
    // guests can paste images on the open main page; 0 turns that off
    guestUploadMB: num(env.GUEST_UPLOAD_MB, 12),
    maxPageKB: Math.min(1536, num(env.MAX_PAGE_KB, 1024)), // a room stores values up to 2 MB
    maxFileKB: Math.min(1536, num(env.MAX_PAGE_KB, 1024), num(env.MAX_FILE_KB, 512)), // one file sent with an upload link (files.js)
    maxRevisions: Math.floor(num(env.MAX_REVISIONS, 1000)),
    // new pages are common (any logged-in user; nobody outside the login) unless DEFAULT_VISIBILITY says otherwise
    defaultVisibility: ['public', 'common', 'unlisted', 'private'].includes(env.DEFAULT_VISIBILITY)
      ? normVis(env.DEFAULT_VISIBILITY)
      : 'common',
    hljsUrl: env.HLJS_URL === 'off' ? '' : HL_URL, // "off" disables syntax highlighting
  };
}

const BASE_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'strict-transport-security': 'max-age=31536000', // browsers never try plain http here again
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
};

export function secure(res) {
  const r = new Response(res.body, res);
  for (const [k, v] of Object.entries(BASE_HEADERS)) if (!r.headers.has(k)) r.headers.set(k, v);
  return r;
}

export function json(data, init = {}) {
  return new Response(JSON.stringify(data), {
    ...init,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...(init.headers || {}),
    },
  });
}

export function text(body, status = 200, headers = {}) {
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

export function err(status, message, headers = {}) {
  return json({ error: message }, { status, headers });
}

export function escHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ---------- auth ----------
//
// Each person has their own token, so the terminal and live presence can show who they are:
//   TOKEN_BUNNXR = <secret>   -> user "bunnxr"
//   TOKEN_SANJI  = <secret>   -> user "sanji"
// USERS="name:token,name:token" works too, and the old ADMIN_TOKEN still logs in as ADMIN_NAME
// (default "root").

async function digest(s) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
}

// a short mark of a page's text: tells whether it is still the same text
export const markOf = async (s) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].slice(0, 8).map((x) => x.toString(16).padStart(2, '0')).join('');

const cleanName = (n) => String(n || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 24);

// Tokens are forgiving about how they were pasted: surrounding spaces and quotes are ignored.
const cleanTok = (t) => String(t ?? '').trim().replace(/^(['"`])(.*)\1$/s, '$2').trim();
const MIN_TOKEN = 8;

// Accepts TOKEN_BUNNXR, BUNNXR_TOKEN or TOKEN-BUNNXR (any case) -> user "bunnxr".
export function users(env) {
  const out = [];
  for (const [k, v] of Object.entries(env || {})) {
    if (typeof v !== 'string') continue;
    const m = /^TOKEN[_-]([A-Za-z0-9_-]{1,24})$/i.exec(k) || /^([A-Za-z0-9-]{1,24})[_-]TOKEN$/i.exec(k);
    if (!m || /^ADMIN$/i.test(m[1])) continue;
    const tok = cleanTok(v);
    if (tok.length >= MIN_TOKEN) out.push([cleanName(m[1]), tok]);
  }
  if (typeof env?.USERS === 'string') {
    for (const part of env.USERS.split(/[,\n]/)) {
      const i = part.search(/[:=]/);
      if (i < 1) continue;
      const name = cleanName(part.slice(0, i));
      const tok = cleanTok(part.slice(i + 1));
      if (name && tok.length >= MIN_TOKEN) out.push([name, tok]);
    }
  }
  const admin = cleanTok(env?.ADMIN_TOKEN);
  if (admin.length >= MIN_TOKEN) out.push([cleanName(env.ADMIN_NAME) || 'root', admin]);
  return out.filter(([n]) => n);
}

// For the login error message: which users exist, and which TOKEN secrets were too short.
export function userNames(env) {
  const ok = users(env).map(([n]) => n);
  const short = Object.entries(env || {})
    .filter(([k, v]) => typeof v === 'string' && /token/i.test(k) && cleanTok(v).length < MIN_TOKEN)
    .map(([k]) => k);
  return { users: [...new Set(ok)], tooShort: short };
}

// Token -> user name, or null. Every token is compared, so timing doesn't reveal which matched. The hashes of the known
// tokens are worked out once (secrets only change with a new deployment, which starts afresh; the key covers tests).
let known = { key: '', list: [] };
export async function userForToken(env, token) {
  token = cleanTok(token);
  if (!token) return null;
  const all = users(env);
  const key = JSON.stringify(all);
  if (known.key !== key) known = { key, list: await Promise.all(all.map(async ([name, t]) => [name, await digest(t)])) };
  const { list } = known;
  const x = await digest(token);
  let found = null;
  for (const [name, y] of list) {
    let d = 0;
    for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i];
    if (d === 0 && !found) found = name;
  }
  return found;
}

export async function userOf(request, env) {
  const m = (request.headers.get('authorization') || '').match(/^Bearer\s+(.+)$/i);
  return m ? loginWith(env, m[1], request.headers.get('cf-connecting-ip')) : null;
}

// Token -> user name or null, with guessing kept in check (guard.js): throws a 429 while this network address is locked out.
export async function loginWith(env, token, ip) {
  token = cleanTok(token);
  return token ? login(env, ip, token, await userForToken(env, token)) : null;
}

export async function isAuthed(request, env) {
  return !!(await userOf(request, env));
}

// Private pages belong to one user. The owner is recorded when a page becomes private (meta.o);
// pages that were private before owners existed belong to whoever saved them last.
// Takes page meta ({v,o,a}) or a directory entry ({vis,owner,author}); env is needed to know the admin.
export const ownerOf = (m) => (m && (m.o || m.owner || m.a || m.author)) || '';
// The admin (ADMIN_TOKEN, named root unless ADMIN_NAME says otherwise) sees every page, for recovery.
export const isAdmin = (env, user) => !!user && cleanTok(env?.ADMIN_TOKEN).length >= MIN_TOKEN && user === (cleanName(env.ADMIN_NAME) || 'root');

// public pages are for anyone; common pages need a login (any user); private pages are for their owner (and the admin)
export function canAccess(m, user, env) {
  if (!m || (m.v ?? m.vis) === 'public') return true;
  if (!user) return false;
  if ((m.v ?? m.vis) !== 'private') return true; // common
  if (isAdmin(env, user)) return true;
  const owner = ownerOf(m);
  return !owner || owner === user;
}

export function requireAuth(authed) {
  if (!authed) throw new HttpError(401, 'unauthorized: send "Authorization: Bearer <your token>"');
}

// ---------- slugs ----------

const RESERVED = new Set(['api', 'mcp', 'raw', 'i', 'assets', '_', 'shell.html', 'robots.txt', 'favicon.ico']);

// Page names: lowercase, a-z 0-9 . _ - and "/" for nested pages (notes/linux).
export function normSlug(input) {
  if (typeof input !== 'string') return null;
  let s = input.trim().toLowerCase().replace(/\s+/g, '-').replace(/\/{2,}/g, '/').replace(/^\/+|\/+$/g, '');
  if (!s || s.length > 100) return null;
  if (!/^[a-z0-9][a-z0-9._\-/]*$/.test(s)) return null;
  const segs = s.split('/');
  if (segs.some((seg) => !seg || seg.startsWith('.'))) return null;
  if (RESERVED.has(segs[0])) return null;
  return s;
}

// "notes/linux@4" -> { slug: "notes/linux", rev: 4 }
export function parseRef(ref) {
  const at = ref.lastIndexOf('@');
  let name = ref;
  let rev = null;
  if (at > 0) {
    const r = ref.slice(at + 1);
    if (!/^\d{1,9}$/.test(r)) return { slug: null, rev: null };
    rev = Number(r);
    name = ref.slice(0, at);
  }
  return { slug: normSlug(name), rev };
}

const ALPHA = 'abcdefghijkmnpqrstuvwxyz23456789'; // no l/1/o/0 confusion
export function randomId(len = 6, alphabet = ALPHA) {
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  let out = '';
  for (const b of bytes) out += alphabet[b % alphabet.length];
  return out;
}

// curl / wget / httpie & friends get raw text instead of the HTML app.
const CLI_UA = /^(curl|wget|httpie|xh|python-requests|python-urllib|python-httpx|go-http-client|libwww-perl|aria2|okhttp|node|undici|powershell|fetch)/i;
export function isCli(request) {
  const ua = request.headers.get('user-agent') || '';
  if (!ua || CLI_UA.test(ua) || /WindowsPowerShell/i.test(ua)) return true;
  const accept = request.headers.get('accept') || '';
  return accept.startsWith('text/plain');
}

export { EXT } from '../public/assets/doc.js'; // file extension for each page type (shared with the browser)
