// The terminal command `background`: choose what is behind the page you are on (see background.js).
import { S, api, h, pad } from './core.js';
import { TERM } from './terminal.js';
import { cmd } from './registry.js';
import { BACKGROUND_IDS, OPTIONS, byDefault, chosen, mine, nameOf, setBackgrounds } from './background.js';
import { NO_BACKGROUND } from '../backgrounds/list.js';

async function choose(slug, id, io) {
  const label = id ? nameOf(id) : 'the usual one';
  if (!S.token) {
    const next = { ...chosen };
    if (id) next[slug] = id; else delete next[slug];
    setBackgrounds(next);
    io.ok(`background of ${slug}: ${label} (this browser)`);
    io.dim('log in to have it on all your devices');
  } else {
    try {
      setBackgrounds((await api('background', { method: 'PUT', json: { page: slug, background: id } })).backgrounds);
      io.ok(`background of ${slug}: ${label} (only for you, on all your devices)`);
    } catch (e) { return io.err('background: ' + e.message); }
  }
  if (id !== NO_BACKGROUND && document.documentElement.dataset.theme === 'oled') io.dim('the OLED theme stays pure black, so it shows in Dark and Paper only');
}

const find = (a) => {
  const x = a.trim().toLowerCase();
  return (/^\d+$/.test(x) ? OPTIONS[Number(x) - 1] : OPTIONS.find((o) => o.id === x || o.name.toLowerCase() === x))?.id;
};

cmd('background backgrounds bg', {
  usage: '[name|none|reset]', prints: true, pal: true,
  desc: 'choose the background of this page: only for you, on all your devices',
  run(args, io) {
    const slug = S.slug;
    if (!slug || S.invalid || S.needAuth || S.burnGate) return io.err('background: open a page first');
    const arg = args.join(' ').trim();
    if (arg === 'reset') return choose(slug, null, io);
    if (arg) {
      const id = find(arg);
      return id ? choose(slug, id, io) : io.err(`unknown background: ${arg}. Try: ${BACKGROUND_IDS.join(', ')}`);
    }
    const now = mine() || byDefault();
    io.out([h('span', { class: 'acc' }, 'backgrounds'), h('span', { class: 'dim' }, `  for ${slug}  (now: ${nameOf(now)})`)]);
    const w = Math.max(...OPTIONS.map((o) => o.name.length)) + 2;
    OPTIONS.forEach((o, i) => {
      const tags = [o.id === now ? 'current' : '', o.id === byDefault() ? 'default' : ''].filter(Boolean).join(', ');
      io.out([h('span', { class: 'ok' }, pad(String(i + 1).padStart(3), 5)), h('span', { class: o.id === now ? 'cmd' : '' }, pad(o.name, w)), h('span', { class: 'dim' }, o.desc), tags ? h('span', { class: 'cy' }, `  ← ${tags}`) : '']);
    });
    if (mine()) io.dim('     background reset: forget your choice for this page');
    TERM.ask(`pick 1-${OPTIONS.length}:`, (ans) => {
      if (!ans.trim()) return io.dim('unchanged');
      const id = find(ans);
      return id ? choose(slug, id, io) : io.err(`no such background: ${ans.trim()}`);
    }, { secret: false });
  },
});
