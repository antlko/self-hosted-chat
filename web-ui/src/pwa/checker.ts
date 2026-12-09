/**
 * "Is there a newer build, and can this page reach it?" with injected dependencies (unit-testable).
 *
 * The browser's own service-worker update check can be blind: a cache in front of the server may keep handing out an old sw.js, a
 * phone may never have navigated, a frozen page may have missed `controllerchange`. So the page also asks the server directly
 * (/version.json, no cache) and compares it with the build compiled into this page:
 *   current  the same build: nothing to do
 *   ready    a newer build, and its worker is installed and active (or becomes so within WAIT_MS): reloading is enough
 *   stale    a newer build exists but the worker would not move (stale cache in front) or there is no worker: only a hard reset reaches it
 *   offline  the server could not be asked
 */
export type CheckResult = 'current' | 'ready' | 'stale' | 'offline';

/** How long the worker gets to install and take over after reg.update() before the page calls the edge stale. */
export const WAIT_MS = 10_000;

export interface CheckDeps {
  build: string;
  serverBuild(): Promise<string | null>;
  /** reg.update(); never rejects the check. */
  update(): Promise<void>;
  /** True once a newer worker is active under this page (the updater is pending). */
  pending(): boolean;
  /** Resolves true as soon as `pending()` turns true, false after `ms`. */
  waitPending(ms: number): Promise<boolean>;
  /** Whether this page has a service worker registration at all (false: unsupported, blocked, registration failed). */
  hasWorker(): boolean;
  /** The app build of the active worker (asks it), null if unknown / it does not answer. */
  workerBuild(): Promise<string | null>;
  /** The worker is already the new one but this page missed its takeover: start the normal reload policy. */
  markReady(): void;
}

export async function checkForUpdate(d: CheckDeps, waitMs = WAIT_MS): Promise<CheckResult> {
  if (d.pending()) return 'ready';
  // the browser's own check starts at once (and may find the worker through a path /version.json cannot see) while the server is asked
  const browser = d.update().catch(() => undefined);
  const remote = await d.serverBuild();
  await browser;
  if (remote === null) return d.pending() ? 'ready' : 'offline';
  if (remote === d.build) return d.pending() ? 'ready' : 'current';
  if (d.pending()) return 'ready';
  // no worker to wait for (unsupported / blocked / never registered): only a reload can reach the new build
  if (!d.hasWorker()) return 'stale';
  // the worker may be the new one already (this page just missed its takeover): a plain reload is enough
  if ((await d.workerBuild()) === remote) {
    d.markReady();
    return 'ready';
  }
  // otherwise a newer worker may be installing right now; if it never takes over, an old sw.js is being served
  return (await d.waitPending(waitMs)) ? 'ready' : 'stale';
}
