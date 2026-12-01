// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { ascii, concat, fromBase64Url, toBase64Url } from './bytes';
import { type WireLinkLike, chainFrom, parseLink, verifyLinkChain } from './continuity';
import { type Dev, linkBytes, moveLink, newDev, newUuid, recoveryLink, uuidText } from './continuity.test-util';
import { generateIdentity, sign } from './identity';
import { fromHex } from './bytes';
import { vectors as V } from './helpers.test-util';

const NOW = 1_800_000_000_000;
const user = newUuid();

async function chain(n: number): Promise<{ devs: Dev[]; links: WireLinkLike[] }> {
  const devs = [await newDev()];
  const links: WireLinkLike[] = [];
  for (let i = 0; i < n; i++) {
    devs.push(await newDev());
    links.push(await moveLink(user, devs[i]!, devs[i + 1]!, NOW - 1000 * (n - i)));
  }
  return { devs, links };
}
const run = (devs: Dev[], links: readonly WireLinkLike[], over: Partial<Parameters<typeof verifyLinkChain>[0]> = {}) =>
  verifyLinkChain({
    userId: user,
    pinnedDeviceId: devs[0]!.deviceId,
    pinnedIdentityPub: devs[0]!.identity.publicRaw,
    announced: { deviceId: devs[devs.length - 1]!.deviceId, identityPub: devs[devs.length - 1]!.identity.publicRaw },
    links,
    lastLinkTs: 0,
    now: NOW,
    ...over,
  });
const flip = (b64: string, i: number): string => {
  const b = fromBase64Url(b64).slice();
  b[i] = b[i]! ^ 1;
  return toBase64Url(b);
};
const reason = async (p: ReturnType<typeof run>) => {
  const r = await p;
  return r.ok ? 'OK' : r.reason;
};

describe('verifyLinkChain: valid chains', () => {
  it('one move link', async () => {
    const { devs, links } = await chain(1);
    expect(await run(devs, links)).toEqual({ ok: true, kinds: ['move'], lastTs: NOW - 1000 });
  });
  it('three move links', async () => {
    const { devs, links } = await chain(3);
    const r = await run(devs, links);
    expect(r).toEqual({ ok: true, kinds: ['move', 'move', 'move'], lastTs: NOW - 1000 });
  });
  it('recovery link attested by the pinned device', async () => {
    const [a, b] = [await newDev(), await newDev()];
    const rk = await generateIdentity();
    const l = await recoveryLink(user, rk, a, a, b, NOW - 5);
    expect(await run([a, b], [l])).toMatchObject({ ok: true, kinds: ['recovery'] });
  });
  it('recovery link attested by an EARLIER device of the chain', async () => {
    const { devs, links } = await chain(2); // d0 -> d1 -> d2
    const d3 = await newDev();
    const rk = await generateIdentity();
    const rec = await recoveryLink(user, rk, devs[1]!, devs[2]!, d3, NOW - 1); // attested by d1, replacing d2
    expect(await run([...devs, d3], [...links, rec])).toMatchObject({ ok: true, kinds: ['move', 'move', 'recovery'] });
    const rec0 = await recoveryLink(user, rk, devs[0]!, devs[2]!, d3, NOW - 1); // attested by the pinned d0
    expect(await run([...devs, d3], [...links, rec0])).toMatchObject({ ok: true });
  });
  it('lastLinkTs equal to nothing newer: a chain strictly after it is fine', async () => {
    const { devs, links } = await chain(1);
    expect(await run(devs, links, { lastLinkTs: NOW - 1001 })).toMatchObject({ ok: true });
  });
  it('a ts exactly 10 minutes ahead is still accepted', async () => {
    const [a, b] = [await newDev(), await newDev()];
    const l = await moveLink(user, a, b, NOW + 10 * 60_000);
    expect(await run([a, b], [l])).toMatchObject({ ok: true });
  });
});

describe('verifyLinkChain: every rule rejects with its own reason', () => {
  it('no links / more than 8 links', async () => {
    const { devs } = await chain(1);
    expect(await reason(run(devs, []))).toBe('no-links');
    const nine = await chain(9);
    expect(await reason(run(nine.devs, nine.links))).toBe('too-many-links');
    const eight = await chain(8);
    expect(await reason(run(eight.devs, eight.links))).toBe('OK');
  });
  it('wrong signature bit', async () => {
    const { devs, links } = await chain(1);
    expect(await reason(run(devs, [{ ...links[0]!, sig: flip(links[0]!.sig, 5) }]))).toBe('bad-signature');
  });
  it('signed by the wrong key', async () => {
    const [a, b, evil] = [await newDev(), await newDev(), await newDev()];
    const link = linkBytes({ kind: 1, userId: user, oldDeviceId: a.deviceId, newDeviceId: b.deviceId, ikNew: b.identity.publicRaw, ts: NOW - 1 });
    const sig = await sign(evil.identity.privateKey, concat(ascii('cont-v1'), link));
    expect(await reason(run([a, b], [{ kind: 'move', link: toBase64Url(link), sig: toBase64Url(sig) }]))).toBe('bad-signature');
  });
  it('wrong userId in the link', async () => {
    const [a, b] = [await newDev(), await newDev()];
    const l = await moveLink(newUuid(), a, b, NOW - 1);
    expect(await reason(run([a, b], [l]))).toBe('user-mismatch');
  });
  it('wrong kind byte / wire kind', async () => {
    const { devs, links } = await chain(1);
    expect(await reason(run(devs, [{ ...links[0]!, kind: 'recovery' }]))).toBe('kind-mismatch');
    const raw = fromBase64Url(links[0]!.link).slice();
    raw[1] = 3;
    expect(await reason(run(devs, [{ ...links[0]!, link: toBase64Url(raw) }]))).toBe('bad-version-or-kind');
    raw[1] = 2; // byte says recovery, wire says move
    expect(await reason(run(devs, [{ ...links[0]!, link: toBase64Url(raw) }]))).toBe('kind-mismatch');
    raw[0] = 2;
    expect(await reason(run(devs, [{ ...links[0]!, link: toBase64Url(raw) }]))).toBe('bad-version-or-kind');
  });
  it('first link does not start at the pinned device', async () => {
    const { devs, links } = await chain(1);
    const other = await newDev();
    expect(await reason(run(devs, links, { pinnedDeviceId: other.deviceId }))).toBe('start-mismatch');
  });
  it('right device id but the pinned KEY is another one', async () => {
    const { devs, links } = await chain(1);
    const other = await generateIdentity();
    expect(await reason(run(devs, links, { pinnedIdentityPub: other.publicRaw }))).toBe('bad-signature');
  });
  it('broken continuity between links', async () => {
    const { devs, links } = await chain(2);
    const stray = await newDev();
    const l2 = await moveLink(user, stray, devs[2]!, NOW - 1);
    expect(await reason(run(devs, [links[0]!, l2]))).toBe('broken-continuity');
  });
  it('ts: not increasing, first not after lastLinkTs, in the future', async () => {
    const [a, b, c] = [await newDev(), await newDev(), await newDev()];
    const l1 = await moveLink(user, a, b, NOW - 10);
    const same = await moveLink(user, b, c, NOW - 10);
    const older = await moveLink(user, b, c, NOW - 20);
    expect(await reason(run([a, b, c], [l1, same]))).toBe('ts-not-increasing');
    expect(await reason(run([a, b, c], [l1, older]))).toBe('ts-not-increasing');
    expect(await reason(run([a, b], [l1], { lastLinkTs: NOW - 10 }))).toBe('ts-not-after-last');
    expect(await reason(run([a, b], [l1], { lastLinkTs: NOW }))).toBe('ts-not-after-last');
    const fut = await moveLink(user, a, b, NOW + 10 * 60_000 + 1);
    expect(await reason(run([a, b], [fut]))).toBe('ts-future');
  });
  it('the last link is not the announced device / key', async () => {
    const { devs, links } = await chain(2);
    const other = await newDev();
    expect(await reason(run(devs, links, { announced: { deviceId: other.deviceId, identityPub: devs[2]!.identity.publicRaw } }))).toBe('end-mismatch');
    expect(await reason(run(devs, links, { announced: { deviceId: devs[2]!.deviceId, identityPub: other.identity.publicRaw } }))).toBe('end-mismatch');
    expect(await reason(run(devs, links, { announced: { deviceId: devs[1]!.deviceId, identityPub: devs[1]!.identity.publicRaw } }))).toBe('end-mismatch');
  });
  it('truncated / oversized link, rka and signature', async () => {
    const { devs, links } = await chain(1);
    const l = links[0]!;
    const cut = (s: string, n: number) => toBase64Url(fromBase64Url(s).slice(0, n));
    expect(await reason(run(devs, [{ ...l, link: cut(l.link, 122) }]))).toBe('malformed-link');
    expect(await reason(run(devs, [{ ...l, link: toBase64Url(concat(fromBase64Url(l.link), Uint8Array.of(0))) }]))).toBe('malformed-link');
    expect(await reason(run(devs, [{ ...l, sig: cut(l.sig, 63) }]))).toBe('malformed-sig');
    expect(await reason(run(devs, [{ ...l, sig: 'not base64 !' }]))).toBe('malformed-sig');
    const [a, b] = [devs[0]!, await newDev()];
    const rk = await generateIdentity();
    const r = await recoveryLink(user, rk, a, a, b, NOW - 5);
    expect(await reason(run([a, b], [{ ...r, rka: cut(r.rka!, 105) }]))).toBe('malformed-rka');
    expect(await reason(run([a, b], [{ ...r, rkaSig: cut(r.rkaSig!, 63) }]))).toBe('malformed-sig');
    expect(await reason(run([a, b], [{ ...r, rka: undefined }]))).toBe('rka-missing');
    expect(await reason(run([a, b], [{ ...r, rkaSig: undefined }]))).toBe('malformed-sig');
  });
  it('rka: wrong user, signed by a key not on the chain, bad rka signature', async () => {
    const [a, b, stranger] = [await newDev(), await newDev(), await newDev()];
    const rk = await generateIdentity();
    expect(await reason(run([a, b], [await recoveryLink(newUuid(), rk, a, a, b, NOW - 5)]))).toBe('user-mismatch');
    // rka for the right user but an rka.userId different from the link's: build by hand
    const good = await recoveryLink(user, rk, a, a, b, NOW - 5);
    const rkaBytes = fromBase64Url(good.rka!).slice();
    rkaBytes[1] ^= 1;
    expect(await reason(run([a, b], [{ ...good, rka: toBase64Url(rkaBytes) }]))).toBe('rka-user-mismatch');
    expect(await reason(run([a, b], [await recoveryLink(user, rk, stranger, a, b, NOW - 5)]))).toBe('rka-unknown-device');
    // attested by a LATER device (the new one) is not on the chain yet at that point
    expect(await reason(run([a, b], [await recoveryLink(user, rk, b, a, b, NOW - 5)]))).toBe('rka-unknown-device');
    // the device id of a chain device but signed with another key
    const forged = await recoveryLink(user, rk, { deviceId: a.deviceId, identity: stranger.identity }, a, b, NOW - 5);
    expect(await reason(run([a, b], [forged]))).toBe('rka-bad-signature');
  });
  it('recovery link signed by a key other than RK', async () => {
    const [a, b] = [await newDev(), await newDev()];
    const rk = await generateIdentity();
    const good = await recoveryLink(user, rk, a, a, b, NOW - 5);
    const other = await generateIdentity();
    const sig = await sign(other.privateKey, concat(ascii('cont-v1'), fromBase64Url(good.link)));
    expect(await reason(run([a, b], [{ ...good, sig: toBase64Url(sig) }]))).toBe('bad-signature');
    // signed by the attesting device's IK instead of RK
    const sig2 = await sign(a.identity.privateKey, concat(ascii('cont-v1'), fromBase64Url(good.link)));
    expect(await reason(run([a, b], [{ ...good, sig: toBase64Url(sig2) }]))).toBe('bad-signature');
  });
  it('a move link carrying an rka is judged as a move (rka ignored, IK_old must sign)', async () => {
    const [a, b] = [await newDev(), await newDev()];
    const rk = await generateIdentity();
    const rec = await recoveryLink(user, rk, a, a, b, NOW - 5);
    const asMove = { ...rec, kind: 'move' };
    const raw = fromBase64Url(rec.link).slice();
    raw[1] = 1;
    expect(await reason(run([a, b], [{ ...asMove, link: toBase64Url(raw) }]))).toBe('bad-signature');
  });
  it('malformed input never throws', async () => {
    const { devs } = await chain(1);
    expect(await reason(run(devs, [null as unknown as WireLinkLike]))).toBe('malformed-link');
    expect(await reason(run(devs, [{ kind: 'move', link: 5, sig: 6 } as unknown as WireLinkLike]))).toBe('malformed-link');
    expect(await reason(run(devs, [], { userId: 'nope' }))).toBe('no-links');
    expect(await reason(run(devs, [{ kind: 'move', link: 'AA', sig: 'AA' }], { userId: 'nope' }))).toBe('bad-input');
  });
});

describe('chainFrom', () => {
  it('starts at the link of the pinned device; unchanged if none', async () => {
    const { devs, links } = await chain(3);
    expect(chainFrom(links, devs[1]!.deviceId)).toEqual(links.slice(1));
    expect(chainFrom(links, devs[0]!.deviceId)).toEqual(links);
    expect(chainFrom(links, newUuid())).toEqual(links);
    expect(chainFrom(links, devs[3]!.deviceId)).toEqual(links);
  });
});

describe('protocol vectors (Go-generated continuity section)', () => {
  const C = V.continuity;
  const user0 = uuidText(fromHex(C.user_id_hex));
  const old = { deviceId: uuidText(fromHex(C.old_device_id_hex)), identityPub: fromHex(C.ik_old_pub_hex) };
  const ann = { deviceId: uuidText(fromHex(C.new_device_id_hex)), identityPub: fromHex(C.ik_new_pub_hex) };
  const wire = (hex: string, sigHex: string, extra: object = {}, kind = 'move'): WireLinkLike => ({ kind, link: toBase64Url(fromHex(hex)), sig: toBase64Url(fromHex(sigHex)), ...extra });
  const vrun = (links: WireLinkLike[], pinned = old) =>
    verifyLinkChain({ userId: user0, pinnedDeviceId: pinned.deviceId, pinnedIdentityPub: pinned.identityPub, announced: ann, links, lastLinkTs: 0, now: C.ts_ms + 1000 });

  it('parses the move link', () => {
    const p = parseLink(fromHex(C.move.link_hex))!;
    expect(p.kind).toBe('move');
    expect(p.ts).toBe(C.ts_ms);
    expect(uuidText(p.newDeviceId)).toBe(ann.deviceId);
  });
  it('the Go move link verifies, the six tampered variants do not', async () => {
    expect(await vrun([wire(C.move.link_hex, C.move.sig_hex)])).toMatchObject({ ok: true, kinds: ['move'], lastTs: C.ts_ms });
    for (const t of C.move.tampered_link as { name: string; link_hex: string }[]) {
      const r = await vrun([wire(t.link_hex, C.move.sig_hex)]);
      expect(r.ok, t.name).toBe(false);
    }
  });
  it('the Go recovery link verifies (rka signed by the old device) and its tampered variants do not', async () => {
    const rec = C.recovery;
    const l = wire(rec.link_hex, rec.sig_hex, { rka: toBase64Url(fromHex(rec.rka_hex)), rkaSig: toBase64Url(fromHex(rec.rka_sig_hex)) }, 'recovery');
    expect(await vrun([l])).toMatchObject({ ok: true, kinds: ['recovery'] });
    for (const t of rec.tampered_link as { name: string; link_hex: string }[]) {
      const r = await vrun([{ ...l, link: toBase64Url(fromHex(t.link_hex)) }]);
      expect(r.ok, t.name).toBe(false);
    }
  });
  it('a Go link against a different pinned key fails', async () => {
    const other = await generateIdentity();
    expect((await vrun([wire(C.move.link_hex, C.move.sig_hex)], { ...old, identityPub: other.publicRaw })).ok).toBe(false);
  });
});

