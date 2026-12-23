// The background behind a page. (The terminal command `background` is in cmd-background.js.) What you choose is for the page you are on and for you only:
// it is kept on your account, so every device you log in on shows it, and nobody else sees it. A guest's choice stays in
// their browser. The pictures and their list are in ../backgrounds/; build.mjs makes the css (body[data-bg='<id>']).

import { LS, S, isTodoPage } from './core.js';
import { isNoteLang } from '../doc.js';
import { defaultBackground } from '../backgrounds/titles.js';
import { BACKGROUNDS, NO_BACKGROUND, validBackground } from '../backgrounds/list.js';

export let chosen = {}; // page -> background id, or 'none'
try { chosen = JSON.parse(LS.get('bgs', '{}')) || {}; } catch {}

// what a page has until you choose: it depends on its title and kind (titles.js); code pages have none
export const byDefault = () => {
  if (!isNoteLang(S.doc?.lang || S.page?.meta?.l)) return NO_BACKGROUND;
  return defaultBackground(S.page?.meta?.t || (S.slug || '').split('/').pop(), isTodoPage());
};
export const mine = () => (Object.hasOwn(chosen, S.slug) && validBackground(chosen[S.slug]) ? chosen[S.slug] : null);
export const nameOf = (id) => BACKGROUNDS.find((b) => b.id === id)?.name || 'None';

// called on every draw of a page
export function applyBackground() {
  const plain = !S.slug || S.invalid || S.needAuth || S.burnGate || S.burned || S.rev != null || (S.notFound && !S.token);
  const id = plain ? NO_BACKGROUND : mine() || byDefault();
  if (id === NO_BACKGROUND) delete document.body.dataset.bg;
  else document.body.dataset.bg = id;
}

// what the server has for this account (null: nobody is logged in any more)
export function setBackgrounds(map) {
  chosen = map || {};
  LS.set('bgs', Object.keys(chosen).length ? JSON.stringify(chosen) : null);
  applyBackground();
}

// a renamed page keeps its background (the server moves its own record)
export function moveBackground(from, to) {
  if (!Object.hasOwn(chosen, from)) return;
  const { [from]: id, ...rest } = chosen;
  setBackgrounds({ ...rest, [to]: id });
}

// what the command offers
export const OPTIONS = [...BACKGROUNDS, { id: NO_BACKGROUND, name: 'None', desc: 'a plain page' }];
export const BACKGROUND_IDS = OPTIONS.map((o) => o.id);
