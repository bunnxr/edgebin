// End-to-end checks of the Worker against the mock runtime:  node test/smoke.mjs
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import worker from '../src/index.js';
import { makeEnv, makeCtx } from './mock-runtime.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const env = makeEnv(join(root, 'public'));
const TOKEN = env.ADMIN_TOKEN;
const BASE = 'https://paste.example.com';
let failed = 0;
let passed = 0;

async function call(path, { method = 'GET', body, auth = false, headers = {}, ua = 'Mozilla/5.0' } = {}) {
  const h = { 'user-agent': ua, ...headers };
  if (auth) h.authorization = 'Bearer ' + TOKEN;
  if (body && typeof body === 'object' && !(body instanceof Uint8Array)) {
    h['content-type'] = 'application/json';
    body = JSON.stringify(body);
  }
  const ctx = makeCtx();
  const res = await worker.fetch(new Request(BASE + path, { method, headers: h, body }), env, ctx);
  await ctx.flush();
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, headers: res.headers, text, json };
}
function ok(cond, name, extra = '') {
  if (cond) { passed++; console.log('  ✓ ' + name); }
  else { failed++; console.log('  ✗ ' + name + (extra ? '  → ' + extra : '')); }
}

console.log('pages');
let r = await call('/api/pages/hello', { method: 'PUT', auth: true, body: { content: 'v1', lang: 'md', visibility: 'public' } });
ok(r.status === 200 && r.json.meta.r === 1 && r.json.created, 'create page', r.text);
r = await call('/api/pages/hello', { method: 'PUT', auth: true, body: { content: 'v2', baseRev: 1 } });
ok(r.json.meta.r === 2, 'update -> rev 2', r.text);
r = await call('/api/pages/hello', { method: 'PUT', auth: true, body: { content: 'v3-stale', baseRev: 1 } });
ok(r.status === 409, 'stale baseRev -> 409 conflict', r.text);
r = await call('/api/pages/hello', { method: 'PUT', auth: true, body: { content: 'v2' } });
ok(r.json.unchanged === true, 'no-op save does not write');
for (const p of ['/api/pages/hello@1', '/api/history/hello', '/raw/hello@1', '/api/pages/nope@1', '/api/history/nope', '/raw/nope@1', '/raw/hello@2']) {
  r = await call(p);
  ok(r.status === 401 && !/v1|v2/.test(r.text), `a guest gets no older versions: ${p}`, r.status + ' ' + r.text);
}
r = await call('/hello@1');
ok(r.text.includes('"needAuth":true') && !r.text.includes('v1') && r.headers.get('cache-control') === 'no-store', 'the page of an older version asks a guest to log in');
r = await call('/hello@1', { ua: 'curl/8' });
ok(r.status === 401 && !r.text.includes('v1'), 'and so does curl');
r = await call('/api/pages/hello@1', { auth: true });
ok(r.json.content === 'v1' && r.json.current === false, 'read old revision', r.text);
r = await call('/raw/hello@1', { ua: 'curl/8', auth: true });
ok(r.text === 'v1' && r.headers.get('cache-control') === 'private, no-store', 'raw too, and no cache keeps it');
r = await call('/api/history/hello', { auth: true });
ok(r.json.revisions.length === 2 && r.json.revisions[0].current, 'history lists 2 revisions', r.text);
r = await call('/hello', { ua: 'curl/8.5' });
ok(r.text === 'v2' && r.headers.get('content-type').startsWith('text/plain'), 'curl gets raw text');
const etag = r.headers.get('etag');
r = await call('/raw/hello', { headers: { 'if-none-match': etag } });
ok(r.status === 304, 'raw ETag -> 304');
r = await call('/hello');
ok(r.status === 200 && r.text.includes('"content":"v2"') && r.text.includes('<title>hello · charlie</title>'), 'browser gets HTML shell with boot data');
const hEtag = r.headers.get('etag');
r = await call('/hello', { headers: { 'if-none-match': hEtag } });
ok(r.status === 304, 'html ETag -> 304');
r = await call('/raw/hello?dl', { ua: 'curl/8' });
ok(/attachment; filename="hello.md"/.test(r.headers.get('content-disposition') || ''), 'download filename');
r = await call('/api/pages/notes/linux', { method: 'PUT', auth: true, body: { content: 'nested', lang: 'sh', visibility: 'public' } });
ok(r.status === 200 && r.json.slug === 'notes/linux', 'nested page name');
r = await call('/notes/linux', { ua: 'curl/8' });
ok(r.text === 'nested', 'nested page readable');
r = await call('/api/pages/api', { method: 'PUT', auth: true, body: { content: 'x' } });
ok(r.status === 400, 'reserved name rejected');
r = await call('/api/pages/..%2Fetc', { method: 'PUT', auth: true, body: { content: 'x' } });
ok(r.status === 400, 'path traversal rejected');
r = await call('/api/pages/Hello%20World', { method: 'PUT', auth: true, body: { content: 'x', createOnly: true } });
ok(r.json?.slug === 'hello-world', 'names normalised (case/spaces)', r.text);
r = await call('/api/pages/hello-world', { method: 'PUT', auth: true, body: { content: 'y', createOnly: true } });
ok(r.status === 409, 'createOnly on existing -> 409');

console.log('auth & visibility');
r = await call('/api/pages/x', { method: 'PUT', body: { content: 'x' } });
ok(r.status === 401 && r.headers.get('www-authenticate') === 'Bearer', 'write without token -> 401');
r = await call('/api/pages/x', { method: 'PUT', body: { content: 'x' }, headers: { authorization: 'Bearer wrong' } });
ok(r.status === 401, 'wrong token -> 401');
await call('/api/pages/secret', { method: 'PUT', auth: true, body: { content: 'top secret', visibility: 'private' } });
r = await call('/api/pages/secret');
ok(r.status === 404, 'private hidden from guests (api)');
r = await call('/raw/secret', { ua: 'curl/8' });
ok(r.status === 404, 'private hidden from guests (raw)');
r = await call('/secret');
ok(r.text.includes('"needAuth":true') && !r.text.includes('top secret') && r.headers.get('cache-control') === 'no-store', 'private HTML shell has no content');
r = await call('/api/pages/secret', { auth: true });
ok(r.json?.content === 'top secret', 'owner can read private');
r = await call('/api/pages');
ok(r.json.pages.every((p) => p.vis === 'public'), 'guest list only shows public');
r = await call('/api/pages', { auth: true });
ok(r.json.pages.some((p) => p.slug === 'secret'), 'owner list shows everything');

console.log('common pages need a login');
await call('/api/pages/team-note', { method: 'PUT', auth: true, body: { content: 'for logged-in eyes only', visibility: 'common' } });
r = await call('/raw/team-note', { ua: 'curl/8' });
ok(r.status === 404 && !r.text.includes('logged-in eyes'), 'a guest cannot read a common page as raw text');
r = await call('/team-note', { ua: 'curl/8' });
ok(r.status === 404 && !r.text.includes('logged-in eyes'), 'nor by curl at the page address');
r = await call('/team-note');
ok(r.status === 200 && r.text.includes('"needAuth":true') && !r.text.includes('logged-in eyes'), 'the web page asks a guest to log in and carries no text');
r = await call('/api/pages/team-note');
ok(r.status === 404, 'the API says it does not exist');
r = await call('/api/history/team-note');
ok(r.status === 401, 'and its history needs a login');
r = await call('/api/pages');
ok(!r.json.pages.some((p) => p.slug === 'team-note'), 'it is not in the guest list');
r = await call('/raw/team-note', { auth: true, ua: 'curl/8' });
ok(r.status === 200 && r.text === 'for logged-in eyes only', 'a logged-in user reads it');
ok(!/public/.test(r.headers.get('cache-control') || ''), 'and shared caches may not keep it', r.headers.get('cache-control'));
r = await call('/api/pages/team-note', { auth: true });
ok(r.json?.content === 'for logged-in eyes only', 'also through the API');
await call('/api/pages/team-note', { method: 'PUT', auth: true, body: { visibility: 'public' } });
r = await call('/raw/team-note', { ua: 'curl/8' });
ok(r.status === 200 && r.text === 'for logged-in eyes only', 'marking it public in the settings opens it to everyone');
await call('/api/pages/team-note', { method: 'PUT', auth: true, body: { visibility: 'common' } });
r = await call('/raw/team-note', { ua: 'curl/8' });
ok(r.status === 404, 'and making it common again closes it');

console.log('burn after read');
await call('/api/pages/burnme', { method: 'PUT', auth: true, body: { content: 'once', burn: true, visibility: 'public' } });
r = await call('/burnme');
ok(r.text.includes('"burnGate":true') && !r.text.includes('once'), 'html does not reveal or burn (link previews are safe)');
r = await call('/api/pages/burnme', { auth: true });
ok(r.json?.content === 'once', 'owner read does not burn');
r = await call('/api/pages/burnme');
ok(r.json?.content === 'once', 'first guest read returns content');
r = await call('/api/pages/burnme');
ok(r.status === 404, 'second read -> gone');

console.log('expiry');
r = await call('/api/pages/temp', { method: 'PUT', auth: true, body: { content: 't', expires: '1h' } });
ok(r.json.meta.x > Date.now() + 3500e3, 'expires 1h sets expiry');
r = await call('/api/pages/temp', { method: 'PUT', auth: true, body: { content: 't2' } });
ok(r.json.meta.x > Date.now() + 3500e3, 'expiry kept on edit');
r = await call('/api/pages/temp', { method: 'PUT', auth: true, body: { expires: 'never' } });
ok(r.json.meta.x === 0, 'expires never clears it');
r = await call('/api/pages/temp', { method: 'PUT', auth: true, body: { expires: 'soon' } });
ok(r.status === 400, 'bad duration -> 400');

console.log('move / copy / grep / delete');
r = await call('/api/move', { method: 'POST', auth: true, body: { from: 'hello', to: 'greetings' } });
ok(r.status === 200, 'move', r.text);
r = await call('/api/history/greetings', { auth: true });
ok(r.json?.revisions.length === 2, 'move keeps history');
r = await call('/api/pages/hello');
ok(r.status === 404, 'old name gone after move');
r = await call('/api/copy', { method: 'POST', auth: true, body: { from: 'greetings', to: 'greetings2' } });
ok(r.json?.meta.r === 1, 'copy starts at rev 1');
r = await call('/api/grep?q=nested', { auth: true });
ok(r.json.hits.some((h) => h.slug === 'notes/linux' && h.line === 1), 'grep finds content with line numbers');
r = await call('/api/grep?q=secret');
ok(!r.json.hits.some((h) => h.slug === 'secret'), 'grep hides private pages from guests');
r = await call('/api/pages/greetings2', { method: 'DELETE', auth: true });
ok(r.status === 200, 'delete page');
ok([...env.ROOMS.objs.get('greetings2').ctx.storage.m.keys()].every((k) => k === 'kvdone'), 'delete removes the page and its revisions');
r = await call('/api/pages', { auth: true });
ok(!r.json.pages.some((p) => p.slug === 'greetings2') && r.json.pages.some((p) => p.slug === 'greetings'), 'page list follows moves and deletes');

console.log('curl shortcuts');
r = await call('/?vis=public', { method: 'POST', auth: true, body: new TextEncoder().encode('piped text'), ua: 'curl/8', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
ok(r.status === 201 && /^https:\/\/paste\.example\.com\/[a-z0-9]{6}\n$/.test(r.text), 'POST / creates random paste', r.text);
const pasteUrl = r.text.trim().replace(BASE, '');
r = await call(pasteUrl, { ua: 'curl/8' });
ok(r.text === 'piped text', 'paste readable');
r = await call('/cfg/nginx?lang=nginx&vis=private', { method: 'PUT', auth: true, body: new TextEncoder().encode('server {}'), ua: 'curl/8', headers: { 'content-type': 'application/octet-stream' } });
ok(r.status === 201, 'PUT /name creates named page', r.text);
r = await call('/api/pages/cfg/nginx', { auth: true });
ok(r.json.meta.l === 'nginx' && r.json.meta.v === 'private', 'query params set lang/vis');

console.log('images');
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3, 4]);
r = await call('/api/upload?name=shot.png', { method: 'POST', auth: true, body: png, headers: { 'content-type': 'image/png' } });
ok(r.status === 201 && /^\/i\/[A-Za-z0-9]{10}\.png$/.test(r.json.path) && r.json.markdown.startsWith('![shot]('), 'upload png', r.text);
const imgPath = r.json.path;
r = await call('/api/upload', { method: 'POST', auth: true, body: new TextEncoder().encode('<script>alert(1)</script>'), headers: { 'content-type': 'image/png' } });
ok(r.status === 415, 'non-image rejected even with image content-type');
r = await call('/api/upload?name=guest.png', { method: 'POST', body: png });
ok(r.status === 201, 'guests can upload (for the open main page)', r.text);
const guestImg = r.json.path;
r = await call('/api/upload', { method: 'POST', body: new Uint8Array(13 * 1024 * 1024).fill(0x89) });
ok(r.status === 413, 'guest uploads are capped at GUEST_UPLOAD_MB (12)', r.text);
r = await call('/api/images/' + guestImg.slice(3), { method: 'DELETE', auth: true });
const hits0 = globalThis.caches.default.hits;
r = await call(imgPath);
ok(r.status === 200 && r.headers.get('content-type') === 'image/png' && r.headers.get('cache-control').includes('immutable'), 'serve image (R2)');
const imgEtag = r.headers.get('etag');
r = await call(imgPath);
ok(globalThis.caches.default.hits === hits0 + 1, 'second request served from edge cache');
r = await call(imgPath, { headers: { 'if-none-match': imgEtag } });
ok(r.status === 304, 'image ETag -> 304');
r = await call('/api/images', { auth: true });
ok(r.json.images.length === 1 && r.json.images[0].name === 'shot.png', 'list images');
const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
r = await call('/api/upload?name=x.svg', { method: 'POST', auth: true, body: svg });
const svgRes = await call(r.json.path);
ok((svgRes.headers.get('content-security-policy') || '').includes('sandbox'), 'svg served sandboxed');
r = await call('/api/images/' + imgPath.slice(3), { method: 'DELETE', auth: true });
ok(r.status === 200, 'delete image');
r = await call(imgPath);
ok(r.status === 404, 'deleted image gone (local cache purged)');

console.log('misc');
r = await call('/api/export', { auth: true });
ok(r.json.pages.length >= 4 && r.json.pages.every((p) => typeof p.content === 'string'), 'export');
r = await call('/api/whoami', { auth: true });
ok(r.json.authed === true, 'whoami');
r = await call('/nope', { ua: 'curl/8' });
ok(r.status === 404, '404 raw');
r = await call('/nope');
ok(r.status === 404 && r.text.includes('"notFound":true'), '404 html still renders the app');
r = await call('/hello"><script>', {});
ok(!r.text.includes('"><script>'), 'no reflected injection');
r = await call('/api/pages/xss', { method: 'PUT', auth: true, body: { content: '</script><script>alert(1)</script>', visibility: 'public' } });
r = await call('/xss');
ok(!r.text.includes('</script><script>alert(1)'), 'content cannot break out of boot JSON');
r = await call('/api/pages/big', { method: 'PUT', auth: true, body: { content: 'x'.repeat(2049 * 1024) } });
ok(r.status === 413, 'oversize page -> 413');
ok(r.headers.get('x-content-type-options') === 'nosniff', 'security headers on every response');

console.log('users, main page, live rooms');
env.TOKEN_BUNNXR = 'bunnxr-token-0123456789';
env.TOKEN_SANJI = 'sanji-token-0123456789';
const as = (tok) => ({ authorization: 'Bearer ' + tok });
r = await call('/api/whoami', { headers: as('bunnxr-token-0123456789') });
ok(r.json.authed && r.json.user === 'bunnxr', 'TOKEN_BUNNXR logs in as bunnxr', r.text);
r = await call('/api/whoami', { headers: as('sanji-token-0123456789') });
ok(r.json.user === 'sanji', 'TOKEN_SANJI logs in as sanji', r.text);
r = await call('/api/pages', { method: 'POST', headers: as('sanji-token-0123456789'), body: { content: 'x' } });
ok(r.status === 201 && /^sanji\/[a-z0-9]{6}$/.test(r.json.slug), 'a page made without a name goes in the folder of whoever made it', r.text);
r = await call('/api/whoami', { headers: as('nope-nope-nope-nope') });
ok(r.json.authed === false && r.json.user === null, 'unknown token is a guest');
r = await call('/api/whoami', { auth: true });
ok(r.json.user === 'root', 'ADMIN_TOKEN still works (as root)');
r = await call('/api/pages/team', { method: 'PUT', headers: as('sanji-token-0123456789'), body: { content: '- [ ] one', visibility: 'public' } });
ok(r.json.meta.a === 'sanji', 'pages remember who edited them', r.text);
r = await call('/api/pages/index', { method: 'PUT', auth: true, body: { content: 'main', visibility: 'private', burn: true, expires: '1h' } });
ok(r.json.meta.v === 'public' && !r.json.meta.b && !r.json.meta.x, 'main page is always public, never burns or expires', r.text);
r = await call('/');
ok(r.text.includes('<title>charlie</title>') && r.text.includes('"live":true'), 'main page is titled with the site name');
r = await call('/team');
ok(r.text.includes('<title>team · charlie</title>'), 'other pages are titled with their own name');
ok(/src="\/assets\/dist\/app\.js\?v=\w{12}"/.test(r.text) && /href="\/assets\/dist\/app\.css\?v=\w{12}"/.test(r.text) && /script-src 'self';/.test(r.headers.get('content-security-policy')), 'the packed app is linked by its hash, and only our own scripts may run');
{
  const links = [...r.text.matchAll(/app\.(?:js|css)\?v=\w{12}/g)].map((m) => m[0]);
  const sw = (await call('/sw.js')).text;
  ok(links.length === 2 && links.every((l) => sw.includes(l)) && !sw.includes('__'), 'the service worker knows which app files are current', links.join(' '));
}
ok(/theme\.js[^>]*data-live="team"/.test(r.text) && !/data-early/.test(r.text), 'the live connection gets a head start');
r = await call('/api/pages/team', { method: 'PUT', auth: true, body: { content: '- [x] one', baseRev: 1 } });
ok(r.json.meta.r === 2, 'API write through the room makes a revision', r.text);
r = await call('/api/history/team', { auth: true });
ok(r.json.revisions.length === 2 && r.json.revisions[1].author === 'sanji', 'history shows authors', r.text);
{
  // a room's autosave coalesces into the current revision
  const room = env.ROOMS.objs.get('team');
  const d = await room.load('team');
  ok(d.kind === 'note' && d.blocks[0].t === 'todo' && d.blocks[0].c === true, 'room loads the note as blocks');
  d.blocks.push({ id: 'x1', t: 'todo', x: 'two', c: false, n: 0 });
  room.touch('bunnxr');
  await room.flush();
  r = await call('/api/pages/team');
  ok(r.json.content === '- [x] one\n- [ ] two\n' && r.json.meta.r === 2 && r.json.meta.a === 'bunnxr', 'live autosave updates the same revision', r.text);
  await room.flush({ checkpoint: true, author: 'bunnxr' });
  d.blocks[1].c = true;
  room.touch('bunnxr');
  await room.flush({ checkpoint: true });
  r = await call('/api/pages/team');
  ok(r.json.meta.r === 3, 'ctrl+s checkpoint makes a new revision', r.text);
  clearTimeout(room.saveT);
}

console.log('display settings: own, and site-wide for the admin');
env.TOKEN_ALICE = 'alice-token-0123456789';
const asUser = async (tok, path, method = 'GET', body) => {
  const ctx = makeCtx();
  const h = { 'user-agent': 'Mozilla/5.0', ...(tok ? { authorization: 'Bearer ' + tok } : {}), ...(body ? { 'content-type': 'application/json' } : {}) };
  const res = await worker.fetch(new Request(BASE + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined }), env, ctx);
  await ctx.flush();
  return { status: res.status, json: await res.json().catch(() => null) };
};
const ALICE = env.TOKEN_ALICE;
r = await asUser(null, '/api/settings');
ok(r.status === 200 && JSON.stringify(r.json.settings) === '{}' && r.json.mine === undefined && r.json.admin === false, 'settings start empty; a guest has no personal settings');
r = await asUser(null, '/api/settings', 'PUT', { font: 'inconsolata' });
ok(r.status === 401, 'guests cannot save settings anywhere (their browser keeps its own)');
r = await asUser(ALICE, '/api/settings', 'PUT', { font: 'inconsolata', caret: 'block', theme: 'oled', evil: 'x' });
ok(r.status === 200 && r.json.mine.font === 'inconsolata' && r.json.mine.theme === 'oled' && !('evil' in r.json.mine) && !('font' in r.json.settings), 'a user saves caret / font / theme to their own account only', JSON.stringify(r.json));
r = await asUser(ALICE, '/api/settings', 'PUT', { theme: 'light', scope: 'everyone' });
ok(r.status === 403, 'a user cannot change them for everyone');
r = await asUser(ALICE, '/api/settings');
ok(r.json.mine.theme === 'oled' && r.json.admin === false && !('theme' in r.json.settings), 'and the refused change changed nothing');
r = await asUser(TOKEN, '/api/settings');
ok(!('font' in (r.json.mine || {})) && r.json.admin === true, "another user does not see Alice's choices; root is the admin");
r = await asUser(TOKEN, '/api/settings', 'PUT', { theme: 'light', scope: 'everyone' });
ok(r.status === 200 && r.json.settings.theme === 'light', 'the admin can set the site-wide default');
r = await asUser(null, '/api/settings');
ok(r.json.settings.theme === 'light' && r.json.mine === undefined, 'everyone (guests too) reads the site-wide default');
r = await asUser(ALICE, '/api/settings');
ok(r.json.mine.theme === 'oled' && r.json.settings.theme === 'light', "a user's own choice stays next to the site default");
r = await asUser(ALICE, '/api/settings', 'PUT', { theme: null });
ok(r.status === 200 && !('theme' in r.json.mine) && r.json.mine.font === 'inconsolata', 'null forgets a saved choice');
r = await asUser(ALICE, '/api/settings', 'PUT', { font: "x'; background:url(evil)" });
ok(r.status === 400, 'unknown values are refused');
r = await asUser(ALICE, '/api/settings', 'PUT', { todoHour: 5 });
ok(r.status === 200 && r.json.settings.todoHour === 5, 'the to-do day setting is still shared');

console.log('page backgrounds: one person, one page');
{
  const bgs = async (who) => (await asUser(who, '/api/settings')).json.backgrounds;
  const set = (who, page, background) => asUser(who, '/api/background', 'PUT', { page, background });
  await asUser(ALICE, '/api/pages/bg/one', 'PUT', { content: 'hi', visibility: 'common' });
  r = await set(null, 'bg/one', 'none');
  ok(r.status === 401, 'a guest cannot save a background on the server');
  r = await set(ALICE, 'bg/one', 'no-such');
  ok(r.status === 400, 'an unknown background is refused');
  r = await set(ALICE, 'bg/one', 'paper-pencil');
  ok(r.status === 200 && r.json.backgrounds['bg/one'] === 'paper-pencil', 'a background is saved');
  r = await set(TOKEN, 'bg/one', 'none');
  ok((await bgs(ALICE))['bg/one'] === 'paper-pencil' && (await bgs(TOKEN))['bg/one'] === 'none', 'each person has their own for the same page');
  ok((await bgs(null)) === undefined, 'guests are told nothing about them');
  await asUser(ALICE, '/api/move', 'POST', { from: 'bg/one', to: 'bg/two' });
  ok(JSON.stringify([await bgs(ALICE), await bgs(TOKEN)]) === '[{"bg/two":"paper-pencil"},{"bg/two":"none"}]', 'they follow a renamed page, for everyone', JSON.stringify([await bgs(ALICE), await bgs(TOKEN)]));
  await set(TOKEN, 'bg/two', null);
  ok(!('bg/two' in (await bgs(TOKEN))), 'reset forgets the choice');
  await asUser(ALICE, '/api/pages/bg/two', 'DELETE');
  ok(!('bg/two' in (await bgs(ALICE))), 'and they go with a deleted page');
}

console.log('moving off KV');
{
  const { MockKV, makeEnv: mk } = await import('./mock-runtime.mjs');
  const old = new MockKV();
  const now = Date.now();
  await old.put('p:old/notes', '- [ ] from kv\n', { metadata: { t: '', l: 'md', v: 'public', r: 2, c: now, u: now, s: 14, x: 0, b: 0 } });
  await old.put('r:old/notes:1', 'first\n', { metadata: { r: 1, u: now, s: 6, l: 'md' } });
  await old.put('p:old/code', 'x = 1\n', { metadata: { t: '', l: 'py', v: 'unlisted', r: 1, c: now, u: now, s: 6, x: 0, b: 0 } });
  const env2 = mk(join(root, 'public'), { KV: old });
  const call2 = async (path, o = {}) => {
    const ctx = makeCtx();
    const res = await worker.fetch(new Request(BASE + path, { method: o.method || 'GET', headers: { 'user-agent': 'Mozilla/5.0', authorization: 'Bearer ' + TOKEN } }), env2, ctx);
    await ctx.flush();
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  r = await call2('/api/pages/old/notes');
  ok(r.json?.content === '- [ ] from kv\n' && r.json.meta.r === 2, 'opening a page pulls it over from KV', JSON.stringify(r.json));
  r = await call2('/api/history/old/notes');
  ok(r.json?.revisions.length === 2, 'its history comes too');
  r = await call2('/api/migrate', { method: 'POST' });
  ok(r.json?.done && r.json.moved === 2, 'migrate walks every KV page', JSON.stringify(r.json));
  r = await call2('/api/pages');
  ok(r.json.pages.map((p) => p.slug).sort().join() === 'old/code,old/notes', 'the page list is complete after migrate', JSON.stringify(r.json));
  r = await call2('/api/pages/old/code', { method: 'DELETE' });
  r = await call2('/api/pages/old/code');
  ok(r.status === 404, 'a deleted page is not brought back from KV');
}

const writes = [...env.ROOMS.objs.values(), ...env.DIR.objs.values()].reduce((n, o) => n + o.ctx.storage.writes, 0);
console.log(`\n${passed} passed, ${failed} failed`);
console.log('room + directory storage writes:', writes);
process.exit(failed ? 1 : 0);
