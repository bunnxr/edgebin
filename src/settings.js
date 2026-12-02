// Site-wide display settings ("Change Caret", "Change Fonts" → "Everyone"), kept in the directory.
// Only known values are accepted; the browser maps them to styles (public/assets/js/prefs.js).

export const ALLOWED = {
  caret: ['smooth', 'block', 'underline', 'line', 'native'],
  font: ['default', 'inconsolata', 'source-code-pro', 'ubuntu-mono', 'roboto-mono', 'open-sans'],
};

export function cleanSettings(input) {
  const out = {};
  for (const [k, vals] of Object.entries(ALLOWED)) if (vals.includes(input?.[k])) out[k] = input[k];
  return out;
}
