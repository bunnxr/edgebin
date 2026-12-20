// Site-wide display settings ("caret", "font", "theme" → "Everyone"), kept in the directory.
// Only known values are accepted; the browser maps them to styles (public/assets/js/prefs.js).

import { validTz } from './todo.js';

export const ALLOWED = {
  caret: ['smooth', 'block', 'underline', 'line', 'native'],
  theme: ['dark', 'light', 'oled'],
  font: ['default', 'inconsolata', 'source-code-pro', 'ubuntu-mono', 'roboto-mono', 'open-sans'],
};

// caret, font and theme are display choices: each person has their own, and the admin can also set the site-wide default
export const DISPLAY_KEYS = Object.keys(ALLOWED);

export function cleanSettings(input) {
  const out = {};
  // when the to-do day turns over (src/todo.js): a time zone name and the hour of the day
  if (typeof input?.todoTz === 'string' && validTz(input.todoTz)) out.todoTz = input.todoTz;
  if (Number.isInteger(input?.todoHour) && input.todoHour >= 0 && input.todoHour < 24) out.todoHour = input.todoHour;
  for (const [k, vals] of Object.entries(ALLOWED)) if (vals.includes(input?.[k]) || input?.[k] === null) out[k] = input[k]; // null = forget it
  return out;
}
