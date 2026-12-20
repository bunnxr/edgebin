// The task history of a to-do page (any page with "todo" in its name): the ticked items that were
// taken off the page at 3 AM India time, grouped by the day they were finished. Opened by the
// history button in the header, which only shows on to-do pages.
import { S, api, enc, h } from './core.js';
import { unescInline } from '../doc.js';
import { modal } from './popups.js';

export const isTodoSlug = (slug) => /todo/i.test(slug || '');

const IST = 5.5 * 3_600_000; // India is UTC+5:30, all year
const CUT_H = 3; // the day turns over at 3 AM, so a task ticked at 1 AM still belongs to the day before
const DAY = 86_400_000;
const dayIndex = (ms) => Math.floor((ms + IST - CUT_H * 3_600_000) / DAY); // whole days since 1970, on the 3 AM clock
const dayLabel = (idx, today) => {
  if (idx === today) return 'Today';
  if (idx === today - 1) return 'Yesterday';
  return new Date(idx * DAY).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
};
const clock = (ms) => new Date(ms + IST).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }).toLowerCase();
const plain = (x) => unescInline(String(x || '').replace(/\*\*|~~|==|\+\+/g, '')).trim() || '(empty)';

export async function openTasks() {
  const body = h('div', { class: 'tasks' }, h('div', { class: 'dim' }, 'loading…'));
  modal(`task history · ${S.slug}`, body, { wide: false });
  let tasks;
  try {
    tasks = (await api('tasks/' + enc(S.slug))).tasks;
  } catch (e) {
    return body.replaceChildren(h('div', { class: 'banner red' }, 'could not load the history: ' + e.message));
  }
  if (!tasks.length) {
    return body.replaceChildren(h('div', { class: 'dim' }, 'nothing here yet. Ticked items stay on the page for the rest of the day, then move here at 3 AM IST.'));
  }
  const today = dayIndex(Date.now());
  const days = new Map();
  for (const t of tasks) {
    const k = dayIndex(t.done);
    if (!days.has(k)) days.set(k, []);
    days.get(k).push(t);
  }
  const week = tasks.filter((t) => dayIndex(t.done) > today - 7).length;
  const kids = [h('div', { class: 'tasks-sum' }, `${tasks.length} done in total · ${week} in the last 7 days`)];
  for (const [k, list] of days) {
    list.sort((a, b) => a.done - b.done);
    kids.push(h('div', { class: 'tasks-day' },
      h('div', { class: 'tasks-dh' }, h('span', null, dayLabel(k, today)), h('span', { class: 'dim' }, `${list.length} done`)),
      ...list.map((t) => h('div', { class: 'tasks-it', style: t.n ? `padding-left:${t.n * 16}px` : '' }, h('span', { class: 'tasks-ck' }, '✓'), h('span', { class: 'tasks-x' }, plain(t.x)), h('span', { class: 'tasks-at dim' }, clock(t.done))))));
  }
  kids.push(h('div', { class: 'tasks-note dim' }, 'times are India time (IST) · ticked items move here at 3 AM'));
  body.replaceChildren(...kids);
}
