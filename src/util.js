// Shared helpers: config, responses, auth, slugs.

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
    maxRevisions: Math.floor(num(env.MAX_REVISIONS, 25)),
    // new pages are private (only their creator) unless DEFAULT_VISIBILITY says otherwise
    defaultVisibility: ['public', 'common', 'unlisted', 'private'].includes(env.DEFAULT_VISIBILITY)
      ? normVis(env.DEFAULT_VISIBILITY)
      : 'private',
    // "off" disables syntax highlighting; or point to a self-hosted copy, e.g. /assets/vendor/highlight.min.js
    hljsUrl:
      env.HLJS_URL === 'off'
        ? ''
        : env.HLJS_URL || 'https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.11.1/highlight.min.js',
  };
}

const BASE_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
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

// Constant-time comparison (hash both sides so length doesn't leak either).
async function safeEqual(a, b) {
  const [x, y] = await Promise.all([digest(a), digest(b)]);
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i];
  return d === 0;
}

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

// Token -> user name, or null. Every token is compared, so timing doesn't reveal which matched.
export async function userForToken(env, token) {
  token = cleanTok(token);
  if (!token) return null;
  let found = null;
  for (const [name, t] of users(env)) if ((await safeEqual(token, t)) && !found) found = name;
  return found;
}

export async function userOf(request, env) {
  const m = (request.headers.get('authorization') || '').match(/^Bearer\s+(.+)$/i);
  return m ? userForToken(env, m[1]) : null;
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

export function canAccess(m, user, env) {
  if (!m || (m.v ?? m.vis) !== 'private') return true;
  if (!user) return false;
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

export const EXT = {
  md: 'md', todo: 'md', markdown: 'md', text: 'txt', txt: 'txt', js: 'js', javascript: 'js', ts: 'ts', typescript: 'ts',
  json: 'json', html: 'html', css: 'css', sh: 'sh', bash: 'sh', zsh: 'sh', py: 'py', python: 'py', go: 'go',
  rust: 'rs', rs: 'rs', yaml: 'yaml', yml: 'yaml', toml: 'toml', sql: 'sql', dockerfile: 'Dockerfile',
  nginx: 'conf', ini: 'ini', xml: 'xml', c: 'c', cpp: 'cpp', java: 'java', php: 'php', ruby: 'rb', rb: 'rb',
  diff: 'diff', powershell: 'ps1', ps1: 'ps1', lua: 'lua', kotlin: 'kt', swift: 'swift', csv: 'csv',
  cs: 'cs', csharp: 'cs', scss: 'scss', makefile: 'mk', r: 'r', perl: 'pl', graphql: 'graphql', svg: 'svg', note: 'md',
};
