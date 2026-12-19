// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { MemoryStore } from '../store/memory';
import { Session } from './session';
import { Engine } from '../engine/engine';
import { ManualEnv } from '../api/env';

const open = (store: MemoryStore, extra = {}) => Session.open(store, { origin: 'http://x', ...extra });
const iters = (blob: Uint8Array) => new DataView(blob.buffer, blob.byteOffset).getUint32(1);

describe('Session keys and app-lock', () => {
  it('first run creates non-extractable keys, a signed prekey and a device-wrapped LDK; reopen restores them', async () => {
    const store = new MemoryStore();
    const s = await open(store);
    expect(s.state).toBe('unregistered');
    expect(s.hasKeys).toBe(false);
    await s.createKeys();
    await s.createKeys(); // idempotent
    expect(s.hasKeys).toBe(true);
    expect(s.identity.privateKey.extractable).toBe(false);
    expect(s.spks[0]!.privateKey.extractable).toBe(false);
    expect(s.spks[0]!).toMatchObject({ keyId: 1, published: false });
    const sealed = await s.seal('label', new Uint8Array([1, 2, 3]));
    expect(await s.open('label', sealed)).toEqual(new Uint8Array([1, 2, 3]));
    await expect(s.open('other-label', sealed)).rejects.toMatchObject({ code: 'AUTH_FAILED' }); // blobs are bound to their record
    const again = await open(store);
    expect(again.hasKeys).toBe(true);
    expect(again.deviceId).toBe(s.deviceId);
    expect(await again.open('label', sealed)).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('app-lock uses 600000 PBKDF2 iterations by default and refuses weaker blobs', async () => {
    const store = new MemoryStore();
    const s = await open(store);
    await s.createKeys();
    const sealed = await s.seal('x', new Uint8Array([9]));
    await s.enableAppLock('hunter2 hunter2');
    const dev = (await store.getMeta<{ ldkLock: Uint8Array; ldkWrapped?: Uint8Array }>('device'))!;
    expect(iters(dev.ldkLock)).toBe(600_000);
    expect(dev.ldkWrapped).toBeUndefined();
    s.lock();
    await expect(s.seal('x', new Uint8Array([1]))).rejects.toMatchObject({ code: 'LOCKED' });
    await expect(s.unlock('wrong')).rejects.toMatchObject({ code: 'WRONG_PASSPHRASE' });
    await s.unlock('hunter2 hunter2');
    expect(await s.open('x', sealed)).toEqual(new Uint8Array([9])); // same LDK as before the lock

    // a blob wrapped with fewer iterations than the policy minimum is rejected (downgrade guard)
    const weak = await open(new MemoryStore(), { lockIterations: 1000 });
    await weak.createKeys();
    await weak.enableAppLock('pw pw pw pw pw pw');
    const weakDev = (await (weak as unknown as { store: MemoryStore }).store.getMeta<{ ldkLock: Uint8Array }>('device'))!;
    expect(iters(weakDev.ldkLock)).toBe(1000);
    const strict = await open((weak as unknown as { store: MemoryStore }).store, { minIterations: 600_000 });
    expect(strict.state).toBe('unregistered'); // not registered yet; lock state still enforced below
    await expect(strict.unlock('pw pw pw pw pw pw')).rejects.toMatchObject({ code: 'WRONG_PASSPHRASE' });
    const lenient = await open((weak as unknown as { store: MemoryStore }).store, { minIterations: 1000 });
    await lenient.unlock('pw pw pw pw pw pw');

    // disabling restores the device-key wrapping
    await s.disableAppLock('hunter2 hunter2');
    expect(s.appLockEnabled).toBe(false);
    const reopened = await open(store);
    expect(await reopened.open('x', sealed)).toEqual(new Uint8Array([9]));
  }, 30_000);
});

describe('Session.refresh with a record', () => {
  it('a locked session stays locked (no LDK appears in memory); an unlocked one keeps its LDK', async () => {
    const store = new MemoryStore();
    const s = await open(store);
    await s.createKeys();
    await s.enableAppLock('hunter2 hunter2');
    const ldk = () => (s as unknown as { ldkKey?: CryptoKey }).ldkKey;
    const key = ldk();
    expect(key).toBeDefined();
    await s.refresh();
    expect(ldk()).toBe(key);
    s.lock();
    expect(ldk()).toBeUndefined();
    await s.refresh();
    expect(ldk()).toBeUndefined();
    await expect(s.seal('l', new Uint8Array([1]))).rejects.toBeDefined();
  });
});

describe('storage.persist()', () => {
  const mk = (storage: unknown) =>
    Engine.create({ store: new MemoryStore(), baseUrl: 'http://x', origin: 'http://x', env: new ManualEnv(), storage: storage as never });
  it('is guarded: absent API, throwing API and granted/denied are all handled', async () => {
    expect(await (await mk(null)).requestPersistence()).toBeUndefined();
    expect(await (await mk({})).requestPersistence()).toBeUndefined();
    expect(await (await mk({ persist: async () => true })).requestPersistence()).toBe(true);
    expect(await (await mk({ persist: async () => false })).requestPersistence()).toBe(false);
    expect(
      await (
        await mk({
          persist: async () => {
            throw new Error('denied');
          },
        })
      ).requestPersistence(),
    ).toBeUndefined();
  });
});
