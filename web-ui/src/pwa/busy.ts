/**
 * Things a silent app update must never interrupt (an active call, a voice recording being made or reviewed, a first-run / restore /
 * move flow). Modules register a probe; the updater asks before it reloads the page.
 */
const probes = new Set<() => boolean>();

/** Returns an unregister function. */
export function registerBusy(probe: () => boolean): () => void {
  probes.add(probe);
  return () => probes.delete(probe);
}

export function isBusy(): boolean {
  for (const p of probes) {
    try {
      if (p()) return true;
    } catch {
      /* a broken probe never blocks an update */
    }
  }
  return false;
}
