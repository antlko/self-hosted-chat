/**
 * "Lock now" must leave no decrypted content in the UI layer. Modules that keep plaintext (media object URLs, decoded audio, snippets,
 * result lists, open menus, pending replies...) register a small clear function here when they load; app/state.ts runs them all when the
 * session becomes locked. Registering at module load means a chunk that was never loaded has nothing to clear.
 */
const hooks = new Set<() => void>();
let gen = 0;
/** Changes every time the app is locked: async work that started before can tell that its result must be dropped. */
export const lockGeneration = (): number => gen;

export function onLock(fn: () => void): void {
  hooks.add(fn);
}

/** Runs every registered clear function; one failing hook never stops the others. */
export function runLockCleanup(): void {
  gen++;
  for (const h of [...hooks]) {
    try {
      h();
    } catch {
      /* best effort */
    }
  }
}
