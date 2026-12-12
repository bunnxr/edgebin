// The status bar at the bottom (mode, page, language, who is here, user).
import { $, S, ago, h } from './core.js';
import { langLabel } from './lang.js';
import { status, userBtn } from './layout.js';
import { LIVE, canEdit } from './live.js';
import { TERM } from './terminal.js';
import { openLangMenu } from './render.js';
import { PAL } from './palette.js';

export function updateStatus() {
  const p = S.page;
  const m = p?.meta;
  const ls = LIVE.st.status;
  const mode = TERM.isOpen() ? 'Term' : ls === 'live' ? (canEdit() ? 'Live' : 'View') : ls === 'offline' ? 'Offline' : ls === 'connecting' ? 'Sync' : 'View';
  const who = S.user || (S.token ? 'root' : '');
  status.replaceChildren(...[
    h('span', { class: 'mode m-' + mode.toLowerCase(), title: ls === 'offline' ? 'reconnecting… edits are kept and sent when back' : '' }, mode),
    h('span', null, '~/' + S.slug + (S.rev != null ? '@' + S.rev : '')),
    S.doc || m
      ? canEdit()
        ? h('span', { class: 'langbtn click', title: 'language: click to change or detect', onclick: (e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); openLangMenu(r.left, r.top); } }, langLabel(S.doc?.lang || m.l))
        : h('span', { class: 'hide-sm' }, langLabel(S.doc?.lang || m.l))
      : null,
    m ? h('span', { class: 'hide-sm' }, 'rev ' + m.r) : null,
    m ? h('span', { class: 'hide-sm' }, m.v) : null,
    LIVE.st.peers.length > 1 ? h('span', { class: 'hide-sm' }, `${LIVE.st.peers.length} here`) : null,
    m?.x ? h('span', { class: 'hide-sm', style: 'color:var(--orange)' }, 'exp ' + ago(m.x)) : null,
    h('span', { class: 'grow' }),
    h('span', { class: 'r hide-sm click', onclick: () => PAL.open('pages') }, 'ctrl+space palette'),
    h('span', { class: 'r hide-sm click', onclick: () => TERM.toggle() }, '` terminal'),
    h('span', { class: 'r auth click' + (who ? ' on' : ''), onclick: () => { TERM.open(); TERM.run(S.token ? 'whoami' : 'login'); } }, who ? '● ' + who : '○ guest'),
  ].filter(Boolean));
  userBtn.classList.toggle('on', !!S.token);
  const tip = who ? `Logged in as ${who}` : 'Log in';
  userBtn.dataset.tip = tip;
  userBtn.setAttribute('aria-label', tip);
}
