const hooked = new WeakSet<object>();

/**
 * logoutAndWipe() must erase the search index too, whatever the tab role: the index is deleted (and confirmed deleted) through
 * `engine.onWipe`, which runs BEFORE the engine clears its own store. Never blocks the logout. Registered once per engine.
 */
export function installWipe(
  engine: { onWipe: (hook: () => Promise<void>) => unknown },
  deps: { service: () => { wipe(): Promise<void> } | null; deleteDb: () => Promise<unknown>; before?: () => void },
): boolean {
  if (hooked.has(engine)) return false;
  hooked.add(engine);
  engine.onWipe(async () => {
    deps.before?.();
    const s = deps.service();
    try {
      if (s) await s.wipe();
    } finally {
      await deps.deleteDb(); // also when the service never started (worker not loaded) or its wipe failed: the database still exists
    }
  });
  return true;
}
