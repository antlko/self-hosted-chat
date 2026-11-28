// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { fromHex, toHex } from './bytes';
import { hkdf } from './primitives';

describe('known-answer tests against WebCrypto', () => {
  it('RFC 5869 A.1 / A.2 / A.3 (HKDF-SHA256)', async () => {
    const seq = (a: number, b: number) => Uint8Array.from({ length: b - a + 1 }, (_, i) => a + i);
    const cases = [
      { ikm: fromHex('0b'.repeat(22)), salt: fromHex('000102030405060708090a0b0c'), info: fromHex('f0f1f2f3f4f5f6f7f8f9'), l: 42,
        okm: '3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865' },
      { ikm: seq(0, 0x4f), salt: seq(0x60, 0xaf), info: seq(0xb0, 0xff), l: 82,
        okm: 'b11e398dc80327a1c8e7f78c596a49344f012eda2d4efad8a050cc4c19afa97c59045a99cac7827271cb41c65e590e09da3275600c2f09b8367793a9aca3db71cc30c58179ec3e87c14c01d5c1f3434f1d87' },
      { ikm: fromHex('0b'.repeat(22)), salt: new Uint8Array(0), info: new Uint8Array(0), l: 42,
        okm: '8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d9d201395faa4b61a96c8' },
    ];
    for (const c of cases) expect(toHex(await hkdf(c.ikm, c.salt, c.info, c.l))).toBe(c.okm);
  });

  it('NIST CAVP P-256 ECDH (COUNT=0) via WebCrypto', async () => {
    const d = '7d7dc5f71eb29ddaf80d6214632eeae03d9058af1fb6d22ed80badb62bc1a534';
    const qx = '700c48f77f56584c5cc632ca65640db91b6bacce3a4df6b42ce7cc838833d287';
    const qy = 'db71e509e3fd9b060ddb20ba5c51dcc5948d46fbf640dfe0441782cab85fa4ac';
    // CAVP record: dIUT=d, QIUT=(iutX,iutY), QCAVS=(qx,qy), ZIUT=46fc...
    const iutX = 'ead218590119e8876b29146ff89ca61770c4edbbf97d38ce385ed281d8a6b230';
    const iutY = '28af61281fd35e2fa7002523acc85a429cb06ee6648325389f59edfce1405141';
    const b64 = (hex: string) => btoa(String.fromCharCode(...fromHex(hex))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const s = globalThis.crypto.subtle;
    const priv = await s.importKey('jwk', { kty: 'EC', crv: 'P-256', d: b64(d), x: b64(iutX), y: b64(iutY) }, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
    const pub = await s.importKey('raw', fromHex('04' + qx + qy), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const z = new Uint8Array(await s.deriveBits({ name: 'ECDH', public: pub }, priv, 256));
    expect(toHex(z)).toBe('46fc62106420ff012e54a434fbdd2d25ccc5852060561e68040dd7778997bd7b');
  });
});
