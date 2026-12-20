// The command registry shared by the terminal and the palette. No imports, so command files can
// register with cmd() as they load, whatever order the browser evaluates modules in.

export const CMDS = {};
export function cmd(names, spec) {
  const [name, ...aliases] = names.split(' ');
  CMDS[name] = { ...spec, name };
  for (const a of aliases) CMDS[a] = { ...spec, name, alias: true };
}

// The list shown in the help window (public/assets/js/help.js). Whoever adds a keyboard shortcut lists it here:
//   shortcut('Group', 'ctrl+k / ctrl+space', 'what it does')     (alternatives separated by " / ", keys by "+")
export const SHORTCUTS = [];
export function shortcut(group, keys, desc) { SHORTCUTS.push({ group, keys, desc }); }
