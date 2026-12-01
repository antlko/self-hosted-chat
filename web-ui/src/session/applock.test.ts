// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { MemoryStore } from '../store/memory';
import { type LockMirror, ZERO_LOCK_STATE, delayAfter } from './lockstate';
import { pinProblem } from './pin';
import { Session, type SessionOptions } from './session';
import { unwrapLdk, wrapLdk } from '../crypto';
import { put } from '../store/types';

const iters = (blob: Uint8Array) => new DataView(blob.buffer, blob.byteOffset).getUint32(1);
const PIN = '482915';
const BAD = '482916';

class Mirror implements LockMirror {
  v: string | null = null;
  get = () => this.v;
  set = (v: string) => void (this.v = v);
}
interface Rig {
  store: MemoryStore;
  mirror: Mirror;
  clock: { t: number };
  open: (extra?: Partial<SessionOptions>) => Promise<Session>;
}
const rig = (): Rig => {
  const store = new MemoryStore();
  const mirror = new Mirror();
  const clock = { t: 1_000_000 };
  return { store, mirror, clock, open: (extra = {}) => Session.open(store, { origin: 'http://x', lockIterations: 1000, minIterations: 1000, lockMirror: mirror, now: () => clock.t, ...extra }) };
};
async function lockedPin(r: Rig, extra: Partial<SessionOptions> = {}): Promise<Session> {
  const s = await r.open(extra);
  await s.createKeys();
  await s.enableAppLock(PIN, { kind: 'pin' });
  s.lock();
  return s;
}
const wrong = async (s: Session, secret = BAD) => {
  try {
    await s.unlock(secret);
  } catch (e) {
    return e as { code: string; data?: Record<string, unknown> };
  }
  throw new Error('unlock unexpectedly succeeded');
};
const failN = async (s: Session, n: number, r: Rig) => {
  for (let i = 0; i < n; i++) {
    r.clock.t += 2 * 3_600_000; // always past any delay
    await wrong(s);
  }
};
const stored = async (r: Rig) => (await r.store.getMeta<{ failures: number; nextAllowedAt: number }>('lockState'))!;

describe('PIN rules', () => {
  it('accepts non-trivial 6-digit PINs', () => {
    for (const p of ['482915', '135792', '908172', '246810', '301942']) expect(pinProblem(p), p).toBeNull();
  });
  it.each([
    ['000000', 'same digit'], ['777777', 'same digit'],
    ['123456', 'ascending'], ['234567', 'ascending'], ['012345', 'ascending'], ['789012', 'ascending with wrap'], ['456789', 'ascending'],
    ['654321', 'descending'], ['987654', 'descending'], ['543210', 'descending'], ['210987', 'descending with wrap'],
    ['123123', 'abcabc'], ['482482', 'abcabc'], ['121212', 'ababab'], ['474747', 'ababab'],
    ['112233', 'list'], ['123321', 'list'], ['159753', 'list'], ['147258', 'list'], ['696969', 'list'], ['111222', 'list'], ['520520', 'list'],
  ])('rejects %s (%s)', (p) => expect(pinProblem(p)).toBe('trivial'));
  it('rejects wrong shapes as format', () => {
    for (const p of ['', '12345', '1234567', '12a456', '12 456', '４82915']) expect(pinProblem(p), p).toBe('format');
  });
  it('enableAppLock refuses a trivial or malformed PIN and writes nothing', async () => {
    const r = rig();
    const s = await r.open();
    await s.createKeys();
    await expect(s.enableAppLock('123456', { kind: 'pin' })).rejects.toMatchObject({ code: 'BAD_ARGUMENT', data: { reason: 'trivial' } });
    await expect(s.enableAppLock('12', { kind: 'pin' })).rejects.toMatchObject({ data: { reason: 'format' } });
    expect(s.appLockEnabled).toBe(false);
  });
});

describe('lockKind', () => {
  it('round trip, switching both ways, kind survives a reopen', async () => {
    const r = rig();
    const s = await r.open();
    await s.createKeys();
    const sealed = await s.seal('x', new Uint8Array([7]));
    expect(s.lockKind).toBeUndefined();
    await s.enableAppLock(PIN, { kind: 'pin' });
    expect(s.lockKind).toBe('pin');
    expect((await r.store.getMeta<{ lockKind: string }>('device'))!.lockKind).toBe('pin');
    s.lock();
    expect((await r.open()).lockKind).toBe('pin');
    await s.unlock(PIN);
    await s.changeAppLock(PIN, 'a long passphrase', 'passphrase');
    expect(s.lockKind).toBe('passphrase');
    const again = await r.open();
    expect(again.lockKind).toBe('passphrase');
    await expect(again.unlock(PIN)).rejects.toMatchObject({ code: 'WRONG_PASSPHRASE' });
    await again.unlock('a long passphrase');
    await again.changeAppLock('a long passphrase', '918273', 'pin');
    const third = await r.open();
    expect(third.lockKind).toBe('pin');
    await third.unlock('918273');
    expect(await third.open('x', sealed)).toEqual(new Uint8Array([7])); // same LDK throughout
  });

  it('a lock written before PINs existed (no lockKind) is a passphrase', async () => {
    const r = rig();
    const s = await r.open();
    await s.createKeys();
    await s.enableAppLock('old passphrase');
    const dev = (await r.store.getMeta<Record<string, unknown>>('device'))!;
    delete dev.lockKind;
    await r.store.apply([put('meta', { key: 'device', value: dev as never })]);
    const old = await r.open();
    expect(old.lockKind).toBe('passphrase');
    expect((await old.lockStatus()).kind).toBe('passphrase');
    await old.unlock('old passphrase');
  });

  it('changeAppLock writes ldkLock and lockKind in ONE store write', async () => {
    const r = rig();
    const s = await r.open();
    await s.createKeys();
    await s.enableAppLock(PIN, { kind: 'pin' });
    const keys: string[] = [];
    const orig = r.store.apply.bind(r.store);
    r.store.apply = async (ops) => {
      for (const o of ops) if (o.op === 'put' && o.table === 'meta') keys.push((o.value as { key: string }).key);
      return orig(ops);
    };
    await s.changeAppLock(PIN, 'new passphrase', 'passphrase');
    const dev = (await r.store.getMeta<{ lockKind: string; ldkLock: Uint8Array }>('device'))!;
    expect(dev.lockKind).toBe('passphrase');
    await expect(unwrapLdk('new passphrase', dev.ldkLock, { minIterations: 1000 })).resolves.toBeTruthy();
    // the device record (lock blob + kind) is written exactly once; the old secret's check only touches the throttle record
    expect(keys.filter((k) => k === 'device')).toHaveLength(1);
  });

  it('a PIN blob has 1,000,000 iterations, a passphrase blob 600,000 (defaults)', async () => {
    const r = rig();
    const s = await r.open({ lockIterations: undefined, minIterations: undefined });
    await s.createKeys();
    await s.enableAppLock(PIN, { kind: 'pin' });
    expect(iters((await r.store.getMeta<{ ldkLock: Uint8Array }>('device'))!.ldkLock)).toBe(1_000_000);
    s.lock();
    await s.unlock(PIN); // the 600k guard accepts 1M
    await s.changeAppLock(PIN, 'some passphrase', 'passphrase');
    expect(iters((await r.store.getMeta<{ ldkLock: Uint8Array }>('device'))!.ldkLock)).toBe(600_000);
    await s.changeAppLock('some passphrase', '918273', 'pin');
    expect(iters((await r.store.getMeta<{ ldkLock: Uint8Array }>('device'))!.ldkLock)).toBe(1_000_000);
    // the downgrade guard still refuses blobs under 600,000
    const weak = await wrapLdk('x', new Uint8Array(32), { iterations: 1000 });
    await expect(unwrapLdk('x', weak)).rejects.toMatchObject({ code: 'MALFORMED' });
  }, 60_000);
});

describe('throttle', () => {
  it('delay table: none up to the 4th failure, then 30 s, 1 m, 5 m, 15 m, 1 h cap', () => {
    expect([1, 2, 3, 4].map(delayAfter)).toEqual([0, 0, 0, 0]);
    expect([5, 6, 7, 8, 9, 10, 50].map(delayAfter)).toEqual([30_000, 60_000, 300_000, 900_000, 3_600_000, 3_600_000, 3_600_000]);
  });

  it('is applied by the Session: attempt 5..9 each set the documented wait; attempts inside it are refused', async () => {
    const r = rig();
    const s = await lockedPin(r);
    const want = [0, 0, 0, 0, 30_000, 60_000, 300_000, 900_000, 3_600_000];
    for (let i = 0; i < 9; i++) {
      const t0 = r.clock.t;
      const e = await wrong(s);
      expect(e.code).toBe('WRONG_PASSPHRASE');
      expect(e.data).toMatchObject({ failures: i + 1 });
      if (want[i]) {
        expect((await s.lockStatus()).nextAllowedAt).toBe(t0 + want[i]!);
        await expect(s.unlock(PIN)).rejects.toMatchObject({ code: 'LOCK_THROTTLED', data: { until: t0 + want[i]! } });
        r.clock.t = t0 + want[i]!; // exactly at the deadline: allowed
      }
    }
  });

  it('a refused attempt does not run the KDF and does not count', async () => {
    const r = rig();
    const kdf = vi.fn(async () => {
      throw new Error('should not run');
    });
    const s = await lockedPin(r);
    await failN(s, 4, r);
    r.clock.t += 2 * 3_600_000;
    await wrong(s); // 5th
    const kdfSpy = await r.open({ kdf: kdf as never });
    await expect(kdfSpy.unlock(PIN)).rejects.toMatchObject({ code: 'LOCK_THROTTLED' });
    expect(kdf).not.toHaveBeenCalled();
    expect((await stored(r)).failures).toBe(5);
  });

  it('the counter is persisted BEFORE the KDF: a KDF that throws or never resolves still counts', async () => {
    for (const kdf of [async () => { throw new Error('tab killed'); }, () => new Promise<never>(() => undefined)]) {
      const r = rig();
      await lockedPin(r);
      const victim = await r.open({ kdf: kdf as never });
      void victim.unlock(PIN).catch(() => undefined); // never awaited for the hanging case: the "tab" dies here
      await vi.waitFor(async () => expect((await stored(r)).failures).toBe(1));
      const fresh = await r.open();
      expect((await fresh.lockStatus()).failures).toBe(1);
      expect((await fresh.lockStatus()).failures).toBe(1);
      await fresh.unlock(PIN); // the right PIN still works and resets
      expect((await fresh.lockStatus()).failures).toBe(0);
    }
  });

  it('a reload (fresh Session, same store) keeps the delay', async () => {
    const r = rig();
    const s = await lockedPin(r);
    await failN(s, 5, r);
    const until = (await s.lockStatus()).nextAllowedAt;
    const fresh = await r.open();
    expect((await fresh.lockStatus())).toMatchObject({ failures: 5, nextAllowedAt: until });
    r.clock.t = until - 1;
    await expect(fresh.unlock(PIN)).rejects.toMatchObject({ code: 'LOCK_THROTTLED' });
    r.clock.t = until;
    await fresh.unlock(PIN);
    expect((await fresh.lockStatus()).failures).toBe(0);
  });

  it('the HIGHER of IndexedDB and localStorage wins: neither copy alone can reset it', async () => {
    const r = rig();
    const s = await lockedPin(r);
    await failN(s, 5, r);
    const full = (await s.lockStatus());
    // (a) the IndexedDB copy is wiped: the mirror still blocks
    await r.store.apply([put('meta', { key: 'lockState', value: { ...ZERO_LOCK_STATE } })]);
    const a = await r.open();
    expect(await a.lockStatus()).toMatchObject({ failures: 5, nextAllowedAt: full.nextAllowedAt });
    r.clock.t = full.nextAllowedAt - 1;
    await expect(a.unlock(PIN)).rejects.toMatchObject({ code: 'LOCK_THROTTLED' });
    // (b) the mirror is cleared instead: IndexedDB still blocks
    const r2 = rig();
    const s2 = await lockedPin(r2);
    await failN(s2, 5, r2);
    const full2 = await s2.lockStatus();
    r2.mirror.v = null;
    const b = await r2.open();
    expect(await b.lockStatus()).toMatchObject({ failures: 5, nextAllowedAt: full2.nextAllowedAt });
    r2.clock.t = full2.nextAllowedAt - 1;
    await expect(b.unlock(PIN)).rejects.toMatchObject({ code: 'LOCK_THROTTLED' });
    // and the counter in a corrupted mirror does not break anything
    r2.mirror.v = '{not json';
    expect((await (await r2.open()).lockStatus()).failures).toBe(5);
  });

  it('an inflated lastAttemptAt in the localStorage mirror does not skip the wait (IndexedDB is the authority for it)', async () => {
    // (a) the mirror is edited while IndexedDB still holds the real state
    const r = rig();
    const s = await lockedPin(r);
    await failN(s, 5, r);
    const { nextAllowedAt } = await s.lockStatus();
    const m = JSON.parse(r.mirror.v!);
    r.mirror.v = JSON.stringify({ ...m, lastAttemptAt: nextAllowedAt + 10 * 3_600_000 });
    const a = await r.open();
    r.clock.t = nextAllowedAt - 1;
    await expect(a.unlock(PIN)).rejects.toMatchObject({ code: 'LOCK_THROTTLED' });
    // (wiping IndexedDB AND editing the mirror is the same as clearing both stores: the accepted limit, documented in SECURITY.md)
  });

  it('a clock set backwards does not shorten the delay', async () => {
    const r = rig();
    const s = await lockedPin(r);
    await failN(s, 5, r);
    const { nextAllowedAt } = await s.lockStatus();
    r.clock.t -= 10 * 3_600_000; // the clock jumps 10 h back
    await expect(s.unlock(PIN)).rejects.toMatchObject({ code: 'LOCK_THROTTLED', data: { until: nextAllowedAt } });
    r.clock.t = nextAllowedAt - 1;
    await expect(s.unlock(PIN)).rejects.toMatchObject({ code: 'LOCK_THROTTLED' });
  });

  it('with a lower clock after a wrong attempt the next delay starts from the last attempt time, not the (earlier) clock', async () => {
    const r = rig();
    const s = await lockedPin(r);
    await failN(s, 4, r);
    const last = (await r.store.getMeta<{ lastAttemptAt: number }>('lockState'))!.lastAttemptAt;
    r.clock.t = last - 5 * 3_600_000; // clock far in the past
    await wrong(s); // 5th, allowed (no delay yet)
    expect((await s.lockStatus()).nextAllowedAt).toBe(last + 30_000);
  });

  it('success resets the counter; the passphrase kind is throttled the same way', async () => {
    const r = rig();
    const s = await r.open();
    await s.createKeys();
    await s.enableAppLock('a good passphrase');
    s.lock();
    await failN(s, 3, r);
    r.clock.t += 1;
    await s.unlock('a good passphrase');
    expect((await s.lockStatus()).failures).toBe(0);
    s.lock();
    await failN(s, 5, r);
    await expect(s.unlock('a good passphrase')).rejects.toMatchObject({ code: 'LOCK_THROTTLED' });
  });

  it('Change / Turn off verify the current secret through the same throttle', async () => {
    const r = rig();
    const s = await lockedPin(r);
    await s.unlock(PIN);
    for (let i = 0; i < 5; i++) {
      r.clock.t += 2 * 3_600_000;
      await expect(s.changeAppLock(BAD, '918273', 'pin')).rejects.toMatchObject({ code: 'WRONG_PASSPHRASE' });
    }
    await expect(s.disableAppLock(PIN)).rejects.toMatchObject({ code: 'LOCK_THROTTLED' });
    await expect(s.changeAppLock(PIN, '918273', 'pin')).rejects.toMatchObject({ code: 'LOCK_THROTTLED' });
    expect(s.appLockEnabled).toBe(true);
    r.clock.t += 2 * 3_600_000;
    await s.disableAppLock(PIN);
    expect(s.appLockEnabled).toBe(false);
    expect(s.lockKind).toBeUndefined();
    expect((await s.lockStatus()).failures).toBe(0);
  });
});

describe('erase after 10 wrong attempts', () => {
  it('is off by default and the 10th failure then carries no erase flag', async () => {
    const r = rig();
    const s = await lockedPin(r);
    expect((await s.lockStatus()).eraseAfter10).toBe(false);
    await failN(s, 9, r);
    r.clock.t += 2 * 3_600_000;
    expect((await wrong(s)).data).toMatchObject({ failures: 10, erase: false });
  });

  it('flags the erase exactly at the 10th consecutive failure (not before); success in between resets', async () => {
    const r = rig();
    const s = await lockedPin(r);
    await s.setEraseAfterFailures(true);
    await expect((await r.open()).lockStatus()).resolves.toMatchObject({ eraseAfter10: true });
    for (let i = 1; i <= 9; i++) {
      r.clock.t += 2 * 3_600_000;
      expect((await wrong(s)).data, `attempt ${i}`).toMatchObject({ failures: i, erase: false });
    }
    // a success at 9 resets: the next ten are needed again
    r.clock.t += 2 * 3_600_000;
    await s.unlock(PIN);
    s.lock();
    for (let i = 1; i <= 9; i++) {
      r.clock.t += 2 * 3_600_000;
      expect((await wrong(s)).data, `again ${i}`).toMatchObject({ failures: i, erase: false });
    }
    r.clock.t += 2 * 3_600_000;
    expect((await wrong(s)).data).toMatchObject({ failures: 10, erase: true });
  });

  it('the setting needs a lock', async () => {
    const r = rig();
    const s = await r.open();
    await s.createKeys();
    await expect(s.setEraseAfterFailures(true)).rejects.toMatchObject({ code: 'BAD_ARGUMENT' });
  });
});
