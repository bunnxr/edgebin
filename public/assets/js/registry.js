// The command registry shared by the terminal and the palette. No imports, so command files can
// register with cmd() as they load, whatever order the browser evaluates modules in.

export const CMDS = {};
export function cmd(names, spec) {
  const [name, ...aliases] = names.split(' ');
  CMDS[name] = { ...spec, name };
  for (const a of aliases) CMDS[a] = { ...spec, name, alias: true };
}
