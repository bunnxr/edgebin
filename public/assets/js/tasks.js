// The task history of a to-do page (any page with "todo" in its name): the ticked items that were
// taken off the page when the day turned over, grouped by the day they were finished. Opened by the
// history button in the header, which only shows on to-do pages. Each row has an undo button that
// puts the task back on the page.
import { S, api, enc, h, toast } from './core.js';
import { unescInline } from '../doc.js';
import { modal } from './popups.js';
import { shortcut } from './registry.js';

const HOUR = 3_600_000;
const DAY = 86_400_000;
const plain = (x) => unescInline(String(x || '').replace(/\*\*|~~|==|\+\+/g, '')).trim() || '(empty)';

// "which day was it?" on the to-do clock: the day turns over at `hour` in the time zone `tz`
function clockFor(tz, hour) {
  const fmtDay = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
  const fmtTime = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' });
  const idx = (ms) => { const [y, m, d] = fmtDay.format(ms - hour * HOUR).split('-').map(Number); return Math.round(Date.UTC(y, m - 1, d) / DAY); };
  return {
    idx,
    time: (ms) => fmtTime.format(ms).toLowerCase(),
    label(i, today) {
      if (i === today) return 'Today';
      if (i === today - 1) return 'Yesterday';
      return new Date(i * DAY).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
    },
  };
}

export async function openTasks() {
  const body = h('div', { class: 'tasks' }, h('div', { class: 'dim' }, 'loading…'));
  modal(`task history · ${S.slug}`, body, { wide: false });
  let res;
  try {
    res = await api('tasks/' + enc(S.slug));
  } catch (e) {
    return body.replaceChildren(h('div', { class: 'banner red' }, 'could not load the history: ' + e.message));
  }
  const { tz = 'Asia/Kolkata', hour = 3 } = res;
  let tasks = res.tasks;
  const clock = clockFor(tz, hour);
  const hh = `${hour % 12 || 12} ${hour < 12 ? 'AM' : 'PM'}`;

  function paint() {
    if (!tasks.length) return body.replaceChildren(h('div', { class: 'dim' }, `nothing here yet. Ticked items stay on the page for the rest of the day, then move here at ${hh} (${tz}).`));
    const today = clock.idx(Date.now());
    const days = new Map();
    for (const t of tasks) {
      const k = clock.idx(t.done);
      if (!days.has(k)) days.set(k, []);
      days.get(k).push(t);
    }
    const week = tasks.filter((t) => clock.idx(t.done) > today - 7).length;
    const kids = [h('div', { class: 'tasks-sum' }, `${tasks.length} done in total · ${week} in the last 7 days`)];
    for (const [k, list] of days) {
      list.sort((a, b) => a.done - b.done);
      kids.push(h('div', { class: 'tasks-day' },
        h('div', { class: 'tasks-dh' }, h('span', null, clock.label(k, today)), h('span', { class: 'dim' }, `${list.length} done`)),
        ...list.map((t) => h('div', { class: 'tasks-it', style: t.n ? `padding-left:${t.n * 16}px` : '' },
          h('span', { class: 'tasks-ck' }, '✓'),
          h('span', { class: 'tasks-x' }, t.i ? h('span', { class: 'tasks-imp', title: 'was important' }, '⚑ ') : null, plain(t.x)),
          h('span', { class: 'tasks-at dim' }, clock.time(t.done)),
          h('button', { class: 'tasks-undo', title: 'put it back on the page', 'aria-label': 'put it back on the page', onclick: (e) => restore(t, e.currentTarget) }, 'undo')))));
    }
    kids.push(h('div', { class: 'tasks-note dim' }, `times are ${tz} · ticked items move here at ${hh}`));
    body.replaceChildren(...kids);
  }
  async function restore(t, btn) {
    btn.disabled = true;
    try {
      await api('tasks/' + enc(S.slug) + '/restore', { method: 'POST', json: { k: t.k } });
      tasks = tasks.filter((x) => x.k !== t.k);
      toast('put back on the page');
      paint();
    } catch (e) {
      btn.disabled = false;
      toast(e.message, 'err');
    }
  }
  paint();

  // keyboard: up / down move along the rows, enter (or u) puts the chosen task back on the page
  let cur = -1;
  const rowsNow = () => [...body.querySelectorAll('.tasks-it')];
  const mark = () => rowsNow().forEach((r, i) => { r.classList.toggle('kbd-sel', i === cur); if (i === cur) r.scrollIntoView({ block: 'nearest' }); });
  const onKey = (e) => {
    if (!body.isConnected) return document.removeEventListener('keydown', onKey, true);
    if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    const rows = rowsNow();
    if (!rows.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); cur = Math.max(0, Math.min(rows.length - 1, cur + (e.key === 'ArrowDown' ? 1 : -1))); mark(); }
    else if ((e.key === 'Enter' || e.key.toLowerCase() === 'u') && cur >= 0) { e.preventDefault(); rows[cur].querySelector('.tasks-undo')?.click(); setTimeout(() => { cur = Math.min(cur, rowsNow().length - 1); mark(); }, 300); }
  };
  document.addEventListener('keydown', onKey, true);
}

shortcut('To-do pages', 'up / down', 'In the task history window: choose a task, then enter (or u) to put it back');
