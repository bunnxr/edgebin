// The page skeleton: header (brand + icons), main view, status bar, file picker. updateBrand() sets the title.
import { $, S, h, svg } from './core.js';
import { go } from './nav.js';
import { startEdit } from './popups.js';
import { uploadFiles } from './images.js';
import { TERM } from './terminal.js';
import { PAL } from './palette.js';

export const app = $('#app');
export const view = h('main', { id: 'view' });
export const status = h('footer', { class: 'status' });
export const brand = h('a', { class: 'brand', href: '/', onclick: (e) => { if (e.ctrlKey || e.metaKey) return; e.preventDefault(); go('index'); } }, S.site);
export const userBtn = h('button', { class: 'ib user', title: 'login / whoami', onclick: () => { TERM.open(); TERM.run(S.token ? 'whoami' : 'login'); } }, svg('user'));
export const top = h('header', { class: 'top' },
  brand,
  h('nav', { class: 'icons' },
    h('button', { class: 'ib', title: 'home (g)', onclick: () => go('index') }, svg('home')),
    h('button', { class: 'ib', title: 'open page (ctrl+space or ctrl+k)', onclick: () => PAL.open('pages') }, svg('search')),
    h('button', { class: 'ib', title: 'new page (n)', onclick: () => PAL.open('new') }, svg('newpage')),
    h('button', { class: 'ib', title: 'terminal (`)', onclick: () => TERM.toggle() }, svg('term')),
    h('button', { class: 'ib', title: 'edit (e)', onclick: () => startEdit() }, svg('edit')),
    userBtn,
  ),
);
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
  document.title = home ? S.site : `${pageName()} · ${S.site}`;
}
