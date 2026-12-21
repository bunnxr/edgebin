// Quick capture: one line, straight onto a page (your own todo page unless told otherwise), from anywhere in the
// app (ctrl+alt+n), from the `capture` command, or from the installed app's "Quick capture" shortcut
// (it opens /?capture). A leading "!! " adds it as important.
import { S, api, enc, h, todoPage, toast } from './core.js';
import { escInline } from '../doc.js';
import { modal } from './popups.js';

export function openCapture(page = todoPage()) {
  if (!S.token) return toast('log in first (the terminal: login)', 'err');
  const input = h('input', { class: 'cap-in', type: 'text', placeholder: 'what to remember…', 'aria-label': 'quick capture', autocomplete: 'off', enterkeyhint: 'done' });
  const { close } = modal(`add to ~/${page}`, h('div', { class: 'cap' }, input, h('div', { class: 'dim cap-hint' }, 'enter to add · start with !! for important')), { wide: false });
  let busy = false;
  input.addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter' || e.isComposing || busy) return;
    e.preventDefault();
    let text = input.value.trim();
    if (!text) return;
    const imp = /^!!(\s|$)/.test(text);
    if (imp) text = text.replace(/^!!\s*/, '');
    if (!text) return;
    busy = true;
    try {
      await api('append/' + enc(page), { method: 'POST', json: { markdown: `- [ ] ${imp ? '!! ' : ''}${escInline(text)}`, top: true } });
      toast(`added to ~/${page}`);
      close();
    } catch (err) {
      busy = false;
      toast(err.message, 'err');
    }
  });
  setTimeout(() => input.focus(), 30);
}
