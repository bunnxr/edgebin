// The page skeleton: header (brand + icons), main view, status bar, file picker. updateBrand() sets the title.
import { $, S, h, isTodoSlug, svg } from './core.js';
import { go } from './nav.js';
import { startEdit } from './popups.js';
import { uploadFiles } from './images.js';
import { TERM } from './terminal.js';
import { PAL } from './palette.js';
import { openTasks } from './tasks.js';

export const app = $('#app');
export const view = h('main', { id: 'view' });
export const status = h('footer', { class: 'status' });
export const brand = h('a', { class: 'brand', href: '/', onclick: (e) => { if (e.ctrlKey || e.metaKey) return; e.preventDefault(); go('index'); } }, S.site);
// Header buttons: a small dock. Each shows a label with its shortcut on hover, and a highlight
// glides to whichever button the pointer is on (CSS vars --gx / --gw on the dock, see app.css).
const dockBtn = (ic, tip, key, onclick, cls = '') => h('button', { class: 'ib ' + cls, 'data-ic': ic, 'data-tip': tip, 'data-key': key, 'aria-label': tip, onclick }, svg(ic));
export const userBtn = dockBtn('user', 'Account', '', () => { TERM.open(); TERM.run(S.token ? 'whoami' : 'login'); }, 'user');
// the task history button: only on to-do pages (updateBrand shows and hides it)
const tasksBtn = dockBtn('tasks', 'Task history', '', () => openTasks());
tasksBtn.style.display = 'none';
const dock = h('nav', { class: 'icons' },
  dockBtn('home', 'Home', 'g', () => go('index')),
  dockBtn('search', 'Open page', 'ctrl+k', () => PAL.open('pages')),
  dockBtn('newpage', 'New page', 'n', () => PAL.open('new')),
  tasksBtn,
  dockBtn('term', 'Terminal', '`', () => TERM.toggle()),
  dockBtn('edit', 'Edit', 'e', () => startEdit()),
  h('span', { class: 'dock-sep', 'aria-hidden': 'true' }),
  userBtn,
);
dock.addEventListener('pointerover', (e) => {
  const b = e.target.closest('.ib');
  if (!b || !dock.contains(b)) return;
  dock.style.setProperty('--gx', b.offsetLeft + 'px');
  dock.style.setProperty('--gw', b.offsetWidth + 'px');
  dock.classList.add('glide');
});
dock.addEventListener('pointerleave', () => dock.classList.remove('glide'));
export const top = h('header', { class: 'top' }, brand, dock);
export const filePick = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true });
filePick.addEventListener('change', () => { uploadFiles([...filePick.files]); filePick.value = ''; });
app.append(top, view, status, h('div', { class: 'toasts' }), filePick);

// The main page always shows the site name; other pages show their own name.
export function pageName() {
  return S.page?.meta?.t || S.slug;
}
export function updateBrand() {
  const home = S.slug === 'index' && S.rev == null;
  brand.textContent = home ? S.site : pageName() + (S.rev != null ? '@' + S.rev : '');
  brand.title = home ? 'home' : `~/${S.slug} · ${S.site}`;
  tasksBtn.style.display = isTodoSlug(S.slug) && S.rev == null ? '' : 'none';
  document.title = home ? S.site : `${pageName()} · ${S.site}`;
}
