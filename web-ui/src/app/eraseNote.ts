import { signal } from '@preact/signals';

/** Key suffixes for the one-line notes eraseThisDevice can leave for the first-run screen. */
export const NOTES: Record<string, string> = { serverKept: 'acct.serverKept' };
/** The i18n key to show once on the first-run screen, or null. */
export const eraseNote = signal<string | null>(null);

/** Reads and removes the note an erase left in sessionStorage (called once at boot, before the first render of the onboarding screens). */
export function loadEraseNote(ss: Pick<Storage, 'getItem' | 'removeItem'> | undefined = safe()): void {
  try {
    const v = ss?.getItem('erase-note');
    if (v) ss!.removeItem('erase-note');
    eraseNote.value = (v && NOTES[v]) || null;
  } catch {
    eraseNote.value = null;
  }
}
function safe(): Storage | undefined {
  try {
    return sessionStorage;
  } catch {
    return undefined;
  }
}
