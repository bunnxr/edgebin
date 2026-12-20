// To-do pages: the 3 AM IST cutoff and which ticked items are due (src/todo.js).
import assert from 'node:assert/strict';
import { parseNote, serializeNote, cleanBlock } from '../public/assets/doc.js';
import { isTodo, lastCutoff, nextCutoff, trackChecked, dueItems } from '../src/todo.js';

const t = (name, fn) => { fn(); console.log('  ✓ ' + name); };
const utc = (s) => Date.parse(s);
console.log('todo');

t('pages with todo in the name are to-do pages', () => {
  assert.ok(isTodo('todo') && isTodo('notes/Todo-work') && isTodo('my-todos'));
  assert.ok(!isTodo('index') && !isTodo('notes/linux'));
});
t('the day turns over at 3:00 AM IST = 21:30 UTC', () => {
  assert.equal(lastCutoff(utc('2026-12-20T21:31:00Z')), utc('2026-12-20T21:30:00Z')); // 3:01 AM IST on the 21st
  assert.equal(lastCutoff(utc('2026-12-20T21:29:00Z')), utc('2026-12-19T21:30:00Z')); // 2:59 AM IST on the 21st
  assert.equal(nextCutoff(utc('2026-12-20T10:00:00Z')), utc('2026-12-20T21:30:00Z'));
});
const blocks = [{ id: 'a', t: 'todo', c: true, x: 'one' }, { id: 'b', t: 'todo', c: false, x: 'two' }, { id: 'c', t: 'p', x: 'note' }, { id: 'd', t: 'todo', c: true, x: 'three', n: 1 }];
t('a tick is timed when first seen, and forgotten when unticked', () => {
  const chk = {};
  assert.ok(trackChecked(blocks, chk, 1000));
  assert.deepEqual(chk, { a: 1000, d: 1000 });
  assert.ok(!trackChecked(blocks, chk, 2000)); // unchanged
  assert.equal(chk.a, 1000);
  trackChecked([{ ...blocks[0], c: false }, blocks[3]], chk, 3000);
  assert.deepEqual(Object.keys(chk), ['d']);
});
t('ticked items stay for the rest of the day, then are due after 3 AM IST', () => {
  const ticked = utc('2026-12-20T15:00:00Z'); // 8:30 PM IST
  const chk = { a: ticked, d: utc('2026-12-20T22:00:00Z') }; // d: 3:30 AM IST next day
  assert.deepEqual(dueItems(blocks, chk, utc('2026-12-20T21:00:00Z')), []); // 2:30 AM IST: still today
  const due = dueItems(blocks, chk, utc('2026-12-20T21:40:00Z')); // 3:10 AM IST
  assert.deepEqual(due.map((i) => i.id), ['a']); // d was ticked after the cutoff, so it stays
  assert.equal(due[0].done, ticked);
  assert.equal(due[0].x, 'one');
});
t('an important task is written "!! " before its text and reads back the same', () => {
  const md = '- [ ] !! pay rent\n- [x] plain\n- [ ] !!not a flag';
  const b = parseNote(md);
  assert.deepEqual(b.map((x) => !!x.i), [true, false, false]);
  assert.equal(b[0].x, 'pay rent');
  assert.equal(serializeNote(b.map(cleanBlock)).trim(), md);
});
t('the cutoff follows the chosen time zone and hour (including daylight saving)', () => {
  assert.equal(lastCutoff(utc('2026-12-20T12:00:00Z'), 'Asia/Tokyo', 4), utc('2026-12-19T19:00:00Z')); // 4 AM JST
  assert.equal(nextCutoff(utc('2026-12-20T12:00:00Z'), 'Asia/Tokyo', 4), utc('2026-12-20T19:00:00Z'));
  assert.equal(lastCutoff(utc('2026-12-20T12:00:00Z'), 'America/New_York', 3), utc('2026-12-20T08:00:00Z')); // winter: UTC-5
  assert.equal(lastCutoff(utc('2026-07-20T12:00:00Z'), 'America/New_York', 3), utc('2026-07-20T07:00:00Z')); // summer: UTC-4
  assert.equal(nextCutoff(utc('2026-03-07T12:00:00Z'), 'America/New_York', 3), utc('2026-03-08T07:00:00Z')); // the day clocks go forward
});
t('a ticked sub-task waits for its ticked main task, then they go together', () => {
  const bl = [{ id: 'm', t: 'todo', c: true, x: 'main' }, { id: 's1', t: 'todo', c: true, n: 1, x: 'one' }, { id: 's2', t: 'todo', c: true, n: 1, x: 'two' }, { id: 'o', t: 'todo', c: false, x: 'other' }];
  const day1 = utc('2026-12-20T10:00:00Z'); // ticked the afternoon before the cutoff
  const day0 = utc('2026-12-19T10:00:00Z'); // a sub-task ticked the day before
  const chk = { m: day1, s1: day0, s2: day1 };
  const afterCut = utc('2026-12-20T22:00:00Z');
  assert.deepEqual(dueItems(bl, chk, afterCut).map((i) => i.id), ['m', 's1', 's2']); // the main task is due, so all go
  const chk2 = { m: utc('2026-12-20T23:00:00Z'), s1: day0, s2: day1 }; // the main task was ticked after the cutoff
  assert.deepEqual(dueItems(bl, chk2, utc('2026-12-20T23:30:00Z')).map((i) => i.id), []); // so its sub-tasks stay with it
});
console.log('all todo checks passed');
