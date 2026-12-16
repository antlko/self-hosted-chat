// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { LDK_PRF_BLOB_LEN, unwrapLdkPrf, wrapLdkPrf } from './ldkPrf';
import { randomBytes } from './bytes';

const prf = randomBytes(32);
const ldk = randomBytes(32);
const b = { credId: randomBytes(32), rpId: 'chat.example.org', salt: randomBytes(32) };

describe('ldkPrf', () => {
  it('round-trips and has the documented layout', async () => {
    const blob = await wrapLdkPrf(prf, ldk, b);
    expect(blob.length).toBe(LDK_PRF_BLOB_LEN);
    expect(blob.length).toBe(61);
    expect(blob[0]).toBe(2);
    expect(await unwrapLdkPrf(prf, { ...b, blob })).toEqual(ldk);
  });
  it('is deterministic for a fixed nonce and random otherwise', async () => {
    const nonce = randomBytes(12);
    expect(await wrapLdkPrf(prf, ldk, { ...b, nonce })).toEqual(await wrapLdkPrf(prf, ldk, { ...b, nonce }));
    expect(await wrapLdkPrf(prf, ldk, b)).not.toEqual(await wrapLdkPrf(prf, ldk, b));
  });
  it('binds credId, rpId and salt through the AAD', async () => {
    const blob = await wrapLdkPrf(prf, ldk, b);
    const flip = (u: Uint8Array) => Uint8Array.from(u, (x, i) => (i === 0 ? x ^ 1 : x));
    for (const bad of [{ ...b, credId: flip(b.credId) }, { ...b, credId: b.credId.slice(0, 31) }, { ...b, rpId: 'evil.example.org' }, { ...b, salt: flip(b.salt) }]) {
      await expect(unwrapLdkPrf(prf, { ...bad, blob })).rejects.toMatchObject({ code: 'AUTH_FAILED' });
    }
  });
  it('rejects a wrong PRF output, a tampered blob and a wrong version', async () => {
    const blob = await wrapLdkPrf(prf, ldk, b);
    await expect(unwrapLdkPrf(randomBytes(32), { ...b, blob })).rejects.toMatchObject({ code: 'AUTH_FAILED' });
    const t = blob.slice();
    t[30] ^= 1;
    await expect(unwrapLdkPrf(prf, { ...b, blob: t })).rejects.toMatchObject({ code: 'AUTH_FAILED' });
    const v = blob.slice();
    v[0] = 1;
    await expect(unwrapLdkPrf(prf, { ...b, blob: v })).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    await expect(unwrapLdkPrf(prf, { ...b, blob: blob.slice(1) })).rejects.toMatchObject({ code: 'MALFORMED' });
  });
  it('validates input lengths', async () => {
    await expect(wrapLdkPrf(randomBytes(31), ldk, b)).rejects.toMatchObject({ code: 'MALFORMED' });
    await expect(wrapLdkPrf(prf, randomBytes(31), b)).rejects.toMatchObject({ code: 'MALFORMED' });
    await expect(wrapLdkPrf(prf, ldk, { ...b, salt: randomBytes(16) })).rejects.toMatchObject({ code: 'MALFORMED' });
  });
});
