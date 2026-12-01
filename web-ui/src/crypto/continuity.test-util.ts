// Builds continuity links the way a producer (move / recovery) would; test helper only.
import { type Bytes, ascii, concat, randomBytes, toBase64Url } from './bytes';
import { type Identity, generateIdentity, sign } from './identity';
import type { WireLinkLike } from './continuity';

export interface Dev {
  deviceId: string;
  identity: Identity;
}

export function uuidText(b: Uint8Array): string {
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
export const newUuid = (): string => uuidText(randomBytes(16));
export const uuidRaw = (s: string): Bytes => Uint8Array.from(s.replace(/-/g, '').match(/../g)!.map((x) => parseInt(x, 16)));

export async function newDev(): Promise<Dev> {
  return { deviceId: newUuid(), identity: await generateIdentity() };
}

export function linkBytes(o: { kind: 1 | 2; userId: string; oldDeviceId: string; newDeviceId: string; ikNew: Uint8Array; ts: number }): Bytes {
  const ts = new Uint8Array(8);
  new DataView(ts.buffer).setBigUint64(0, BigInt(o.ts), false);
  return concat(Uint8Array.of(1, o.kind), uuidRaw(o.userId), uuidRaw(o.oldDeviceId), uuidRaw(o.newDeviceId), o.ikNew, ts);
}

/** A `move` link signed by the old device's identity key. */
export async function moveLink(userId: string, from: Dev, to: Dev, ts: number): Promise<WireLinkLike> {
  const link = linkBytes({ kind: 1, userId, oldDeviceId: from.deviceId, newDeviceId: to.deviceId, ikNew: to.identity.publicRaw, ts });
  const sig = await sign(from.identity.privateKey, concat(ascii('cont-v1'), link));
  return { kind: 'move', link: toBase64Url(link), sig: toBase64Url(sig) };
}

/** A `recovery` link signed by RK, whose attestation `rka` is signed by `attester` (a device on the chain). */
export async function recoveryLink(userId: string, rk: Identity, attester: Dev, from: Dev, to: Dev, ts: number): Promise<WireLinkLike> {
  const link = linkBytes({ kind: 2, userId, oldDeviceId: from.deviceId, newDeviceId: to.deviceId, ikNew: to.identity.publicRaw, ts });
  const t8 = new Uint8Array(8);
  new DataView(t8.buffer).setBigUint64(0, BigInt(ts - 1), false);
  const rka = concat(Uint8Array.of(1), uuidRaw(userId), uuidRaw(attester.deviceId), rk.publicRaw, t8);
  const rkaSig = await sign(attester.identity.privateKey, concat(ascii('rk-v1'), rka));
  const sig = await sign(rk.privateKey, concat(ascii('cont-v1'), link));
  return { kind: 'recovery', link: toBase64Url(link), sig: toBase64Url(sig), rka: toBase64Url(rka), rkaSig: toBase64Url(rkaSig) };
}
