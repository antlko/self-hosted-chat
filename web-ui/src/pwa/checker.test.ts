import { describe, expect, it, vi } from 'vitest';
import { checkForUpdate, type CheckDeps } from './checker';
import { fetchServerBuild, versionLabel } from './version';

function deps(over: Partial<CheckDeps> = {}): CheckDeps & { updated: ReturnType<typeof vi.fn> } {
  let pending = false;
  const updated = vi.fn(() => Promise.resolve());
  return {
    build: 'B1',
    serverBuild: () => Promise.resolve('B1'),
    update: updated,
    pending: () => pending,
    waitPending: () => Promise.resolve(false),
    workerBuild: () => Promise.resolve(null),
    hasWorker: () => true,
    markReady: () => void (pending = true),
    updated,
    ...over,
  };
}

describe('checkForUpdate', () => {
  it('same build: current (the browser check still runs)', async () => {
    const d = deps();
    expect(await checkForUpdate(d)).toBe('current');
    expect(d.updated).toHaveBeenCalledOnce();
  });
  it('server unreachable: offline', async () => {
    expect(await checkForUpdate(deps({ serverBuild: () => Promise.resolve(null) }))).toBe('offline');
  });
  it('newer build and the worker takes over: ready', async () => {
    expect(await checkForUpdate(deps({ serverBuild: () => Promise.resolve('B2'), waitPending: () => Promise.resolve(true) }))).toBe('ready');
  });
  it('newer build, worker never moves and is an old one: stale', async () => {
    expect(await checkForUpdate(deps({ serverBuild: () => Promise.resolve('B2'), workerBuild: () => Promise.resolve('B1') }))).toBe('stale');
  });
  it('newer build, the worker is the new one already (the page missed controllerchange): ready without waiting', async () => {
    const wait = vi.fn(() => Promise.resolve(false));
    const d = deps({ serverBuild: () => Promise.resolve('B2'), workerBuild: () => Promise.resolve('B2'), waitPending: wait });
    expect(await checkForUpdate(d)).toBe('ready');
    expect(wait).not.toHaveBeenCalled();
    expect(d.pending()).toBe(true);
  });
  it('newer build and no service worker at all: stale at once (nothing to wait for)', async () => {
    const wait = vi.fn(() => Promise.resolve(false));
    expect(await checkForUpdate(deps({ serverBuild: () => Promise.resolve('B2'), hasWorker: () => false, waitPending: wait }))).toBe('stale');
    expect(wait).not.toHaveBeenCalled();
  });
  it('already pending: ready, nothing asked', async () => {
    const d = deps({ pending: () => true, serverBuild: vi.fn(() => Promise.resolve('B2')) });
    expect(await checkForUpdate(d)).toBe('ready');
    expect(d.serverBuild).not.toHaveBeenCalled();
  });
  it('a rejecting update() does not break the check', async () => {
    expect(await checkForUpdate(deps({ update: () => Promise.reject(new Error('x')), serverBuild: () => Promise.resolve('B1') }))).toBe('current');
  });
});

describe('fetchServerBuild / versionLabel', () => {
  it('asks /version.json with a nonce and no-store and returns the build', async () => {
    const f = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ build: 'abc' }) } as Response));
    expect(await fetchServerBuild(f)).toBe('abc');
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/^\/version\.json\?n=[a-z0-9]+$/);
    expect(init.cache).toBe('no-store');
  });
  it('null for errors, bad status and bad bodies', async () => {
    expect(await fetchServerBuild(() => Promise.reject(new Error('x')))).toBeNull();
    expect(await fetchServerBuild(() => Promise.resolve({ ok: false } as Response))).toBeNull();
    expect(await fetchServerBuild(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) } as Response))).toBeNull();
    expect(await fetchServerBuild(() => Promise.resolve({ ok: true, json: () => Promise.reject(new Error('html')) } as Response))).toBeNull();
  });
  it('label', () => {
    expect(versionLabel('v1.7.0', '0123456789abcdef')).toBe('v1.7.0 (01234567)');
    expect(versionLabel('dev', '0123456789abcdef')).toBe('01234567');
  });
});
