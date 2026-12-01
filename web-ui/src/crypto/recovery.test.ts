import { describe, expect, it } from 'vitest';
import { ascii, concat, fromHex, randomBytes, toHex } from './bytes';
import { LINK_LEN, RKA_LEN, parseLink, verifyLinkChain } from './continuity';
import { generateIdentity, verify } from './identity';
import { toBase64Url } from './bytes';
import {
  buildRecoveryLink,
  decodeBase32,
  decodeCode,
  deriveKeys,
  encodeBase32,
  encodeCode,
  formatCode,
  formatTyping,
  importRecoveryKey,
  makeRecovery,
  normalizeCode,
  openRecoveryBlob,
  recoverySigInput,
  sealRecoveryBlob,
} from './recovery';

// Fixed vectors (docs/PROTOCOL.md section 15). Cross-checked against an independent implementation (Node crypto + a bit-string base32).
const SECRET = fromHex('031425364758697a8b9cadbecfe0f102');
const CODE = '0CA2ADJ7B1MQN2WWNPZCZR7H0A6X5XCC';
const WRAP = 'e2b23f3097a07e6a1f21d2c825922751632f654cada9e68e8e9fbf8b8937d6b1';
const LOC = 'ba69bf46274cc035b245adcc893cf01c66a05046ebed6bda36dbb1c7cc8daaa9';
const USER = Uint8Array.from({ length: 16 }, (_, i) => 0xa0 + i);
const IV = Uint8Array.from({ length: 12 }, (_, i) => i + 1);
const PKCS8 = Uint8Array.from({ length: 138 }, (_, i) => i);
const BLOB =
  '0102030405060708090a0b0c132a67e3675d051a958b26e3222715a6a8fbdeee3ecffb23fd93b2c33f6e4920a082f43aa782dc8b814eb8628f034abc201657fcf1ac6ed2df2226041c687b3e3c334b76cfe66810dcafd43eb05cbb67a4497ebc4aab716a8b3d563553d428a409d21bc272fb48747c4c9058fb9d8b6d0e78c61e630253f687179cd583b4279f1384abdeff79301f1d689a792868e45e3aecda12580880a1e5af';
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

describe('recovery code codec', () => {
  it('matches the fixed vectors', async () => {
    expect(await encodeCode(SECRET)).toBe(CODE);
    expect(formatCode(CODE)).toBe('0CA2 ADJ7 B1MQ N2WW NPZC ZR7H 0A6X 5XCC');
    const k = await deriveKeys(SECRET);
    expect(toHex(k.wrapKey)).toBe(WRAP);
    expect(toHex(k.locator)).toBe(LOC);
    expect(toHex(await sealRecoveryBlob(k.wrapKey, USER, PKCS8, IV))).toBe(BLOB);
  });

  it('base32 round-trips arbitrary 20-byte values', () => {
    for (let i = 0; i < 20; i++) {
      const b = randomBytes(20);
      const s = encodeBase32(b);
      expect(s).toHaveLength(32);
      expect(toHex(decodeBase32(s)!)).toBe(toHex(b));
    }
  });

  it('round-trips random secrets in every accepted spelling', async () => {
    for (let i = 0; i < 10; i++) {
      const secret = randomBytes(16);
      const code = await encodeCode(secret);
      const shown = formatCode(code);
      for (const form of [code, shown, shown.replace(/ /g, '-'), code.toLowerCase(), ` ${shown.toLowerCase()}\n`, shown.replace(/ /g, '–')]) {
        const r = await decodeCode(form);
        expect(r.ok).toBe(true);
        if (r.ok) expect(toHex(r.secret)).toBe(toHex(secret));
      }
    }
  });

  it('reads the Crockford aliases (O is 0, I and L are 1)', async () => {
    // find a secret whose code has 0 and 1 in it: the vector code does (0CA2..., B1MQ)
    const aliased = CODE.replace(/0/g, 'o').replace(/1/g, (_m, off: number) => (off % 2 ? 'i' : 'L'));
    expect(aliased).not.toBe(CODE.toLowerCase());
    const r = await decodeCode(aliased);
    expect(r.ok).toBe(true);
    expect(normalizeCode(aliased)).toBe(CODE);
  });

  it('detects EVERY single-character substitution by the checksum', async () => {
    let tested = 0;
    for (let i = 0; i < CODE.length; i++) {
      for (const ch of ALPHABET) {
        if (ch === CODE[i]) continue;
        const bad = CODE.slice(0, i) + ch + CODE.slice(i + 1);
        const r = await decodeCode(bad);
        expect(r.ok, `position ${i} -> ${ch}`).toBe(false);
        if (!r.ok) expect(r.reason).toBe('checksum');
        tested++;
      }
    }
    expect(tested).toBe(32 * 31);
  });

  it('detects swapped neighbours, a dropped and an added character', async () => {
    const swapped = CODE.slice(0, 4) + CODE[5] + CODE[4] + CODE.slice(6);
    expect(CODE[4]).not.toBe(CODE[5]);
    expect((await decodeCode(swapped)).ok).toBe(false);
    expect(await decodeCode(CODE.slice(1))).toEqual({ ok: false, reason: 'length', got: 31 });
    expect(await decodeCode(CODE + '0')).toEqual({ ok: false, reason: 'length', got: 33 });
  });

  it('gives precise reasons: empty, length, chars (U is not in the alphabet), checksum', async () => {
    expect(await decodeCode('')).toEqual({ ok: false, reason: 'empty' });
    expect(await decodeCode('  - -  ')).toEqual({ ok: false, reason: 'empty' });
    expect(await decodeCode('0CA2 ADJ7')).toEqual({ ok: false, reason: 'length', got: 8 });
    expect(await decodeCode('U' + CODE.slice(1))).toEqual({ ok: false, reason: 'chars', at: 1 });
    expect(await decodeCode(CODE.slice(0, 10) + '!' + CODE.slice(11))).toEqual({ ok: false, reason: 'chars', at: 11 });
    expect(await decodeCode(CODE.slice(0, 31) + (CODE[31] === 'D' ? 'E' : 'D'))).toEqual({ ok: false, reason: 'checksum' });
    // never throws on junk
    expect((await decodeCode(undefined as unknown as string)).ok).toBe(false);
  });

  it('formatTyping groups, upper-cases and caps at 32 characters', () => {
    expect(formatTyping('0ca2adj7')).toBe('0CA2 ADJ7');
    expect(formatTyping('0ca2-adj7  b1mq')).toBe('0CA2 ADJ7 B1MQ');
    expect(formatTyping(CODE + 'ABCD')).toBe(formatCode(CODE));
    expect(formatTyping('')).toBe('');
  });
});

describe('recovery blob', () => {
  it('opens with the right secret and user; fails for another secret, another user, damage and bad lengths', async () => {
    const { wrapKey } = await deriveKeys(SECRET);
    const blob = await sealRecoveryBlob(wrapKey, USER, PKCS8);
    expect(blob.length).toBe(12 + 138 + 16);
    expect(toHex(await openRecoveryBlob(wrapKey, USER, blob))).toBe(toHex(PKCS8));
    const other = (await deriveKeys(randomBytes(16))).wrapKey;
    await expect(openRecoveryBlob(other, USER, blob)).rejects.toMatchObject({ code: 'AUTH_FAILED' });
    const otherUser = USER.slice();
    otherUser[15] ^= 1;
    await expect(openRecoveryBlob(wrapKey, otherUser, blob)).rejects.toMatchObject({ code: 'AUTH_FAILED' });
    const dmg = blob.slice();
    dmg[40] ^= 1;
    await expect(openRecoveryBlob(wrapKey, USER, dmg)).rejects.toMatchObject({ code: 'AUTH_FAILED' });
    await expect(openRecoveryBlob(wrapKey, USER, blob.slice(0, 20))).rejects.toMatchObject({ code: 'MALFORMED' });
  });

  it('uses a fresh random iv each time', async () => {
    const { wrapKey } = await deriveKeys(SECRET);
    const a = await sealRecoveryBlob(wrapKey, USER, PKCS8);
    const b = await sealRecoveryBlob(wrapKey, USER, PKCS8);
    expect(toHex(a.slice(0, 12))).not.toBe(toHex(b.slice(0, 12)));
  });
});

describe('makeRecovery + buildRecoveryLink satisfy the backend rules', () => {
  it('rka/rkaSig verify under the device key, the blob opens to an RK that matches rkPub, the link verifies as a chain', async () => {
    const ik = await generateIdentity();
    const ikNew = await generateIdentity();
    const userId = randomBytes(16);
    const oldDev = randomBytes(16);
    const newDev = randomBytes(16);
    const now = Date.now();
    const m = await makeRecovery(ik.privateKey, userId, oldDev, { now });

    expect(m.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{32}$/);
    expect(m.locator.length).toBe(32);
    expect(m.rkPub.length).toBe(65);
    expect(m.rka.length).toBe(RKA_LEN);
    expect(m.rkaSig.length).toBe(64);
    expect(m.blob.length).toBeLessThanOrEqual(512);
    // layout of rka
    expect(m.rka[0]).toBe(1);
    expect(toHex(m.rka.slice(1, 17))).toBe(toHex(userId));
    expect(toHex(m.rka.slice(17, 33))).toBe(toHex(oldDev));
    expect(toHex(m.rka.slice(33, 98))).toBe(toHex(m.rkPub));
    expect(Number(new DataView(m.rka.buffer, m.rka.byteOffset).getBigUint64(98, false))).toBe(now);
    // rkaSig = Sign(IK, "rk-v1" || rka)
    expect(await verify(ik.publicRaw, concat(ascii('rk-v1'), m.rka), m.rkaSig)).toBe(true);
    expect(await verify(ik.publicRaw, concat(ascii('rk-v2'), m.rka), m.rkaSig)).toBe(false);

    // the new device: code -> secret -> keys -> locator matches, blob opens, key is RK
    const d = await decodeCode(m.code);
    expect(d.ok).toBe(true);
    if (!d.ok) return;
    const keys = await deriveKeys(d.secret);
    expect(toHex(keys.locator)).toBe(toHex(m.locator));
    const pkcs8 = await openRecoveryBlob(keys.wrapKey, userId, m.blob);
    const rk = await importRecoveryKey(pkcs8);
    expect(rk.extractable).toBe(false);

    const nonce = randomBytes(32);
    const link = await buildRecoveryLink(rk, { userId, oldDeviceId: oldDev, newDeviceId: newDev, ikNew: ikNew.publicRaw, ts: now + 1000, origin: 'https://chat.example', nonce });
    expect(link.link.length).toBe(LINK_LEN);
    expect(link.linkSig.length).toBe(64);
    const p = parseLink(link.link)!;
    expect(p.kind).toBe('recovery');
    expect(toHex(p.userId)).toBe(toHex(userId));
    expect(toHex(p.oldDeviceId)).toBe(toHex(oldDev));
    expect(toHex(p.newDeviceId)).toBe(toHex(newDev));
    expect(toHex(p.ikNew)).toBe(toHex(ikNew.publicRaw));
    expect(p.ts).toBe(now + 1000);
    // linkSig = Sign(RK, "cont-v1" || link); recoverySig = Sign(RK, "recover-v1" || Origin || nonce)
    expect(await verify(m.rkPub, concat(ascii('cont-v1'), link.link), link.linkSig)).toBe(true);
    expect(await verify(m.rkPub, recoverySigInput('https://chat.example', nonce), link.recoverySig)).toBe(true);
    expect(await verify(m.rkPub, recoverySigInput('https://evil.example', nonce), link.recoverySig)).toBe(false);

    // and the whole chain verifies exactly as a peer will (section 14)
    const uuid = (b: Uint8Array): string => {
      const h = toHex(b);
      return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
    };
    const res = await verifyLinkChain({
      userId: uuid(userId),
      pinnedDeviceId: uuid(oldDev),
      pinnedIdentityPub: ik.publicRaw,
      announced: { deviceId: uuid(newDev), identityPub: ikNew.publicRaw },
      links: [{ kind: 'recovery', link: toBase64Url(link.link), sig: toBase64Url(link.linkSig), rka: toBase64Url(m.rka), rkaSig: toBase64Url(m.rkaSig) }],
      now: now + 2000,
    });
    expect(res.ok).toBe(true);
  });

  it('the private key never survives: pkcs8 only exists inside the sealed blob', async () => {
    const ik = await generateIdentity();
    const m = await makeRecovery(ik.privateKey, randomBytes(16), randomBytes(16));
    expect(Object.keys(m).sort()).toEqual(['blob', 'code', 'locator', 'rka', 'rkaSig', 'rkPub'].sort());
  });

  it('a fresh code and key each time', async () => {
    const ik = await generateIdentity();
    const u = randomBytes(16);
    const d = randomBytes(16);
    const a = await makeRecovery(ik.privateKey, u, d);
    const b = await makeRecovery(ik.privateKey, u, d);
    expect(a.code).not.toBe(b.code);
    expect(toHex(a.rkPub)).not.toBe(toHex(b.rkPub));
  });
});
