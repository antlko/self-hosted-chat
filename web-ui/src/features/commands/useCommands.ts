import { useMemo, useRef, useState } from 'preact/hooks';
import { parseCommand, type CmdMatch, type Parsed } from './parse';
import type { Command } from '../actions/registry';

export const LIST_ID = 'cmd-list';
export const optionId = (i: number): string => `${LIST_ID}-${i}`;

export interface CommandState {
  /** The popup content, or null when the field is ordinary text. */
  parsed: Parsed<Command> | null;
  index: number;
  setIndex(i: number): void;
  /** Call after every edit of the field and when the chat opens (it also lifts an Esc dismissal once the field is cleared). */
  sync(el: HTMLTextAreaElement): void;
  /** Key handling for the field; true = handled (the caller prevents the default). Not called during IME composition. */
  onKeyDown(e: KeyboardEvent, el: HTMLTextAreaElement, run: (m: CmdMatch<Command>, args: string) => void): boolean;
}

/**
 * State of the `/` popup. The popup is derived from the field's text (a snapshot taken by `sync`) and the commands available in this chat; the only
 * extra state is "dismissed with Esc" (kept until the field is cleared) and the highlighted row.
 */
export function useCommands(cmds: Command[]): CommandState {
  const [snap, setSnap] = useState({ value: '', caret: 0 });
  const [dismissed, setDismissed] = useState(false);
  const [index, setIndexRaw] = useState(0);
  const dis = useRef(false);
  const lastToken = useRef('');

  const parsed = useMemo(() => parseCommand(snap.value, snap.caret, cmds, dismissed), [snap, cmds, dismissed]);
  const setIndex = (i: number) => setIndexRaw(i);

  const sync = (el: HTMLTextAreaElement) => {
    const value = el.value;
    if (value === '' || value.charCodeAt(0) !== 47) {
      dis.current = false;
      setDismissed(false);
    }
    const caret = el.selectionStart ?? value.length;
    setSnap((s) => (s.value === value && s.caret === caret ? s : { value, caret }));
    const tok = /^\/([a-z]*)/.exec(value)?.[1] ?? '';
    if (tok !== lastToken.current) {
      lastToken.current = tok;
      setIndexRaw(0);
    }
  };

  const onKeyDown: CommandState['onKeyDown'] = (e, el, run) => {
    const p = parseCommand(el.value, el.selectionStart ?? el.value.length, cmds, dis.current);
    if (!p) return false;
    const n = p.matches.length;
    const at = Math.min(index, n - 1);
    if (e.key === 'Escape') {
      dis.current = true;
      setDismissed(true);
      return true;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      setIndexRaw((at + (e.key === 'ArrowDown' ? 1 : n - 1)) % n);
      return true;
    }
    const plain = !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;
    if ((e.key === 'Enter' || e.key === 'Tab') && plain) {
      run(p.matches[at]!, p.args);
      return true;
    }
    return false;
  };

  return {
    parsed,
    index: parsed ? Math.min(index, parsed.matches.length - 1) : 0,
    setIndex,
    sync,
    onKeyDown,
  };
}
