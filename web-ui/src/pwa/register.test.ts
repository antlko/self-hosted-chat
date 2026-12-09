import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const call = vi.hoisted(() => ({ phase: 'idle' }));
vi.mock('../features/calls/core', () => ({ callState: { peek: () => ({ phase: call.phase }) } }));

/** registerSW against a fake registration: when the page asks the browser for a new sw.js. */
function fakeSW() {
  const reg = { update: vi.fn(() => Promise.resolve()), addEventListener: vi.fn(), waiting: null, installing: null };
  const sw = {
    controller: {},
    register: vi.fn(() => Promise.resolve(reg)),
    getRegistration: vi.fn(() => Promise.resolve({ active: {} })),
    addEventListener: vi.fn(),
  };
  Object.defineProperty(navigator, 'serviceWorker', { value: sw, configurable: true });
  return { reg, sw };
}
/** /version.json answers with the given build ('dev' is the build id of a test run) or fails. */
const serverBuild = (b: string | Error = 'dev') =>
  vi.stubGlobal('fetch', vi.fn(() => (b instanceof Error ? Promise.reject(b) : Promise.resolve({ ok: true, json: () => Promise.resolve({ build: b }) }))));
const vis = (v: 'visible' | 'hidden') => {
  Object.defineProperty(document, 'visibilityState', { value: v, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
};

describe('registerSW update checks', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    vi.stubEnv('PROD', true);
    vi.resetModules();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it('asks for a new worker right at registration, then on foreground / online (at most every minute) and every 30 min', async () => {
    const { reg } = fakeSW();
    serverBuild();
    const m = await import('./register');
    await m.registerSW();
    expect(reg.update).toHaveBeenCalledTimes(1); // boot: no delay
    vis('hidden');
    vis('visible');
    window.dispatchEvent(new Event('online'));
    expect(reg.update).toHaveBeenCalledTimes(1); // throttled
    await vi.advanceTimersByTimeAsync(m.CHECK_MIN_MS + 1);
    vis('visible');
    expect(reg.update).toHaveBeenCalledTimes(2);
    window.dispatchEvent(new Event('online'));
    expect(reg.update).toHaveBeenCalledTimes(2); // throttled again
    await vi.advanceTimersByTimeAsync(m.CHECK_MIN_MS + 1);
    window.dispatchEvent(new Event('online'));
    expect(reg.update).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(m.CHECK_EVERY_MS);
    expect(reg.update.mock.calls.length).toBeGreaterThanOrEqual(4); // periodic while visible
  });

  it('also checks when a phone page comes back through pageshow / focus / resume (no visibilitychange)', async () => {
    const { reg } = fakeSW();
    serverBuild();
    const m = await import('./register');
    await m.registerSW();
    await vi.advanceTimersByTimeAsync(m.CHECK_MIN_MS + 1);
    window.dispatchEvent(new Event('pageshow'));
    expect(reg.update).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(m.CHECK_MIN_MS + 1);
    window.dispatchEvent(new Event('focus'));
    expect(reg.update).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(m.CHECK_MIN_MS + 1);
    document.dispatchEvent(new Event('resume'));
    expect(reg.update).toHaveBeenCalledTimes(4);
  });

  it('a check that could not reach the server does not start the one-minute pause: `online` right after asks again', async () => {
    const { reg } = fakeSW();
    serverBuild(new Error('network not up yet'));
    const m = await import('./register');
    await m.registerSW();
    await vi.advanceTimersByTimeAsync(50); // the boot check ends offline
    expect(reg.update).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event('online'));
    expect(reg.update).toHaveBeenCalledTimes(2);
  });

  it('a newer build on the server with a worker that never moves sets updateStale; the hard reset is guarded against loops', async () => {
    const { reg } = fakeSW();
    serverBuild('some-newer-build');
    const unreg = vi.fn(() => Promise.resolve(true));
    (navigator.serviceWorker as unknown as { getRegistrations: () => Promise<unknown[]> }).getRegistrations = () => Promise.resolve([{ active: {}, unregister: unreg }]);
    const del = vi.fn(() => Promise.resolve(true));
    vi.stubGlobal('caches', { keys: () => Promise.resolve(['shell-a', 'rt-a']), delete: del });
    const reload = vi.fn();
    vi.stubGlobal('location', { ...location, reload });
    const m = await import('./register');
    await m.registerSW();
    await vi.advanceTimersByTimeAsync(11_000); // WAIT_MS passes, the worker did not take over
    expect(reg.update).toHaveBeenCalled();
    expect(m.updateStale.value).toBe(true);
    expect(m.updateReady.value).toBe(false);
    sessionStorage.clear();
    call.phase = 'ringing'; // a ringing call holds even the explicit update
    expect(await m.applyUpdate()).toBe('call');
    expect(unreg).not.toHaveBeenCalled();
    call.phase = 'idle';
    expect(await m.applyUpdate()).toBe('started');
    expect(unreg).toHaveBeenCalledOnce();
    expect(del).toHaveBeenCalledTimes(2);
    expect(reload).toHaveBeenCalledOnce();
    // a second reset within the guard window does nothing (a cache that keeps serving the old build must not loop)
    expect(await m.applyUpdate()).toBe('none');
    expect(reload).toHaveBeenCalledOnce();
    expect(unreg).toHaveBeenCalledOnce();
  });

  it('no service worker at all: the build announced by the live connection offers the update, and the tap reloads through a new URL, once', async () => {
    Object.defineProperty(navigator, 'serviceWorker', { value: undefined, configurable: true });
    serverBuild(new Error('version.json unreachable'));
    vi.doMock('./version', async (orig) => ({ ...(await orig<typeof import('./version')>()), APP_BUILD: 'aaaaaaaa11111111' }));
    const replace = vi.fn();
    vi.stubGlobal('location', { href: 'https://chat.example/chats/1?x=1#h', reload: vi.fn(), replace });
    sessionStorage.clear();
    const m = await import('./register');
    const api = await import('../api/serverBuild');
    m.watchAnnouncedBuild();
    api.announceBuild('bbbbbbbb22222222');
    await vi.waitFor(() => expect(m.updateStale.value).toBe(true));
    expect(await m.applyUpdate()).toBe('started');
    expect(replace).toHaveBeenCalledWith('https://chat.example/chats/1?x=1&v=bbbbbbbb22222222#h');
    expect(await m.applyUpdate()).toBe('none'); // same build within 10 min: guarded (no loop)
    expect(replace).toHaveBeenCalledOnce();
    // the same build announced again on the next reconnect does not start another check while the offer is up
    api.announceBuild('bbbbbbbb22222222');
    vi.doUnmock('./version');
  });

  it('the cache-busting query is removed again at start (path, other query and hash kept)', async () => {
    history.replaceState(null, '', '/chats/1?x=1&v=bbbbbbbb22222222#h');
    const m = await import('./register');
    m.cleanupBustQuery();
    expect(location.pathname + location.search + location.hash).toBe('/chats/1?x=1#h');
    history.replaceState(null, '', '/?v=Build-1.2_x');
    m.cleanupBustQuery(); // a non-hex build id never stays in the URL either
    expect(location.search).toBe('');
    history.replaceState(null, '', '/?v=bad%20value!');
    m.cleanupBustQuery();
    expect(location.search).toBe('?v=bad%20value!'); // only values of our own shape
    history.replaceState(null, '', '/');
  });

  it('force update: a message from the new worker naming another build starts the safe reload path; its own build or other messages do nothing', async () => {
    const { sw } = fakeSW();
    serverBuild();
    vi.doMock('./version', async (orig) => ({ ...(await orig<typeof import('./version')>()), APP_BUILD: 'aaaaaaaa11111111' }));
    const m = await import('./register');
    await m.registerSW();
    const onMsg = sw.addEventListener.mock.calls.find((c) => c[0] === 'message')?.[1] as (e: { data: unknown }) => void;
    expect(onMsg).toBeTypeOf('function');
    onMsg({ data: { type: 'force-update', build: 'aaaaaaaa11111111' } });
    onMsg({ data: { type: 'call-push' } });
    expect(m.updateReady.value).toBe(false);
    onMsg({ data: { type: 'force-update', build: 'bbbbbbbb22222222' } });
    expect(m.updateReady.value).toBe(true); // the updater is waiting for a safe moment (busy probes, never during a call)
    vi.doUnmock('./version');
  });

  it('rollback: a fresh /version.json equal to this page outranks an old announcement', async () => {
    fakeSW();
    serverBuild('aaaaaaaa11111111'); // the server now serves the page's own build again
    vi.doMock('./version', async (orig) => ({ ...(await orig<typeof import('./version')>()), APP_BUILD: 'aaaaaaaa11111111' }));
    const m = await import('./register');
    const api = await import('../api/serverBuild');
    api.serverBuild.value = 'bbbbbbbb22222222'; // the old announcement
    expect(await m.checkNow()).toBe('current');
    expect(m.updateStale.value).toBe(false);
    vi.doUnmock('./version');
  });

  it('force-update while busy (call, recording, upload, overlay): nothing reloads until the probe lets go', async () => {
    const { sw } = fakeSW();
    serverBuild();
    vi.doMock('./version', async (orig) => ({ ...(await orig<typeof import('./version')>()), APP_BUILD: 'aaaaaaaa11111111' }));
    const reload = vi.fn();
    vi.stubGlobal('location', { href: 'https://chat.example/', reload, replace: vi.fn() });
    sessionStorage.clear();
    const { registerBusy } = await import('./busy');
    let busy = true;
    registerBusy(() => busy);
    const m = await import('./register');
    await m.registerSW();
    const onMsg = sw.addEventListener.mock.calls.find((c) => c[0] === 'message')?.[1] as (e: { data: unknown }) => void;
    document.dispatchEvent(new Event('pointerdown')); // touched: no instant reload of a fresh page
    onMsg({ data: { type: 'force-update', build: 'bbbbbbbb22222222' } });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(reload).not.toHaveBeenCalled();
    expect(m.updateReady.value).toBe(true);
    busy = false;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reload).toHaveBeenCalledOnce();
    vi.doUnmock('./version');
  });

  it('nothing known to apply: applyUpdate does nothing', async () => {
    fakeSW();
    const m = await import('./register');
    expect(await m.applyUpdate()).toBe('none');
  });

  it('the push restore after a hard reset is attempted until it works, at most twice', async () => {
    sessionStorage.clear();
    const m = await import('./register');
    expect(m.takePushRestore()).toBe(false); // no flag
    sessionStorage.setItem(m.HARD_PUSH_KEY, '1');
    expect(m.takePushRestore()).toBe(true); // 1st start; it fails: the flag stays
    expect(m.takePushRestore()).toBe(true); // 2nd start
    expect(m.takePushRestore()).toBe(false); // given up
    expect(sessionStorage.getItem(m.HARD_PUSH_KEY)).toBeNull();
    sessionStorage.setItem(m.HARD_PUSH_KEY, '1');
    expect(m.takePushRestore()).toBe(true);
    m.pushRestored(); // it worked
    expect(m.takePushRestore()).toBe(false);
  });

  it('a rejected check is ignored (tried again at the next trigger)', async () => {
    const { reg } = fakeSW();
    reg.update.mockRejectedValue(new Error('offline'));
    const m = await import('./register');
    await expect(m.registerSW()).resolves.toBe(reg);
  });
});
