// A to-do page's sweep, history, restore and move, through the real Worker and rooms:  node test/todo-room.mjs
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import worker from '../src/index.js';
import { makeEnv, makeCtx } from './mock-runtime.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const env = makeEnv(join(root, 'public'));
env.TOKEN_ALICE = 'alice-token-0123456789';
const BASE = 'https://paste.example.com';
let failed = 0;
const ok = (c, n, x = '') => { if (c) console.log('  ✓ ' + n); else { failed++; console.log('  ✗ ' + n + (x ? '  → ' + x : '')); } };
async function call(path, { method = 'GET', body } = {}) {
  const h = { 'user-agent': 'Mozilla/5.0', authorization: 'Bearer ' + env.TOKEN_ALICE };
  if (body) h['content-type'] = 'application/json';
  const ctx = makeCtx();
  const res = await worker.fetch(new Request(BASE + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined }), env, ctx);
  await ctx.flush();
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text };
}
const page = async (slug) => (await call('/api/pages/' + slug)).json?.content || '';

console.log('to-do room');
await call('/api/pages/todo-a', { method: 'PUT', body: { content: '- [ ] open one\n- [x] finished one\n- [ ] open two\n- [x] finished two', visibility: 'common' } });
let r = await call('/api/tasks/todo-a');
ok(r.json.tasks.length === 0, 'nothing is swept on the first visit (ticks are timed from when they are first seen)');
ok(r.json.tz === 'Asia/Kolkata' && r.json.hour === 3, 'the day turns over at 3 AM India time by default');

const real = Date.now;
Date.now = () => real() + 36 * 3_600_000; // a day and a half later
r = await call('/api/tasks/todo-a');
ok(r.json.tasks.length === 2, 'after the cutoff the ticked items are in the history', JSON.stringify(r.json));
ok(r.json.tasks.every((t) => t.k && t.done), 'each history entry has an id and a time');
const text = await page('todo-a');
ok(text.includes('open one') && text.includes('open two') && !text.includes('finished'), 'and gone from the page', text);

const k = r.json.tasks.find((t) => t.x === 'finished one').k;
r = await call('/api/tasks/todo-a/restore', { method: 'POST', body: { k } });
ok(r.status === 200, 'a task can be put back from the history');
const after = await page('todo-a');
ok(/- \[ \] open one\n- \[ \] open two\n- \[ \] finished one/.test(after), 'it comes back unticked after the last open task', after);
r = await call('/api/tasks/todo-a');
ok(r.json.tasks.length === 1, 'and leaves the history');
r = await call('/api/tasks/todo-a/restore', { method: 'POST', body: { k } });
ok(r.status === 404, 'restoring it twice is an error');

// the time zone setting moves the cutoff
r = await call('/api/settings', { method: 'PUT', body: { todoTz: 'Europe/London', todoHour: 5 } });
ok(r.json.settings.todoTz === 'Europe/London' && r.json.settings.todoHour === 5, 'the to-do day can be set to another zone and hour');
r = await call('/api/settings', { method: 'PUT', body: { todoTz: 'Not/AZone' } });
ok(r.status === 400, 'a bad zone is refused');
await call('/api/settings', { method: 'PUT', body: { todoTz: 'Asia/Kolkata', todoHour: 3 } });

// moving the page keeps its history
r = await call('/api/move', { method: 'POST', body: { from: 'todo-a', to: 'todo-b' } });
ok(r.status === 200, 'a to-do page can be renamed');
r = await call('/api/tasks/todo-b');
ok(r.json.tasks.length === 1 && r.json.tasks[0].x === 'finished two', 'and keeps its task history', JSON.stringify(r.json));

// quick capture appends a line
r = await call('/api/append/todo-b', { method: 'POST', body: { markdown: '- [ ] !! captured' } });
ok(r.status === 200, 'quick capture adds a line');
ok((await page('todo-b')).includes('!! captured'), 'to the end of the page');
// the "todo" page type: tasks only
r = await call('/api/pages/errands', { method: 'PUT', body: { content: '# Shopping\nplain line\n- a bullet\n- [x] already done\n![pic](/i/abc123.png)\n---', lang: 'todo', visibility: 'common' } });
ok(r.status === 200, 'a page can be created with the type "todo"');
const errands = await page('errands');
ok(errands === '- [ ] Shopping\n- [ ] plain line\n- [ ] a bullet\n- [x] already done\n', 'everything written to it becomes a task (headings, text, bullets); images and dividers are dropped', JSON.stringify(errands));
r = await call('/api/append/errands', { method: 'POST', body: { markdown: '## Later\nsome words' } });
ok(r.status === 200 && (await page('errands')).endsWith('- [ ] Later\n- [ ] some words\n'), 'an edit that adds other kinds of text is turned into tasks too', JSON.stringify(await page('errands')));
r = await call('/api/pages/errands?x=1');
ok(r.json?.meta?.l === 'todo', 'its type is kept (todo)');
// a to-do list page has the day-turnover history whatever its name
Date.now = () => real() + 72 * 3_600_000;
r = await call('/api/tasks/errands');
ok(r.status === 200 && r.json.tasks.length === 1 && r.json.tasks[0].x === 'already done', 'the 3 AM history works for a todo-type page with any name', JSON.stringify(r.json));
Date.now = real;
// changing a note's type to todo turns its text into tasks (the old text stays in the page history)
await call('/api/pages/plainnote', { method: 'PUT', body: { content: '# Plan\nbuy milk\n\n> a quote', visibility: 'common' } });
r = await call('/api/pages/plainnote', { method: 'PUT', body: { lang: 'todo' } });
ok(r.status === 200 && (await page('plainnote')) === '- [ ] Plan\n- [ ] buy milk\n- [ ] a quote\n', 'switching a note to the todo type turns its text into tasks', JSON.stringify(await page('plainnote')));
Date.now = real;
if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log('all to-do room checks passed');
