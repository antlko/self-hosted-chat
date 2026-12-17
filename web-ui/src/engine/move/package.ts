/**
 * The state package of a QR move (docs/PROTOCOL.md section 16.2). The OLD device builds it from its own state; the NEW device treats it as
 * UNTRUSTED input: strict schema, a bound on every field, unknown fields dropped, every key a valid P-256 point, every id a UUID.
 *
 * MOVES: profile, contacts (with the trust level the old device had), active chats, their members, in-chat acceptance (`trustedUsers`),
 * early vouches, the receiver chains of peers (so messages in flight still open), archived chat ids, a whitelist of preferences, the old
 * identity key with the link and its signature. DOES NOT MOVE: messages, the search index, the outbox, drafts, own sender chains, signed
 * prekeys, high-water marks, the media cache, the push subscription, the app lock.
 */
import { ReceiverChain, MAX_SKIP, importEcdsaPublic, parseLink, verify } from '../../crypto';
import { type Bytes, concat, copy, ctEqual, readU32 } from '../../crypto/bytes';
import { moveLinkSigInput } from '../../crypto/move';
import { type ChatRecord, type ContactRecord, type MemberRecord, type StoreOp, type TrustLevel, put } from '../../store/types';
import { isValidAppString, isValidAvatar } from '../body';
import type { Ctx } from '../ctx';
import { recvLabel, recvPrefix } from '../keys';
import { avatarKeyOf } from '../profsync';
import { b64, hex, isUuid, unb64 } from '../util';

export const PKG_VERSION = 1;
export const MAX_CONTACTS = 5000;
export const MAX_CHATS = 5000;
export const MAX_MEMBERS_PER_CHAT = 100;
export const MAX_CHAINS = 20_000;
export const MAX_VOUCHES = 5000;
export const MAX_NAME = 200;
export const MAX_RAW_JSON = 32 * 1024 * 1024;
/** Preference keys that travel (values: 1..16 characters of [a-z0-9.-]). */
export const PREF_KEYS = ['lang', 'theme', 'calls.direct', 'calls.loud'] as const;
const TRUST: readonly TrustLevel[] = ['verified', 'vouched', 'unverified', 'awaiting', 'rejected'];
const EARLY_RE = /^[0-9a-f-]{36}:[0-9a-f-]{36}:[0-9a-f-]{36}$/;
const RECV_RE = /^recv:([0-9a-f-]{36}):([0-9a-f-]{36}):(\d{10})$/;

export interface PkgContact {
  userId: string;
  deviceId: string;
  identityPub: Uint8Array;
  trust: TrustLevel;
  name?: string;
  avatar?: string;
  profileTs?: number;
  linkTs?: number;
  /** The app version this contact announced (ADR-011): optional, so an older package or app simply has none; the new device would otherwise show "unknown" for everybody until each contact announces again. */
  app?: string;
  appBuild?: string;
  appAt?: number;
  prior?: { deviceId: string; identityPub: Uint8Array; until: number };
  moved?: { kind: 'move' | 'recovery'; at: number; noticed?: true; wasVerified?: true };
  pendingChange?: { identityPub: Uint8Array; deviceId: string; detectedAt: number };
  firstSeenAt: number;
}
export interface PkgChat {
  chatId: string;
  kind: 'direct' | 'group';
  name?: string;
  role: 'admin' | 'member';
  createdAt: number;
  joinedSeq: number;
  serverLastSeq: number;
  cursor: number;
  readSeq: number;
  lastActivityTs: number;
  trustedUsers: string[];
}
export interface PkgChain {
  chatId: string;
  dev: string;
  skId: number;
  /** installedAt(u64) || serialized receiver chain, exactly what `recv:` secrets hold */
  plain: Bytes;
}
export interface MovePackage {
  ts: number;
  oldIk: Bytes;
  link: Bytes;
  linkSig: Bytes;
  profile?: { name: string; avatar?: string };
  prefs: Record<string, string>;
  contacts: PkgContact[];
  chats: PkgChat[];
  members: MemberRecord[];
  archived: string[];
  vouches: [string, { fp: string; by: string }][];
  chains: PkgChain[];
}

// ---- building (OLD device) ---------------------------------------------------------------------------

export interface BuildOptions {
  oldIk: Bytes;
  link: Bytes;
  linkSig: Bytes;
  prefs: Record<string, string>;
  avatars: boolean;
  /** newest skipped message keys kept per receiver chain */
  skipped: number;
  ts: number;
}

/** The newest `keep` skipped entries of a serialized receiver chain state (46 + n * 44 bytes), counter updated. */
export function trimChainState(state: Uint8Array, keep: number): Bytes {
  const count = readU32(state, 42);
  if (count <= keep) return copy(state);
  const out = new Uint8Array(46 + keep * 44);
  out.set(state.subarray(0, 42), 0);
  new DataView(out.buffer).setUint32(42, keep);
  out.set(state.subarray(46 + (count - keep) * 44), 46);
  return out;
}

/** Every receiver chain this device holds for the given chats: (chat, sender device, skId, installedAt || state). */
export async function readChains(ctx: Ctx, chatIds: Set<string>): Promise<PkgChain[]> {
  const out: PkgChain[] = [];
  for (const label of await ctx.store.listSecretKeys('recv:')) {
    const m = RECV_RE.exec(label);
    if (!m || !chatIds.has(m[1]!)) continue;
    const rec = await ctx.store.getSecret(label);
    if (!rec) continue;
    try {
      out.push({ chatId: m[1]!, dev: m[2]!, skId: Number(m[3]), plain: await ctx.session.open(label, rec.blob) });
    } catch {
      /* an unreadable chain cannot be moved: the sender distributes a new one */
    }
  }
  return out;
}

/** The package for the CURRENT in-memory state (call it after the engine stopped: that is the cut point). */
export async function buildPackage(ctx: Ctx, o: BuildOptions, chains: PkgChain[]): Promise<MovePackage> {
  const self = ctx.session.userId;
  const active = [...ctx.chats.values()].filter((c) => c.state === 'active');
  const ids = new Set(active.map((c) => c.chatId));
  const members: MemberRecord[] = [];
  const peers = new Set<string>();
  for (const c of active) {
    for (const m of ctx.members.get(c.chatId)?.values() ?? []) {
      members.push(m);
      if (m.userId !== self) peers.add(m.userId);
    }
  }
  const contacts: PkgContact[] = [];
  for (const id of peers) {
    const k = ctx.contacts.get(id);
    if (!k) continue;
    const pc: PkgContact = { userId: k.userId, deviceId: k.deviceId, identityPub: k.identityPub, trust: k.trust, firstSeenAt: k.firstSeenAt };
    if (k.name !== undefined) pc.name = k.name;
    if (o.avatars && k.avatar) pc.avatar = k.avatar;
    if (k.profileTs !== undefined) pc.profileTs = k.profileTs;
    if (k.linkTs !== undefined) pc.linkTs = k.linkTs;
    if (k.app !== undefined) {
      pc.app = k.app;
      if (k.appBuild !== undefined) pc.appBuild = k.appBuild;
      if (k.appAt !== undefined) pc.appAt = k.appAt;
    }
    if (k.prior) pc.prior = { deviceId: k.prior.deviceId, identityPub: k.prior.identityPub, until: k.prior.until };
    if (k.moved) pc.moved = { ...k.moved };
    if (k.pendingChange) pc.pendingChange = { identityPub: k.pendingChange.identityPub, deviceId: k.pendingChange.deviceId, detectedAt: k.pendingChange.detectedAt };
    contacts.push(pc);
  }
  const profile = await ctx.store.getSetting<{ name?: string; avatar?: string }>('profile');
  const archived = (await ctx.store.getSetting<string[]>('archivedChats')) ?? [];
  const vouches = (await ctx.store.getSetting<[string, { fp: string; by: string }][]>('earlyVouches')) ?? [];
  return {
    ts: o.ts,
    oldIk: o.oldIk,
    link: o.link,
    linkSig: o.linkSig,
    ...(profile?.name ? { profile: { name: profile.name, ...(o.avatars && profile.avatar ? { avatar: profile.avatar } : {}) } } : {}),
    prefs: o.prefs,
    contacts,
    chats: active.map((c) => ({
      chatId: c.chatId,
      kind: c.kind,
      ...(c.name !== undefined ? { name: c.name } : {}),
      role: c.role,
      createdAt: c.createdAt,
      joinedSeq: c.joinedSeq,
      serverLastSeq: c.serverLastSeq,
      cursor: c.cursor,
      readSeq: c.readSeq,
      lastActivityTs: c.lastActivityTs,
      trustedUsers: [...(c.trustedUsers ?? [self])],
    })),
    members,
    archived: archived.filter((id) => ids.has(id)),
    vouches: vouches.filter(([k]) => EARLY_RE.test(k) && ids.has(k.slice(0, 36))),
    chains: chains.map((c) => ({ ...c, plain: concat(c.plain.subarray(0, 8), trimChainState(c.plain.subarray(8), o.skipped)) })),
  };
}

// ---- wire form --------------------------------------------------------------------------------------------

const opt = <T>(k: string, v: T | undefined): Record<string, T> => (v === undefined ? {} : { [k]: v });

/** The UTF-8 JSON of the package, `{"v":1,...}`, binary fields as unpadded base64url. */
export function toJson(p: MovePackage): string {
  return JSON.stringify({
    v: PKG_VERSION,
    ts: p.ts,
    oldIk: b64(p.oldIk),
    link: b64(p.link),
    linkSig: b64(p.linkSig),
    ...opt('profile', p.profile),
    prefs: p.prefs,
    contacts: p.contacts.map((k) => ({
      userId: k.userId,
      deviceId: k.deviceId,
      identityPub: b64(k.identityPub),
      trust: k.trust,
      firstSeenAt: k.firstSeenAt,
      ...opt('name', k.name),
      ...opt('avatar', k.avatar),
      ...opt('profileTs', k.profileTs),
      ...opt('linkTs', k.linkTs),
      ...opt('app', k.app),
      ...opt('appBuild', k.appBuild),
      ...opt('appAt', k.appAt),
      ...(k.prior ? { prior: { deviceId: k.prior.deviceId, identityPub: b64(k.prior.identityPub), until: k.prior.until } } : {}),
      ...opt('moved', k.moved),
      ...(k.pendingChange ? { pendingChange: { identityPub: b64(k.pendingChange.identityPub), deviceId: k.pendingChange.deviceId, detectedAt: k.pendingChange.detectedAt } } : {}),
    })),
    chats: p.chats,
    members: p.members.map((m) => ({
      chatId: m.chatId,
      userId: m.userId,
      deviceId: m.deviceId,
      identityPub: b64(m.identityPub),
      role: m.role,
      joinedSeq: m.joinedSeq,
      deliveredSeq: m.deliveredSeq,
      readSeq: m.readSeq,
      left: m.left,
      ...(m.joinProof ? { joinProof: b64(m.joinProof) } : {}),
      ...opt('invitedBy', m.invitedBy),
    })),
    archived: p.archived,
    vouches: p.vouches,
    chains: p.chains.map((c) => ({ chatId: c.chatId, dev: c.dev, skId: c.skId, state: b64(c.plain) })),
  });
}

// ---- parsing (NEW device: untrusted input) ---------------------------------------------------------------------

class Bad extends Error {}
const bad = (): never => {
  throw new Bad();
};
type J = Record<string, unknown>;
const obj = (v: unknown): J => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as J) : bad());
const arr = (v: unknown, max: number): unknown[] => (Array.isArray(v) && v.length <= max ? v : bad());
const str = (v: unknown, max: number, min = 0): string => (typeof v === 'string' && v.length <= max && v.length >= min ? v : bad());
const int = (v: unknown): number => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : bad());
const uuid = (v: unknown): string => (isUuid(v) ? v : bad());
const oneOf = <T extends string>(v: unknown, set: readonly T[]): T => (set.includes(v as T) ? (v as T) : bad());
const bytes = (v: unknown, len?: number, max = 1024): Bytes => {
  const b = (() => {
    try {
      return unb64(str(v, Math.ceil((max * 4) / 3) + 4));
    } catch {
      return bad();
    }
  })();
  return (len !== undefined ? b.length === len : b.length <= max) ? b : bad();
};
const optional = <T>(v: unknown, f: (x: unknown) => T): T | undefined => (v === undefined ? undefined : f(v));

/** Pure structural parse. Throws Bad; keys are checked as points by `checkPoints`. */
export function parseJson(text: string): MovePackage {
  const j = obj(JSON.parse(text));
  if (j.v !== PKG_VERSION) bad();
  const profile = optional(j.profile, (x) => {
    const p = obj(x);
    const avatar = optional(p.avatar, (a) => (isValidAvatar(a) ? (a as string) : bad()));
    return { name: str(p.name, MAX_NAME, 1), ...(avatar !== undefined ? { avatar } : {}) };
  });
  const prefsIn = obj(j.prefs);
  const prefs: Record<string, string> = {};
  for (const k of PREF_KEYS) if (prefsIn[k] !== undefined) prefs[k] = /^[a-z0-9.-]{1,16}$/.test(str(prefsIn[k], 16, 1)) ? (prefsIn[k] as string) : bad();
  const seenC = new Set<string>();
  const contacts = arr(j.contacts, MAX_CONTACTS).map((x): PkgContact => {
    const k = obj(x);
    const userId = uuid(k.userId);
    if (seenC.has(userId)) bad();
    seenC.add(userId);
    const prior = optional(k.prior, (y) => {
      const o = obj(y);
      return { deviceId: uuid(o.deviceId), identityPub: bytes(o.identityPub, 65), until: int(o.until) };
    });
    const moved = optional(k.moved, (y) => {
      const o = obj(y);
      return { kind: oneOf(o.kind, ['move', 'recovery'] as const), at: int(o.at), ...(o.noticed === true ? { noticed: true as const } : {}), ...(o.wasVerified === true ? { wasVerified: true as const } : {}) };
    });
    const pendingChange = optional(k.pendingChange, (y) => {
      const o = obj(y);
      return { identityPub: bytes(o.identityPub, 65), deviceId: uuid(o.deviceId), detectedAt: int(o.detectedAt) };
    });
    const name = optional(k.name, (y) => str(y, MAX_NAME));
    const avatar = optional(k.avatar, (a) => (isValidAvatar(a) ? (a as string) : bad()));
    const profileTs = optional(k.profileTs, int);
    const linkTs = optional(k.linkTs, int);
    const app = optional(k.app, (y) => (isValidAppString(y) ? y : bad()));
    const appBuild = app !== undefined ? optional(k.appBuild, (y) => (isValidAppString(y) ? y : bad())) : undefined;
    const appAt = app !== undefined ? optional(k.appAt, int) : undefined;
    return {
      userId,
      deviceId: uuid(k.deviceId),
      identityPub: bytes(k.identityPub, 65),
      trust: oneOf(k.trust, TRUST),
      firstSeenAt: int(k.firstSeenAt),
      ...(name !== undefined ? { name } : {}),
      ...(avatar !== undefined ? { avatar } : {}),
      ...(profileTs !== undefined ? { profileTs } : {}),
      ...(linkTs !== undefined ? { linkTs } : {}),
      ...(app !== undefined ? { app, ...(appBuild !== undefined ? { appBuild } : {}), ...(appAt !== undefined ? { appAt } : {}) } : {}),
      ...(prior ? { prior } : {}),
      ...(moved ? { moved } : {}),
      ...(pendingChange ? { pendingChange } : {}),
    };
  });
  const seenCh = new Set<string>();
  const chats = arr(j.chats, MAX_CHATS).map((x): PkgChat => {
    const c = obj(x);
    const chatId = uuid(c.chatId);
    if (seenCh.has(chatId)) bad();
    seenCh.add(chatId);
    const name = optional(c.name, (y) => str(y, MAX_NAME));
    return {
      chatId,
      kind: oneOf(c.kind, ['direct', 'group'] as const),
      ...(name !== undefined ? { name } : {}),
      role: oneOf(c.role, ['admin', 'member'] as const),
      createdAt: int(c.createdAt),
      joinedSeq: int(c.joinedSeq),
      serverLastSeq: int(c.serverLastSeq),
      cursor: int(c.cursor),
      readSeq: int(c.readSeq),
      lastActivityTs: int(c.lastActivityTs),
      trustedUsers: arr(c.trustedUsers, MAX_MEMBERS_PER_CHAT).map(uuid),
    };
  });
  const perChat = new Map<string, number>();
  const seenM = new Set<string>();
  const members = arr(j.members, MAX_CHATS * MAX_MEMBERS_PER_CHAT).map((x): MemberRecord => {
    const m = obj(x);
    const chatId = uuid(m.chatId);
    const userId = uuid(m.userId);
    if (!seenCh.has(chatId) || seenM.has(chatId + userId)) bad();
    seenM.add(chatId + userId);
    const n = (perChat.get(chatId) ?? 0) + 1;
    if (n > MAX_MEMBERS_PER_CHAT) bad();
    perChat.set(chatId, n);
    const joinProof = optional(m.joinProof, (y) => bytes(y, undefined, 256));
    const invitedBy = optional(m.invitedBy, uuid);
    return {
      chatId,
      userId,
      deviceId: uuid(m.deviceId),
      identityPub: bytes(m.identityPub, 65),
      role: oneOf(m.role, ['admin', 'member'] as const),
      joinedSeq: int(m.joinedSeq),
      deliveredSeq: int(m.deliveredSeq),
      readSeq: int(m.readSeq),
      left: m.left === true ? true : m.left === false ? false : bad(),
      ...(joinProof ? { joinProof } : {}),
      ...(invitedBy ? { invitedBy } : {}),
    };
  });
  const archived = arr(j.archived, MAX_CHATS).map((x) => (seenCh.has(uuid(x)) ? (x as string) : bad()));
  const vouches = arr(j.vouches, MAX_VOUCHES).map((x): [string, { fp: string; by: string }] => {
    const [k, v] = arr(x, 2) as [unknown, unknown];
    const o = obj(v);
    const key = str(k, 110, 1);
    if (!EARLY_RE.test(key) || !seenCh.has(key.slice(0, 36))) bad();
    return [key, { fp: str(o.fp, 64, 1), by: uuid(o.by) }];
  });
  const seenR = new Set<string>();
  const chains = arr(j.chains, MAX_CHAINS).map((x): PkgChain => {
    const c = obj(x);
    const chatId = uuid(c.chatId);
    const dev = uuid(c.dev);
    const skId = int(c.skId);
    if (!seenCh.has(chatId) || skId > 0xffffffff || seenR.has(recvLabel(chatId, dev, skId))) bad();
    seenR.add(recvLabel(chatId, dev, skId));
    const plain = bytes(c.state, undefined, 8 + 46 + MAX_SKIP * 44);
    if (plain.length < 8 + 46 || (plain.length - 8 - 46) % 44 !== 0) bad();
    return { chatId, dev, skId, plain };
  });
  // the chains of one (chat, sender): at most 3, as the engine itself keeps
  const per = new Map<string, number>();
  for (const c of chains) {
    const k = recvPrefix(c.chatId, c.dev);
    per.set(k, (per.get(k) ?? 0) + 1);
    if ((per.get(k) ?? 0) > 3) bad();
  }
  return {
    ts: int(j.ts),
    oldIk: bytes(j.oldIk, 65),
    link: bytes(j.link, 123),
    linkSig: bytes(j.linkSig, 64),
    ...(profile ? { profile } : {}),
    prefs,
    contacts,
    chats,
    members,
    archived,
    vouches,
    chains,
  };
}

async function pointOk(raw: Uint8Array): Promise<boolean> {
  try {
    await importEcdsaPublic(raw);
    return true;
  } catch {
    return false;
  }
}

/** Every distinct key of the package must be a valid P-256 point, and every chain a well-formed receiver chain. */
export async function checkCrypto(p: MovePackage): Promise<boolean> {
  const keys = new Map<string, Uint8Array>();
  const add = (b: Uint8Array): void => void keys.set(hex(b), b);
  add(p.oldIk);
  for (const k of p.contacts) {
    add(k.identityPub);
    if (k.prior) add(k.prior.identityPub);
    if (k.pendingChange) add(k.pendingChange.identityPub);
  }
  for (const m of p.members) add(m.identityPub);
  const all = [...keys.values()];
  for (let i = 0; i < all.length; i += 64) if (!(await Promise.all(all.slice(i, i + 64).map(pointOk))).every(Boolean)) return false;
  for (const c of p.chains) {
    try {
      const at = new DataView(c.plain.buffer, c.plain.byteOffset, 8).getBigUint64(0);
      if (at > BigInt(Number.MAX_SAFE_INTEGER)) return false;
      ReceiverChain.deserialize(c.plain.subarray(8)).destroy();
    } catch {
      return false;
    }
  }
  return true;
}

export interface Expected {
  userId: string;
  deviceId: string;
  identityPub: Uint8Array;
}

/** The link in the package must be a move link that names exactly this account, device and key, signed by the key the package carries. */
export async function checkLink(p: MovePackage, e: Expected): Promise<boolean> {
  const l = parseLink(p.link);
  if (!l || l.kind !== 'move') return false;
  const same = (b: Uint8Array, id: string): boolean => ctEqual(b, unhexUuid(id));
  if (!same(l.userId, e.userId) || !same(l.newDeviceId, e.deviceId) || !ctEqual(l.ikNew, e.identityPub)) return false;
  return verify(p.oldIk, moveLinkSigInput(p.link), p.linkSig);
}
const unhexUuid = (id: string): Bytes => {
  const h = id.replace(/-/g, '');
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
};

// ---- container (compression is optional) --------------------------------------------------------------------

async function readAll(stream: ReadableStream<Uint8Array>, max: number): Promise<Bytes> {
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > max) {
      await reader.cancel().catch(() => undefined);
      throw new Bad();
    }
    parts.push(value);
  }
  return concat(...parts);
}

async function through(kind: 'compress' | 'decompress', data: Uint8Array, max: number): Promise<Bytes | null> {
  const C = (kind === 'compress' ? (globalThis as { CompressionStream?: new (f: string) => unknown }).CompressionStream : (globalThis as { DecompressionStream?: new (f: string) => unknown }).DecompressionStream) as (new (f: string) => { readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> }) | undefined;
  if (!C) return null;
  const s = new C('deflate-raw');
  const w = s.writable.getWriter();
  w.write(data as Uint8Array<ArrayBuffer>).catch(() => undefined);
  w.close().catch(() => undefined);
  return readAll(s.readable, max);
}

/** `0x00 || json` or, when deflate exists and saves at least 10 percent, `0x01 || deflate-raw(json)`. */
export async function encodeContainer(json: string): Promise<Bytes> {
  const raw = new TextEncoder().encode(json);
  try {
    const z = await through('compress', raw, raw.length + 1024);
    if (z && z.length < raw.length * 0.9) return concat(Uint8Array.of(1), z);
  } catch {
    /* uncompressed is always valid */
  }
  return concat(Uint8Array.of(0), raw);
}

/** Bounded: a package that inflates beyond MAX_RAW_JSON is refused (a zip bomb cannot exhaust memory). */
export async function decodeContainer(c: Uint8Array): Promise<string | null> {
  try {
    if (c.length < 2 || c.length > MAX_RAW_JSON) return null;
    let raw: Uint8Array | null;
    if (c[0] === 0) raw = c.subarray(1);
    else if (c[0] === 1) raw = await through('decompress', c.subarray(1), MAX_RAW_JSON);
    else return null;
    if (!raw || raw.length > MAX_RAW_JSON) return null;
    return new TextDecoder('utf-8', { fatal: true }).decode(raw);
  } catch {
    return null;
  }
}

/** The whole untrusted path: container, schema, points, chains, link. null = refuse the package. */
export async function parsePackage(container: Uint8Array, e: Expected): Promise<MovePackage | null> {
  try {
    const text = await decodeContainer(container);
    if (text === null) return null;
    const p = parseJson(text);
    if (!(await checkCrypto(p)) || !(await checkLink(p, e))) return null;
    return p;
  } catch {
    return null;
  }
}

// ---- applying (NEW device) ---------------------------------------------------------------------------------------

/**
 * Writes the package into the (empty) local store in ONE atomic apply. Own member rows name this device. Trust levels are carried exactly
 * (the codes were compared on both phones); an unknown value never gets here (the schema refuses it). The caller then reloads state,
 * creates a sender chain per chat and announces the profile.
 */
export async function applyPackage(ctx: Ctx, p: MovePackage): Promise<{ chatIds: string[] }> {
  const s = ctx.session;
  const self = s.userId;
  const ops: StoreOp[] = [];
  const contactIds = new Set<string>();
  for (const k of p.contacts) {
    if (k.userId === self) continue;
    contactIds.add(k.userId);
    const rec: ContactRecord = {
      userId: k.userId,
      deviceId: k.deviceId,
      identityPub: k.identityPub,
      trust: k.trust,
      firstSeenAt: k.firstSeenAt,
      ...(k.name !== undefined ? { name: k.name } : {}),
      ...(k.avatar ? { avatar: k.avatar, avatarKey: avatarKeyOf(k.avatar) } : {}),
      ...(k.profileTs !== undefined ? { profileTs: k.profileTs } : {}),
      ...(k.linkTs !== undefined ? { linkTs: k.linkTs } : {}),
      ...(k.app !== undefined ? { app: k.app, ...(k.appBuild !== undefined ? { appBuild: k.appBuild } : {}), ...(k.appAt !== undefined ? { appAt: k.appAt } : {}) } : {}),
      ...(k.prior ? { prior: k.prior } : {}),
      ...(k.moved ? { moved: k.moved } : {}),
      ...(k.pendingChange ? { pendingChange: k.pendingChange } : {}),
    };
    ops.push(put('contacts', rec));
  }
  for (const c of p.chats) {
    const rec: ChatRecord = {
      chatId: c.chatId,
      kind: c.kind,
      state: 'active',
      role: c.role,
      createdAt: c.createdAt,
      joinedSeq: c.joinedSeq,
      serverLastSeq: c.serverLastSeq,
      cursor: Math.min(Math.max(c.cursor, c.joinedSeq), c.serverLastSeq),
      readSeq: c.readSeq,
      lastActivityTs: c.lastActivityTs,
      unread: 0,
      trustedUsers: [...new Set([self, ...c.trustedUsers])],
      ...(c.name !== undefined ? { name: c.name } : {}),
    };
    ops.push(put('chats', rec));
  }
  for (const m of p.members) {
    if (m.userId !== self && !contactIds.has(m.userId)) continue; // a member without a contact is learned from the server's chat_state
    ops.push(put('members', m.userId === self ? { ...m, deviceId: s.deviceId, identityPub: s.identityPub } : m));
  }
  if (p.archived.length) ops.push(put('settings', { key: 'archivedChats', value: p.archived }));
  if (p.vouches.length) ops.push(put('settings', { key: 'earlyVouches', value: p.vouches }));
  for (const c of p.chains) {
    const label = recvLabel(c.chatId, c.dev, c.skId);
    ops.push(put('secrets', { key: label, blob: await s.seal(label, c.plain) }));
  }
  await ctx.apply(ops);
  return { chatIds: p.chats.map((c) => c.chatId) };
}
