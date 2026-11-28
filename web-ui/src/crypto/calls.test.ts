import { describe, expect, it } from 'vitest';
import { CallChannel, newCallIds } from './calls';
import { generateIdentity, sign } from './identity';
import { CryptoError } from './errors';

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);

async function pair(opts: { callId?: string; keyB?: Uint8Array } = {}) {
  const alice = await generateIdentity();
  const bob = await generateIdentity();
  const { callId, callKey } = newCallIds();
  const mk = (role: 'caller' | 'callee', me: typeof alice, peer: typeof alice, id = callId, key: Uint8Array = callKey) =>
    new CallChannel({ callId: id, callKey: key, role, sign: (d) => sign(me.privateKey, d), peerIdentityPub: peer.publicRaw, selfDeviceId: me === alice ? 'dev-a' : 'dev-b', peerDeviceId: peer === alice ? 'dev-a' : 'dev-b' });
  return {
    alice,
    bob,
    callId,
    callKey,
    mk,
    caller: mk('caller', alice, bob),
    callee: mk('callee', bob, alice, opts.callId ?? callId, opts.keyB ?? callKey),
  };
}

const code = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e instanceof CryptoError ? e.code : 'OTHER';
  }
  return 'OK';
};

describe('call sealing', () => {
  it('round-trips both directions', async () => {
    const { caller, callee } = await pair();
    expect(dec(await callee.open(await caller.seal(enc('offer'))))).toBe('offer');
    expect(dec(await caller.open(await callee.seal(enc('answer'))))).toBe('answer');
    expect(dec(await callee.open(await caller.seal(enc('ice'))))).toBe('ice');
  });

  it('rejects a replayed or duplicated blob', async () => {
    const { caller, callee } = await pair();
    const b = await caller.seal(enc('x'));
    await callee.open(b);
    expect(await code(callee.open(b))).toBe('REPLAY');
  });

  it('rejects reordered blobs (strictly increasing seq)', async () => {
    const { caller, callee } = await pair();
    const b1 = await caller.seal(enc('1'));
    const b2 = await caller.seal(enc('2'));
    await callee.open(b2);
    expect(await code(callee.open(b1))).toBe('REPLAY');
  });

  it('accepts a gap (dropped blob) but not a rewind', async () => {
    const { caller, callee } = await pair();
    await caller.seal(enc('lost'));
    const b2 = await caller.seal(enc('2'));
    expect(dec(await callee.open(b2))).toBe('2');
  });

  it('rejects a tampered ciphertext, seq, version and signature', async () => {
    const { caller, callee } = await pair();
    const b = await caller.seal(enc('secret sdp'));
    for (const i of [0, 1, 4, 5, 10, b.length - 70, b.length - 1]) {
      const t = new Uint8Array(b);
      t[i]! ^= 1;
      expect(await code(callee.open(t)), `byte ${i}`).not.toBe('OK');
    }
    expect(dec(await callee.open(b))).toBe('secret sdp'); // failed attempts did not advance the counter
  });

  it('rejects truncated and oversized blobs', async () => {
    const { caller, callee } = await pair();
    const b = await caller.seal(enc('x'));
    expect(await code(callee.open(b.subarray(0, 40)))).toBe('MALFORMED');
    expect(await code(callee.open(new Uint8Array(40 * 1024)))).toBe('MALFORMED');
  });

  it('rejects a different callId and a different callKey', async () => {
    const wrongId = await pair({ callId: 'other-call-id' });
    expect(await code(wrongId.callee.open(await wrongId.caller.seal(enc('x'))))).toBe('AUTH_FAILED');
    const wrongKey = await pair({ keyB: crypto.getRandomValues(new Uint8Array(32)) });
    expect(await code(wrongKey.callee.open(await wrongKey.caller.seal(enc('x'))))).toBe('AUTH_FAILED');
  });

  it('rejects a signature by a foreign identity key (server MITM with a valid callKey)', async () => {
    const { callId, callKey, alice, bob, mk } = await pair();
    const mallory = await generateIdentity();
    const forged = mk('caller', mallory, bob, callId, callKey); // knows callKey, signs with its own IK
    const callee = mk('callee', bob, alice, callId, callKey);
    expect(await code(callee.open(await forged.seal(enc('evil offer'))))).toBe('AUTH_FAILED');
  });

  it('rejects a reflected blob (own direction)', async () => {
    const { caller, callee } = await pair();
    const b = await caller.seal(enc('x'));
    expect(await code(caller.open(b))).toBe('AUTH_FAILED');
    expect(dec(await callee.open(b))).toBe('x');
  });

  it('rejects a blob from another call even with the same identities', async () => {
    const a = await pair();
    const other = a.mk('caller', a.alice, a.bob, 'second-call', crypto.getRandomValues(new Uint8Array(32)));
    expect(await code(a.callee.open(await other.seal(enc('x'))))).toBe('AUTH_FAILED');
  });

  it('binds the sender device: a different device id for the same identity fails, and nonces differ per device', async () => {
    const { callId, callKey, alice, bob } = await pair();
    const mk = (self: string, peer: string, role: 'caller' | 'callee', me: typeof alice, other: typeof alice) =>
      new CallChannel({ callId, callKey, role, sign: (d) => sign(me.privateKey, d), peerIdentityPub: other.publicRaw, selfDeviceId: self, peerDeviceId: peer });
    const dev1 = mk('dev-1', 'dev-b', 'caller', alice, bob);
    const dev2 = mk('dev-2', 'dev-b', 'caller', alice, bob); // same account, second device, same seq numbers
    const callee = mk('dev-b', 'dev-1', 'callee', bob, alice);
    const b1 = await dev1.seal(enc('x'));
    const b2 = await dev2.seal(enc('x'));
    expect(b1.subarray(5, 21)).not.toEqual(b2.subarray(5, 21)); // never the same nonce/keystream start under the shared key
    expect(dec(await callee.open(b1))).toBe('x');
    const callee2 = mk('dev-b', 'dev-1', 'callee', bob, alice);
    expect(await code(callee2.open(b2))).toBe('AUTH_FAILED'); // expects dev-1
  });

  it('uses the v2 wire version', async () => {
    const { caller } = await pair();
    expect((await caller.seal(enc('x')))[0]).toBe(2);
  });

  it('validates construction input', () => {
    const base = { role: 'caller' as const, sign: async () => new Uint8Array(64), peerIdentityPub: new Uint8Array(65), selfDeviceId: 'a', peerDeviceId: 'b' };
    expect(() => new CallChannel({ ...base, callId: 'x', callKey: new Uint8Array(5) })).toThrow();
    expect(() => new CallChannel({ ...base, callId: '', callKey: new Uint8Array(32) })).toThrow();
    expect(newCallIds().callId).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });
});
