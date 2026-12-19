// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryStore } from '../store/memory';
import { type LockMirror } from './lockstate';
import { PASSKEY_HOLD_MS, Session } from './session';
import type { WebAuthnApi } from './passkey';
import { randomBytes } from '../crypto';
import { hmac } from '../crypto/primitives';

// passkeys are allowed only with a passphrase lock (the name PIN is kept for the lock secret used by the fixtures)
const PIN = 'a long enough passphrase';
const PIN2 = 'another long passphrase';
const BAD = 'a long enough passphrasX';
const SECRET = new Uint8Array(32).fill(7);
const HOST = 'chat.example.org';

class Mirror implements LockMirror {
  v: string | null = null;
  get = () => this.v;
  set = (v: string) => void (this.v = v);
}
const buf = (u: Uint8Array) => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;

interface Fake extends WebAuthnApi {
  creates: number;
  gets: number;
  mode: 'ok' | 'noPrfInCreate' | 'prfDisabled' | 'cancel' | 'gone';
  getMode: 'ok' | 'cancel' | 'gone' | 'badPrf' | 'noResults';
  lastCreate?: Record<string, unknown>;
  lastGet?: Record<string, unknown>;
}
function fake(): Fake {
  const credId = randomBytes(32);
  const f: Fake = {
    creates: 0,
    gets: 0,
    mode: 'ok',
    getMode: 'ok',
    async create(o) {
      f.creates++;
      f.lastCreate = o as unknown as Record<string, unknown>;
      if (f.mode === 'cancel') throw Object.assign(new Error('x'), { name: 'NotAllowedError' });
      const salt = (o as unknown as { extensions: { prf: { eval: { first: Uint8Array } } } }).extensions.prf.eval.first;
      const ad = new Uint8Array(37);
      ad[32] = 0x10 | 0x08 | 0x04;
      const prf = f.mode === 'noPrfInCreate' ? { enabled: true } : f.mode === 'prfDisabled' ? { enabled: false } : { enabled: true, results: { first: buf(await hmac(SECRET, salt)) } };
      return { rawId: buf(credId), response: { getAuthenticatorData: () => buf(ad) }, getClientExtensionResults: () => ({ prf }) };
    },
    async get(o) {
      f.gets++;
      f.lastGet = o as unknown as Record<string, unknown>;
      if (f.getMode === 'cancel') throw Object.assign(new Error('x'), { name: 'AbortError' });
      if (f.getMode === 'gone') throw Object.assign(new Error('x'), { name: 'InvalidStateError' });
      const salt = (o as unknown as { extensions: { prf: { eval: { first: Uint8Array } } } }).extensions.prf.eval.first;
      const first = f.getMode === 'badPrf' ? randomBytes(32) : await hmac(SECRET, salt);
      return { rawId: buf(credId), getClientExtensionResults: () => ({ prf: f.getMode === 'noResults' ? {} : { results: { first: buf(first) } } }) };
    },
  };
  return f;
}

const clock = { t: 1_000_000 };
async function setup(wa = fake()) {
  const store = new MemoryStore();
  const mirror = new Mirror();
  const open = () => Session.open(store, { origin: 'http://x', lockIterations: 1000, minIterations: 1000, pinIterations: 1000, lockMirror: mirror, now: () => clock.t, webauthn: wa });
  const s = await open();
  await s.createKeys();
  await s.enableAppLock(PIN, { kind: 'passphrase' });
  return { s, wa, store, open };
}
const failures = async (s: Session) => (await s.lockStatus()).failures;
const code = async (p: Promise<unknown>) => p.then(() => 'ok', (e: { code: string }) => e.code);
const enroll = async (s: Session, secret = PIN) => {
  await s.beginPasskeyEnroll(secret);
  await s.finishPasskeyEnroll();
};

beforeEach(() => {
  vi.stubGlobal('location', { hostname: HOST });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('passkey enrolment', () => {
  it('needs the lock secret; a wrong one counts in the throttle and nothing is stored', async () => {
    const { s, wa } = await setup();
    expect(await code(s.beginPasskeyEnroll(BAD))).toBe('WRONG_PASSPHRASE');
    expect(await failures(s)).toBe(1);
    expect(await code(s.finishPasskeyEnroll())).toBe('BAD_ARGUMENT');
    expect(wa.creates).toBe(0);
    expect(s.appLockPasskey).toBe(false);
  });
  it('locking wipes a begun enrolment: finish then refuses and nothing is created', async () => {
    const { s, wa } = await setup();
    await s.beginPasskeyEnroll(PIN);
    s.lock();
    expect(await code(s.finishPasskeyEnroll())).toBe('BAD_ARGUMENT');
    expect(wa.creates).toBe(0);
    expect(s.appLockPasskey).toBe(false);
  });
  it('requires the app lock', async () => {
    const store = new MemoryStore();
    const s = await Session.open(store, { origin: 'http://x', lockMirror: null, webauthn: fake() });
    await s.createKeys();
    expect(await code(s.beginPasskeyEnroll(PIN))).toBe('BAD_ARGUMENT');
  });
  it('creates with the specified options, persists one record and wipes the held LDK', async () => {
    const { s, wa, store } = await setup();
    await enroll(s);
    const c = wa.lastCreate as { rp: Record<string, unknown>; user: { id: Uint8Array }; extensions: { prf: { eval: { first: Uint8Array } } }; authenticatorSelection: unknown; attestation: string; pubKeyCredParams: { alg: number }[] };
    expect(c.rp).toEqual({ name: 'Chat' });
    expect(c.user.id.length).toBe(16);
    expect(c.attestation).toBe('none');
    expect(c.pubKeyCredParams.map((p) => p.alg)).toEqual([-7, -257]);
    expect(c.authenticatorSelection).toEqual({ residentKey: 'preferred', userVerification: 'required' });
    expect(c.extensions.prf.eval.first.length).toBe(32);
    const rec = (await store.getMeta<{ ldkPasskey: { rpId: string; blob: Uint8Array; backedUp: boolean; v: number; salt: Uint8Array } }>('device'))!.ldkPasskey;
    expect(rec).toMatchObject({ v: 1, rpId: HOST, backedUp: true });
    expect(rec.blob.length).toBe(61);
    expect(s.appLockPasskey).toBe(true);
    expect((await s.lockStatus()).passkey).toBe(true);
    expect(await code(s.finishPasskeyEnroll())).toBe('BAD_ARGUMENT'); // held LDK is gone
  });
  it('wipes the held LDK after 120 s', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { s, wa } = await setup();
    await s.beginPasskeyEnroll(PIN);
    await vi.advanceTimersByTimeAsync(PASSKEY_HOLD_MS + 1);
    expect(await code(s.finishPasskeyEnroll())).toBe('BAD_ARGUMENT');
    expect(wa.creates).toBe(0);
  });
  it('a second begin replaces the first hold; hold survives a dismissed prompt', async () => {
    const { s, wa } = await setup();
    await s.beginPasskeyEnroll(PIN);
    await s.beginPasskeyEnroll(PIN);
    wa.mode = 'cancel';
    expect(await code(s.finishPasskeyEnroll())).toBe('PASSKEY_CANCELLED');
    wa.mode = 'ok';
    expect(await code(s.finishPasskeyEnroll())).toBe('ok');
  });
  it('without a PRF result in create() it runs a second get()', async () => {
    const { s, wa } = await setup();
    wa.mode = 'noPrfInCreate';
    await enroll(s);
    expect(wa.gets).toBe(1);
    s.lock();
    await s.unlockWithPasskey();
    expect(s.state).not.toBe('locked');
  });
  it('prf.enabled false -> PASSKEY_UNSUPPORTED and nothing persisted', async () => {
    const { s, wa, store } = await setup();
    wa.mode = 'prfDisabled';
    await s.beginPasskeyEnroll(PIN);
    expect(await code(s.finishPasskeyEnroll())).toBe('PASSKEY_UNSUPPORTED');
    expect((await store.getMeta<{ ldkPasskey?: unknown }>('device'))!.ldkPasskey).toBeUndefined();
    expect(s.appLockPasskey).toBe(false);
  });
  it('re-adding replaces the passkey', async () => {
    const { s, store } = await setup();
    await enroll(s);
    const a = (await store.getMeta<{ ldkPasskey: { salt: Uint8Array } }>('device'))!.ldkPasskey.salt;
    await enroll(s);
    const b = (await store.getMeta<{ ldkPasskey: { salt: Uint8Array } }>('device'))!.ldkPasskey.salt;
    expect(b).not.toEqual(a);
  });
  it('signals an unknown credential best effort when PRF is unsupported', async () => {
    const sig = vi.fn(async () => undefined);
    vi.stubGlobal('PublicKeyCredential', { signalUnknownCredential: sig });
    const { s, wa } = await setup();
    wa.mode = 'prfDisabled';
    await s.beginPasskeyEnroll(PIN);
    await code(s.finishPasskeyEnroll());
    expect(sig).toHaveBeenCalledOnce();
  });
});

describe('passkey unlock', () => {
  it('works with no secret during a throttle wait and resets the counter, keeping erase-after-10', async () => {
    const { s, wa } = await setup();
    await enroll(s);
    await s.setEraseAfterFailures(true);
    s.lock();
    for (let i = 0; i < 6; i++) {
      clock.t += 2 * 3_600_000;
      expect(await code(s.unlock(BAD))).toBe('WRONG_PASSPHRASE');
    }
    const st = await s.lockStatus();
    expect(st.failures).toBe(6);
    expect(st.nextAllowedAt).toBeGreaterThan(clock.t);
    expect(await code(s.unlock(PIN))).toBe('LOCK_THROTTLED');
    await s.unlockWithPasskey();
    expect(wa.gets).toBe(1);
    expect(s.state === 'locked').toBe(false);
    const after = await s.lockStatus();
    expect(after).toMatchObject({ failures: 0, nextAllowedAt: 0, eraseAfter10: true });
  });
  it('cancelled / failed attempts never count and never set erase', async () => {
    const { s, wa } = await setup();
    await enroll(s);
    await s.setEraseAfterFailures(true);
    s.lock();
    wa.getMode = 'cancel';
    for (let i = 0; i < 12; i++) expect(await code(s.unlockWithPasskey())).toBe('PASSKEY_CANCELLED');
    wa.getMode = 'gone';
    expect(await code(s.unlockWithPasskey())).toBe('PASSKEY_FAILED');
    wa.getMode = 'badPrf';
    expect(await code(s.unlockWithPasskey())).toBe('PASSKEY_FAILED'); // decrypt failed
    expect(await s.lockStatus()).toMatchObject({ failures: 0, nextAllowedAt: 0, eraseAfter10: true });
    await s.unlock(PIN); // still fine
  });
  it('survives a reopen', async () => {
    const { s, open } = await setup();
    await enroll(s, PIN);
    const s2 = await open();
    s2.lock();
    expect((await s2.lockStatus()).passkey).toBe(true);
    await s2.unlockWithPasskey();
    expect(s2.state).not.toBe('locked');
  });
  it('rpId mismatch: not offered, unsupported, support = no', async () => {
    const { s } = await setup();
    await enroll(s);
    vi.stubGlobal('PublicKeyCredential', { isUserVerifyingPlatformAuthenticatorAvailable: async () => true, getClientCapabilities: async () => ({ 'extension:prf': true }) });
    expect(await s.passkeySupport()).toBe('yes');
    vi.stubGlobal('location', { hostname: 'other.example.org' });
    expect((await s.lockStatus()).passkey).toBe(false);
    expect(await s.passkeySupport()).toBe('no');
    s.lock();
    expect(await code(s.unlockWithPasskey())).toBe('PASSKEY_UNSUPPORTED');
    expect(await code(s.beginPasskeyEnroll(PIN))).toBe('PASSKEY_UNSUPPORTED');
  });
});

describe('passkey support probe', () => {
  it('maps platform authenticator / PRF capability', async () => {
    const { s } = await setup();
    vi.stubGlobal('PublicKeyCredential', { isUserVerifyingPlatformAuthenticatorAvailable: async () => false });
    expect(await s.passkeySupport()).toBe('no');
    vi.stubGlobal('PublicKeyCredential', { isUserVerifyingPlatformAuthenticatorAvailable: async () => true });
    expect(await s.passkeySupport()).toBe('unknown');
    vi.stubGlobal('PublicKeyCredential', { isUserVerifyingPlatformAuthenticatorAvailable: async () => true, getClientCapabilities: async () => ({ 'extension:prf': false }) });
    expect(await s.passkeySupport()).toBe('no');
    vi.unstubAllGlobals();
    vi.stubGlobal('location', { hostname: HOST });
    expect(await s.passkeySupport()).toBe('no'); // no PublicKeyCredential
  });
});

describe('passkey needs a passphrase lock', () => {
  it('refuses to enrol under a PIN lock, before any secret check or authenticator call', async () => {
    const { s, wa } = await setup();
    await s.changeAppLock(PIN, '482915', 'pin');
    const before = await failures(s);
    await expect(s.beginPasskeyEnroll('482915')).rejects.toMatchObject({ code: 'BAD_ARGUMENT', data: { reason: 'needs-passphrase' } });
    await expect(s.beginPasskeyEnroll('000000')).rejects.toMatchObject({ data: { reason: 'needs-passphrase' } });
    expect(await failures(s)).toBe(before);
    expect(wa.creates).toBe(0);
    expect(s.appLockPasskey).toBe(false);
  });
  it('a passkey enrolled before switching to a PIN keeps unlocking and can be removed', async () => {
    const { s } = await setup();
    await enroll(s);
    await s.changeAppLock(PIN, '482915', 'pin');
    expect(s.appLockPasskey).toBe(true);
    s.lock();
    await s.unlockWithPasskey();
    await s.removePasskey();
    expect(s.appLockPasskey).toBe(false);
  });
});

describe('passkey and the lock secret', () => {
  it('changing the secret or switching kind keeps the passkey (and still needs the secret)', async () => {
    const { s, store } = await setup();
    await enroll(s);
    const before = (await store.getMeta<{ ldkPasskey: { blob: Uint8Array } }>('device'))!.ldkPasskey.blob;
    expect(await code(s.changeAppLock(BAD, PIN2, 'passphrase'))).toBe('WRONG_PASSPHRASE');
    await s.changeAppLock(PIN, 'a long passphrase here', 'passphrase');
    expect(s.appLockPasskey).toBe(true);
    expect((await store.getMeta<{ ldkPasskey: { blob: Uint8Array } }>('device'))!.ldkPasskey.blob).toEqual(before);
    s.lock();
    await s.unlockWithPasskey();
    await s.unlock('a long passphrase here');
  });
  it('disabling the lock deletes the passkey in the same persist; verify checks the secret only', async () => {
    const { s, store, wa } = await setup();
    await enroll(s);
    await s.verifyAppLock(PIN);
    expect(wa.gets).toBe(0);
    await s.disableAppLock(PIN);
    expect((await store.getMeta<{ ldkPasskey?: unknown; ldkLock?: unknown }>('device'))).not.toHaveProperty('ldkPasskey');
    expect(s.appLockPasskey).toBe(false);
  });
  it('removePasskey needs the unlocked state and no secret', async () => {
    const { s } = await setup();
    await enroll(s);
    s.lock();
    expect(await code(s.removePasskey())).toBe('LOCKED');
    await s.unlock(PIN);
    await s.removePasskey();
    expect(s.appLockPasskey).toBe(false);
    expect((await s.lockStatus()).passkey).toBe(false);
  });
  it('an old record without the field behaves as before', async () => {
    const { s } = await setup();
    expect(s.appLockPasskey).toBe(false);
    expect(await s.lockStatus()).toMatchObject({ enabled: true, passkey: false });
    expect(await code(s.unlockWithPasskey())).toBe('BAD_ARGUMENT');
    s.lock();
    await s.unlock(PIN);
  });
});
