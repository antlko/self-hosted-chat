/** Keeps the screen on during a call (Screen Wake Lock; silently absent on old browsers). Re-acquired when the tab becomes visible. */
interface Sentinel {
  release(): Promise<void>;
}
let lock: Sentinel | null = null;
let want = false;
/** A request that has not answered yet: a second one must not start (its sentinel would overwrite the first, which then never gets released). */
let requesting = false;

async function acquire(): Promise<void> {
  const wl = (navigator as { wakeLock?: { request(t: 'screen'): Promise<Sentinel> } }).wakeLock;
  if (!wl || lock || requesting || !want || document.visibilityState !== 'visible') return;
  requesting = true;
  try {
    lock = await wl.request('screen');
    if (!want) await release();
  } catch {
    lock = null;
  } finally {
    requesting = false;
  }
}
async function release(): Promise<void> {
  const l = lock;
  lock = null;
  try {
    await l?.release();
  } catch {
    /* already released */
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    lock = null; // the browser drops the lock when the tab is hidden
    void acquire();
  }
});

export function keepAwake(on: boolean): void {
  want = on;
  if (on) void acquire();
  else void release();
}
