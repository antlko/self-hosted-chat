import { describe, expect, it } from 'vitest';
import { concat, fromBase64Url, fromHex, toBase64Url, toHex } from './bytes';
import { parseLink } from './continuity';
import {
  ANSWER_PLAIN_LEN,
  MAX_ANSWER,
  QR_PAYLOAD_LEN,
  buildMoveLinkBytes,
  decodeQr,
  deriveFromSecret,
  deriveMoveKeys,
  encodeQr,
  formatSas,
  generateEphemeral,
  moveLinkSigInput,
  openAnswer,
  openPackage,
  sasDigits,
  sealAnswer,
  sealPackage,
} from './move';

// Fixed vectors (docs/PROTOCOL.md section 16.2), computed with Node's crypto (createECDH + hkdfSync + aes-256-gcm), not with this code.
const RID = fromHex('a0a1a2a3a4a5a6a7a8a9aaabacadaeaf');
const PUB_OLD = fromHex('04515c3d6eb9e396b904d3feca7f54fdcd0cc1e997bf375dca515ad0a6c3b4035f4536be3a50f318fbf9a5475902a221502bef0d57e08c53b2cc0a56f17d9f9354');
const PUB_NEW = fromHex('041bbd2f7cd688a7fb8db0ec69aded0c329f5df628a6215f37ce65a64389d3e2b76b1574aca72e1bb3fe94c14f36a625c866ae535726baeb35ce669fbacb6debb0');
const JWK_OLD = { kty: 'EC', crv: 'P-256', x: 'UVw9brnjlrkE0_7Kf1T9zQzB6Ze_N13KUVrQpsO0A18', y: 'RTa-OlDzGPv5pUdZAqIhUCvvDVfgjFOyzApW8X2fk1Q', d: 'AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA' };
const JWK_NEW = { kty: 'EC', crv: 'P-256', x: 'G70vfNaIp_uNsOxpre0MMp9d9iimIV83zmWmQ4nT4rc', y: 'axV0rKcuG7P-lMFPNqYlyGauU1cmuus1zmafustt67A', d: '4N_e3dzb2tnY19bV1NPS0dDPzs3My8rJyMfGxcTDwsE' };
const SS = fromHex('9fffe6b2665bb77633d501195b343697785649ea2c925880c0a502b92bea7fa9');
const K_ANS = '977c916ad0a526c4279f31a59035095e0ba8a94ced44366e732c59c009e2cb77';
const K_PKG = '4356c80dfecef2f8f1d91d594ec5a9d98172a5804549246f7d9aa10d8f8f7a89';
const SAS = '060748';
const IV = Uint8Array.from({ length: 12 }, (_, i) => i + 1);
const DEV = Uint8Array.from({ length: 16 }, (_, i) => 0x10 + i);
const IK = concat(Uint8Array.of(4), new Uint8Array(64).fill(0x11));
const SPK = concat(Uint8Array.of(4), new Uint8Array(64).fill(0x22));
const SIG = new Uint8Array(64).fill(0x33);
const ANSWER = '0102030405060708090a0b0c3891ba6195cbefa0f9b27d743433d07d43618cc5d17f55adf40dd1af918f3ae0848321e865e500bcc96cea9230b52e52dcef0423e633cd9a6fa51636e6bbd606f50e7fa2ea861b1351f60cbed654b4758485d010515b8028c58ac3208677b19a44f30020cc0189f7c8d7dece1688e96841a617a9c39c64ac2db0f67cb644d89480e4a612ebaadd5ff9d1ff7ac85cd50ff1b76b3e948374a7246c38a0a852c3430bdb71aef7ddb6f70a56dbc63d5bf1350b982c4ca0ff577ddd6e54c96678721b7d192c19f0ed1a484b094b694ac45b4c3ed6e05b84bfe4ef73c992330986b407301ca8d991a6';
const PKG = '0102030405060708090a0b0c913d6bd07a817fcaaf7326047d833d323c9a15aec4f32c';
const LINK = '0101404142434445464748494a4b4c4d4e4f505152535455565758595a5b5c5d5e5f101112131415161718191a1b1c1d1e1f04' + '11'.repeat(64) + '0000018bcfe56800';
const QR = 'https://chat.example/m#AaChoqOkpaanqKmqq6ytrq8EG70vfNaIp_uNsOxpre0MMp9d9iimIV83zmWmQ4nT4rdrFXSspy4bs_6UwU82piXIZq5TVya66zXOZp-6y23rsA';

const ecdh = (jwk: JsonWebKey, usages: KeyUsage[]): Promise<CryptoKey> => crypto.subtle.importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, false, usages);

describe('QR payload', () => {
  it('encodes exactly <origin>/m#base64url(0x01 || rid || E_new_pub)', () => {
    expect(encodeQr('https://chat.example', RID, PUB_NEW)).toBe(QR);
    expect(fromBase64Url(QR.split('#')[1]!).length).toBe(QR_PAYLOAD_LEN);
  });
  it('decodes it, with or without a trailing slash, and trims whitespace', async () => {
    const d = await decodeQr(`  ${QR}\n`);
    expect(d).not.toBeNull();
    expect(d!.origin).toBe('https://chat.example');
    expect(toHex(d!.rid)).toBe(toHex(RID));
    expect(toHex(d!.ePub)).toBe(toHex(PUB_NEW));
    expect(await decodeQr(QR.replace('/m#', '/m/#'))).not.toBeNull();
  });
  it('rejects a wrong version byte, wrong lengths, an off-curve point, a compressed point, another path and junk', async () => {
    const raw = fromBase64Url(QR.split('#')[1]!);
    const at = (b: Uint8Array): string => `https://chat.example/m#${toBase64Url(b)}`;
    const v2 = raw.slice();
    v2[0] = 2;
    expect(await decodeQr(at(v2))).toBeNull();
    expect(await decodeQr(at(raw.slice(0, 81)))).toBeNull();
    expect(await decodeQr(at(concat(raw, Uint8Array.of(0))))).toBeNull();
    const off = raw.slice();
    off[off.length - 1] ^= 1; // y changes: no longer on the curve
    expect(await decodeQr(at(off))).toBeNull();
    const comp = raw.slice();
    comp[17] = 2;
    expect(await decodeQr(at(comp))).toBeNull();
    expect(await decodeQr(QR.replace('/m#', '/j#'))).toBeNull();
    expect(await decodeQr(QR.replace('/m#', '/x/m#'))).toBeNull();
    expect(await decodeQr('ftp://chat.example/m#' + QR.split('#')[1])).toBeNull();
    expect(await decodeQr(QR.split('#')[0]!)).toBeNull();
    expect(await decodeQr('https://chat.example/m#' + 'A'.repeat(5))).toBeNull();
    expect(await decodeQr('https://chat.example/m#' + QR.split('#')[1] + '=')).toBeNull();
    expect(await decodeQr('')).toBeNull();
  });
});

describe('key schedule', () => {
  it('matches the fixed vectors (HKDF with salt = rid)', async () => {
    const k = await deriveFromSecret(SS, RID);
    expect(toHex(k.kAns)).toBe(K_ANS);
    expect(toHex(k.kPkg)).toBe(K_PKG);
    expect(k.sas).toBe(SAS);
    expect(formatSas(k.sas)).toBe('060 748');
  });
  it('ECDH from both sides gives the same keys and the same six digits, equal to the vector', async () => {
    const a = await deriveMoveKeys(await ecdh(JWK_OLD, ['deriveBits']), PUB_NEW, RID);
    const b = await deriveMoveKeys(await ecdh(JWK_NEW, ['deriveBits']), PUB_OLD, RID);
    expect(toHex(a.kAns)).toBe(K_ANS);
    expect(toHex(b.kPkg)).toBe(K_PKG);
    expect(a.sas).toBe(SAS);
    expect(b.sas).toBe(SAS);
  });
  it('the salt is the rid: another rid gives other keys and another code', async () => {
    const other = RID.slice();
    other[0] ^= 1;
    const k = await deriveFromSecret(SS, other);
    expect(toHex(k.kAns)).not.toBe(K_ANS);
    expect(toHex(k.kPkg)).not.toBe(K_PKG);
    expect(k.sas).not.toBe(SAS);
  });
  it('fresh ephemeral pairs agree, and a third party gets a different secret and code (the offer-first case)', async () => {
    const a = await generateEphemeral();
    const b = await generateEphemeral();
    const evil = await generateEphemeral();
    const ka = await deriveMoveKeys(a.privateKey, b.publicRaw, RID);
    const kb = await deriveMoveKeys(b.privateKey, a.publicRaw, RID);
    const ke = await deriveMoveKeys(evil.privateKey, b.publicRaw, RID);
    expect(ka.sas).toBe(kb.sas);
    expect(toHex(ka.kAns)).toBe(toHex(kb.kAns));
    expect(toHex(ke.kAns)).not.toBe(toHex(ka.kAns));
    expect(a.publicRaw.length).toBe(65);
  });
  it('refuses an off-curve peer key', async () => {
    const bad = PUB_NEW.slice();
    bad[64] ^= 1;
    await expect(deriveMoveKeys(await ecdh(JWK_OLD, ['deriveBits']), bad, RID)).rejects.toMatchObject({ code: 'MALFORMED' });
  });
  it('the six digits: first 4 bytes big-endian, mod 10^6, zero padded', () => {
    expect(sasDigits(Uint8Array.of(0, 0, 0, 5))).toBe('000005');
    expect(sasDigits(Uint8Array.of(0xff, 0xff, 0xff, 0xff))).toBe('967295');
    expect(sasDigits(Uint8Array.of(0, 0x0f, 0x42, 0x40))).toBe('000000'); // exactly 10^6
    expect(sasDigits(fromHex('4580accc'))).toBe('060748');
  });
});

describe('answer', () => {
  const ans = { deviceId: DEV, identityPub: IK, spkKeyId: 1, spkPub: SPK, spkSig: SIG };
  it('is exactly iv || AES-GCM(K_ans, aad = "move-ans-v1" || rid) and fits the 512 byte server limit', async () => {
    const blob = await sealAnswer(fromHex(K_ANS), RID, ans, IV);
    expect(toHex(blob)).toBe(ANSWER);
    expect(blob.length).toBe(12 + ANSWER_PLAIN_LEN + 16);
    expect(blob.length).toBeLessThanOrEqual(MAX_ANSWER);
  });
  it('opens to the same fields', async () => {
    const o = await openAnswer(fromHex(K_ANS), RID, fromHex(ANSWER));
    expect(toHex(o.deviceId)).toBe(toHex(DEV));
    expect(toHex(o.identityPub)).toBe(toHex(IK));
    expect(o.spkKeyId).toBe(1);
    expect(toHex(o.spkPub)).toBe(toHex(SPK));
    expect(toHex(o.spkSig)).toBe(toHex(SIG));
  });
  it('fails for another rid (AAD), another key, any flipped bit and any other length', async () => {
    const other = RID.slice();
    other[15] ^= 1;
    await expect(openAnswer(fromHex(K_ANS), other, fromHex(ANSWER))).rejects.toMatchObject({ code: 'AUTH_FAILED' });
    await expect(openAnswer(fromHex(K_PKG), RID, fromHex(ANSWER))).rejects.toMatchObject({ code: 'AUTH_FAILED' });
    const t = fromHex(ANSWER);
    t[40] ^= 1;
    await expect(openAnswer(fromHex(K_ANS), RID, t)).rejects.toMatchObject({ code: 'AUTH_FAILED' });
    await expect(openAnswer(fromHex(K_ANS), RID, fromHex(ANSWER).slice(0, 241))).rejects.toMatchObject({ code: 'MALFORMED' });
    await expect(openAnswer(fromHex(K_ANS), RID, concat(fromHex(ANSWER), Uint8Array.of(0)))).rejects.toMatchObject({ code: 'MALFORMED' });
  });
  it('refuses to seal fields of the wrong length', async () => {
    await expect(sealAnswer(fromHex(K_ANS), RID, { ...ans, deviceId: DEV.slice(1) })).rejects.toMatchObject({ code: 'MALFORMED' });
    await expect(sealAnswer(fromHex(K_ANS), RID, { ...ans, spkSig: SIG.slice(1) })).rejects.toMatchObject({ code: 'MALFORMED' });
  });
});

describe('package envelope', () => {
  it('is iv || AES-GCM(K_pkg, aad = "move-pkg-v1" || rid)', async () => {
    expect(toHex(await sealPackage(fromHex(K_PKG), RID, new TextEncoder().encode('{"v":1}'), IV))).toBe(PKG);
    expect(new TextDecoder().decode(await openPackage(fromHex(K_PKG), RID, fromHex(PKG)))).toBe('{"v":1}');
  });
  it('does not open under another rid, the answer key, or after damage; the answer label cannot be replayed as a package', async () => {
    const other = RID.slice();
    other[0] ^= 1;
    await expect(openPackage(fromHex(K_PKG), other, fromHex(PKG))).rejects.toMatchObject({ code: 'AUTH_FAILED' });
    await expect(openPackage(fromHex(K_ANS), RID, fromHex(PKG))).rejects.toMatchObject({ code: 'AUTH_FAILED' });
    const t = fromHex(PKG);
    t[t.length - 1] ^= 1;
    await expect(openPackage(fromHex(K_PKG), RID, t)).rejects.toMatchObject({ code: 'AUTH_FAILED' });
    await expect(openPackage(fromHex(K_PKG), RID, fromHex(PKG).slice(0, 20))).rejects.toMatchObject({ code: 'MALFORMED' });
  });
});

describe('the move link', () => {
  const user = Uint8Array.from({ length: 16 }, (_, i) => 0x40 + i);
  const old = Uint8Array.from({ length: 16 }, (_, i) => 0x50 + i);
  it('is the 123-byte kind-1 link of section 14 and parses back', () => {
    const l = buildMoveLinkBytes({ userId: user, oldDeviceId: old, newDeviceId: DEV, ikNew: IK, ts: 1_700_000_000_000 });
    expect(toHex(l)).toBe(LINK);
    const p = parseLink(l)!;
    expect(p.kind).toBe('move');
    expect(toHex(p.newDeviceId)).toBe(toHex(DEV));
    expect(toHex(p.ikNew)).toBe(toHex(IK));
    expect(p.ts).toBe(1_700_000_000_000);
  });
  it('signs over "cont-v1" || link, and refuses wrong lengths', () => {
    const l = fromHex(LINK);
    expect(toHex(moveLinkSigInput(l))).toBe(toHex(concat(new TextEncoder().encode('cont-v1'), l)));
    expect(() => buildMoveLinkBytes({ userId: user.slice(1), oldDeviceId: old, newDeviceId: DEV, ikNew: IK, ts: 1 })).toThrow();
    expect(() => buildMoveLinkBytes({ userId: user, oldDeviceId: old, newDeviceId: DEV, ikNew: IK.slice(1), ts: 1 })).toThrow();
    expect(() => buildMoveLinkBytes({ userId: user, oldDeviceId: old, newDeviceId: DEV, ikNew: IK, ts: -1 })).toThrow();
  });
});
