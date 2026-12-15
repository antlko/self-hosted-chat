/**
 * Slash-command parser (ADR-015). Pure: no DOM, no state.
 *
 * The popup is open only while the WHOLE field value looks like `/token` or `/token args` (one line), the caret is after the slash, and the token
 * names an available command. Everything else (leading space, `//`, text before the slash, capital letters, a second line, an unknown word, a dismissed
 * popup) is ordinary text and is sent as typed.
 *  - Without a space the token only has to be a PREFIX of a command or alias (`/fi` finds `/file`).
 *  - With a space ("/todo Groceries") the token must be a whole command or alias; the rest is `args`. Otherwise `/fi hello` would run `/file`.
 * The separator is a space, a tab or a no-break space (not any `\s`: a newline must end the command).
 */
export interface CmdDef {
  id: string;
  cmd: string;
  aliases?: readonly string[];
}

export interface CmdMatch<T extends CmdDef> {
  action: T;
  /** The command word that matched (the alias when the user is typing an alias). */
  name: string;
}

export interface Parsed<T extends CmdDef> {
  token: string;
  args: string;
  /** Rows to show (<= MAX_ROWS), in registry order. */
  matches: CmdMatch<T>[];
  /** The token is a complete command or alias. */
  exact: CmdMatch<T> | null;
}

export const MAX_ROWS = 6;
const RE = /^\/([a-z]*)(?:[ \t\u00a0](.*))?$/;

export function parseCommand<T extends CmdDef>(value: string, caret: number, cmds: readonly T[], dismissed = false): Parsed<T> | null {
  if (dismissed || caret < 1 || value.charCodeAt(0) !== 47) return null;
  const m = RE.exec(value);
  if (!m) return null;
  const token = m[1]!;
  const hasArgs = m[2] !== undefined;
  const matches: CmdMatch<T>[] = [];
  let exact: CmdMatch<T> | null = null;
  for (const action of cmds) {
    const names = [action.cmd, ...(action.aliases ?? [])];
    const hit = names.find((n) => n === token) ?? (hasArgs ? undefined : names.find((n) => n.startsWith(token)));
    if (hit === undefined) continue;
    const one = { action, name: hit };
    if (hit === token && !exact) exact = one;
    matches.push(one);
  }
  if (!matches.length) return null;
  return {
    token,
    args: hasArgs ? m[2]!.trim() : '',
    matches: matches.slice(0, MAX_ROWS),
    exact,
  };
}
