/** Plaintext message JSON (docs/ARCHITECTURE.md section 2): `{v:1,t:...}` padded and sealed by the crypto layer. */
import { dec, enc } from './text';

/** Optional fields of text/photo/file/voice bodies (docs/PROTOCOL.md section 5b). Old clients ignore both. */
export interface ReplyRef {
  /** clientMsgId (lowercase uuid) of the quoted message in the SAME chat. */
  id: string;
  /** userId of the quoted message's sender: the receiver only honours the quote if the stored message really is from this user. */
  from: string;
  seq?: number;
}
/** "Forwarded from <name>": a sender-asserted SNAPSHOT of the original sender's display name. Never a userId or a link. */
export interface FwdInfo {
  name: string;
}
export interface Extras {
  reply?: ReplyRef;
  fwd?: FwdInfo;
}

export interface MediaCommon {
  mediaId: string;
  /** base64url, 32 B */
  key: string;
  /** base64url, 8 B */
  noncePrefix: string;
  ctSha256: string;
  mime: string;
  size: number;
  thumb?: string;
}
/** One photo of a message (an album message carries the first photo in the body itself and the rest in `more`). */
export interface PhotoItem extends MediaCommon {
  w: number;
  h: number;
  /** 6 hex digits: average colour, painted before the 32 px thumbnail is decoded. */
  bg?: string;
}
export interface PhotoBody extends PhotoItem, Extras {
  v: 1;
  t: 'photo';
  caption?: string;
  /** Album: up to 9 more photos after this one (docs/MEDIA.md). */
  more?: PhotoItem[];
}
export interface FileBody extends MediaCommon, Extras {
  v: 1;
  t: 'file';
  name: string;
}
export interface VoiceBody extends MediaCommon, Extras {
  v: 1;
  t: 'voice';
  duration: number;
  waveform: number[];
}

export interface TextBody extends Extras {
  v: 1;
  t: 'text';
  text: string;
}
/** Group name etc. Sent by the group admin; re-sent to each newcomer (history is not served to them). */
export interface MetaBody {
  v: 1;
  t: 'meta';
  op: 'name';
  name: string;
}
export interface ProfileBody {
  v: 1;
  t: 'profile';
  name: string;
  /** Profile photo: raw base64 of a JPEG (no `data:` prefix), at most AVATAR_MAX_B64 chars. Absent = unchanged; '' = removed. See isValidAvatar. */
  avatar?: string;
  /** Sender's app version tag (e.g. "v1.7.1") and short build id (`b`). Both optional, see decodeApp. Old clients ignore them. */
  app?: string;
  b?: string;
}

/** App version strings on the wire: at most 32 characters of [A-Za-z0-9._+-]. Anything else is dropped (the name still applies). */
const APP_RE = /^[A-Za-z0-9._+-]{1,32}$/;
export function isValidAppString(v: unknown): v is string {
  return typeof v === 'string' && APP_RE.test(v);
}

/** Hard cap of the avatar string (base64 characters). A 128x128 JPEG is typically 3-12 KB (4-16 K characters). */
export const AVATAR_MAX_B64 = 24000;
const AVATAR_B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * Strict check of an avatar received from the wire (or about to be sent): a string, plain base64 (standard alphabet, padded), at most
 * AVATAR_MAX_B64 characters, decoding to bytes that start with FF D8 FF (JPEG) and end with FF D9. Anything else (data: URLs, SVG, PNG, ...) is refused.
 * The empty string is NOT valid here: it is the "removed" marker and handled by the caller.
 */
export function isValidAvatar(v: unknown): v is string {
  if (typeof v !== 'string' || v.length < 12 || v.length > AVATAR_MAX_B64 || v.length % 4 !== 0 || !AVATAR_B64_RE.test(v)) return false;
  let bin: string;
  try {
    bin = atob(v);
  } catch {
    return false;
  }
  const n = bin.length;
  return n >= 8 && bin.charCodeAt(0) === 0xff && bin.charCodeAt(1) === 0xd8 && bin.charCodeAt(2) === 0xff && bin.charCodeAt(n - 2) === 0xff && bin.charCodeAt(n - 1) === 0xd9;
}

/** Wire -> avatar field: '' (removed) or a valid base64 JPEG; anything else is dropped (undefined = unchanged) while the name is kept. */
function decodeAvatar(v: unknown): string | undefined {
  if (v === '') return '';
  return isValidAvatar(v) ? v : undefined;
}
/** `app` (+ optional `b`) of a profile body: both valid or the whole field dropped; `b` alone is meaningless. */
function decodeApp(o: Record<string, unknown>): { app?: string; b?: string } {
  if (!isValidAppString(o.app)) return {};
  return isValidAppString(o.b) ? { app: o.app, b: o.b } : { app: o.app };
}
/** Inviter's signed (by the envelope signature) vouch for a new group member. `fp` is hex SHA-256 fingerprint of the joiner's IK. */
export interface MemberAddBody {
  v: 1;
  t: 'member_add';
  userId: string;
  deviceId: string;
  fp: string;
  /** Additional members the same verified inviter vouches for (existing members the joiner cannot otherwise authenticate). */
  others?: { userId: string; deviceId: string; fp: string }[];
}
export interface CallBody {
  v: 1;
  t: 'call';
  callId: string;
  /** base64url 32 B key used to seal the ephemeral `call` relay frames. */
  callKey: string;
  video: boolean;
  /** 1 = the caller sends a `ring` relay frame every 5 s while it rings; the callee ends the ring as missed after 15 s of silence. Absent on old clients. */
  hb?: 1;
}
/**
 * A direct file transfer offer (docs/TRANSFER.md): the file never touches the server. The peer accepts, both ends open a WebRTC data
 * channel and the bytes flow between the two browsers. `key` seals the ephemeral signalling frames (like a call's key); the card
 * only says what is offered, the transfer itself happens while the sender's app stays open.
 */
export interface XferBody {
  v: 1;
  t: 'xfer';
  /** 8..40 chars of [A-Za-z0-9_-]; the relay call id is `xf:<xferId>.<attempt>` */
  xferId: string;
  /** base64url 32 B key for the signalling frames */
  key: string;
  name: string;
  /** bytes, 0..2^53-1 */
  size: number;
}
/** "Delete for everyone": asks every member to replace the listed messages (clientMsgIds) of THIS chat by a tombstone. Honoured only from the original sender. */
export interface DeleteBody {
  v: 1;
  t: 'delete';
  ids: string[];
}
export const MAX_DELETE_IDS = 50;
/**
 * One reaction per (reacting user, target message). `id` = target clientMsgId, `from` = the target's real author userId (binds the
 * reaction to the real author: a member could reuse another's clientMsgId), `e` = emoji or '' (remove), `at` = sender clock (ms, orders the sender's own slot).
 */
export interface ReactionBody {
  v: 1;
  t: 'reaction';
  id: string;
  from: string;
  e: string;
  at: number;
}
/** Largest shared wallpaper photo on the wire (bytes of the JPEG; the app itself produces <= 900 KB) and the largest w/h it may declare. */
export const WALLPAPER_PHOTO_MAX_BYTES = 1_200_000;
export const WALLPAPER_PHOTO_MAX_SIDE = 4096;
/** Shared chat background (ADR-007): chat-wide, no target, no `from` (the author is the envelope's senderUserId). See PROTOCOL.md 5e. */
export interface WallpaperBase {
  v: 1;
  t: 'wallpaper';
  /** Preset id (<= 16 chars, '' for none and photo). A well-formed but unknown id is kept: the feature maps it to none. */
  id: string;
  blur: number;
  dim: number;
  pattern: boolean;
  /** Sender clock (ms): orders the sender's OWN changes only. */
  at: number;
}
/** `kind:"photo"` (2026-12-10): an encrypted JPEG in the media pipeline; `mime` is exactly image/jpeg, `size` <= WALLPAPER_PHOTO_MAX_BYTES, no `thumb`. */
export type WallpaperBody = (WallpaperBase & { kind: 'preset' | 'none' }) | (WallpaperBase & Omit<MediaCommon, 'thumb'> & { kind: 'photo'; w: number; h: number });
/**
 * Shared pin (ADR-013, PROTOCOL.md 5g): `id` = target clientMsgId, `from` = the target's real author userId (binds the pin to the real
 * author, like reactions), `seq` = target seq (ordering / jump hint), `on` = pin / unpin, `at` = sender clock (ms). The pinner is the envelope sender.
 */
export interface PinBody {
  v: 1;
  t: 'pin';
  id: string;
  from: string;
  seq: number;
  on: boolean;
  at: number;
}
export interface UnknownBody {
  v: 1;
  t: 'unknown';
}

export type MessageBody = TextBody | MetaBody | ProfileBody | MemberAddBody | CallBody | XferBody | PhotoBody | FileBody | VoiceBody | DeleteBody | ReactionBody | WallpaperBody | PinBody | UnknownBody;
export type MessageKind = MessageBody['t'];

/** Kinds that count for unread badges and last-message previews. A shared background change counts too (2026-12-10): it reads like a new message in the chat list. */
export const PREVIEWABLE: ReadonlySet<MessageKind> = new Set<MessageKind>(['text', 'photo', 'file', 'voice', 'call', 'wallpaper', 'xfer']);

/** Kinds a user can delete (text and attachments). Calls, meta, profile, member_add, delete are protocol/system messages. */
export const DELETABLE: ReadonlySet<MessageKind> = new Set<MessageKind>(['text', 'photo', 'file', 'voice', 'xfer']);

/** Kinds that can carry reactions. */
export const REACTABLE: ReadonlySet<MessageKind> = DELETABLE;

/** Kinds a message must have to be pinned (ADR-013). The `pin` row itself has weight 0: not PREVIEWABLE, DELETABLE or REACTABLE. */
export const PINNABLE: ReadonlySet<MessageKind> = new Set<MessageKind>(['text', 'photo', 'file', 'voice']);

/** Picker set, in display order. */
export const REACTIONS: readonly string[] = ['\u2764\uFE0F', '👍', '😁', '🤣', '😢', '🔥', '👀'];
/** Picker set plus emoji reserved for later pickers: accepted on receive. Anything else decodes as "no reaction". */
export const REACTIONS_KNOWN: ReadonlySet<string> = new Set([...REACTIONS, '👎', '😮', '😱', '🙏', '👏', '🎉', '🤔', '💯', '😍']);

/** Server envelope limit is 64 KiB; keep JSON comfortably below it after 256 B padding + 90 B overhead. */
export const MAX_BODY_BYTES = 60_000;

export function encodeBody(b: MessageBody): Uint8Array {
  const bytes = enc.encode(JSON.stringify(b));
  return bytes;
}

const isStr = (x: unknown): x is string => typeof x === 'string';

// ---- media bodies (S5): strict validation, a hostile sender must not be able to feed odd sizes/strings to the UI ----
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const B64_RE = /^[A-Za-z0-9_-]+$/;
/** Same cap as crypto/media.ts MAX_MEDIA_BYTES (not imported: engine does not depend on crypto internals here). */
export const MAX_MEDIA_SIZE = 512 * 1024 * 1024;
export const MAX_ALBUM = 10;
const isInt = (x: unknown, min: number, max: number): x is number => typeof x === 'number' && Number.isInteger(x) && x >= min && x <= max;

// ---- reply / forward extras: optional, strict, and DROPPED (never fatal) when malformed ----
const USER_RE = /^[\w.:-]{1,64}$/;
export const isUuid = (x: unknown): x is string => isStr(x) && UUID_RE.test(x);
export const MAX_FWD_NAME = 64;
// C0/C1 controls, line/paragraph separators, bidi embeddings/overrides/isolates, zero-width marks and BOM, plus invisible "blank" letters
// (Arabic letter mark, soft hyphen, combining grapheme joiner, Hangul fillers, Braille blank, Mongolian vowel separator): nothing a name should contain.
// U+200C/U+200D (joiners) are handled separately: they are kept only between two visible characters (emoji sequences, Persian/Indic text).
const BLANKS = new Set([0x00ad, 0x034f, 0x061c, 0x115f, 0x1160, 0x180e, 0x2800, 0x3164, 0xffa0]);
const stripped = (c: number): boolean =>
  c <= 0x1f || (c >= 0x7f && c <= 0x9f) || c === 0x2028 || c === 0x2029 || (c >= 0x200b && c <= 0x200f) || (c >= 0x202a && c <= 0x202e) || (c >= 0x2060 && c <= 0x2069) || c === 0xfeff || BLANKS.has(c);
/** Variation selectors and tag characters ride on the previous character and show nothing of their own: removed without a gap. */
const attached = (c: number): boolean => (c >= 0xfe00 && c <= 0xfe0f) || (c >= 0xe0100 && c <= 0xe01ef) || (c >= 0xe0000 && c <= 0xe007f);
const VISIBLE_NEIGHBOUR = /[\p{L}\p{M}\p{N}\p{Extended_Pictographic}\p{Emoji_Modifier}]/u;

/** Trims, strips control/bidi/invisible characters, collapses whitespace runs, cuts to 64 characters (by code point). No visible character = no name (empty). */
export function sanitizeFwdName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const cps: string[] = [];
  for (const ch of raw.slice(0, 1024)) {
    const c = ch.codePointAt(0)!;
    if (attached(c)) continue;
    cps.push(c === 0x200c || c === 0x200d ? ch : stripped(c) ? ' ' : ch);
  }
  let spaced = '';
  for (let i = 0; i < cps.length; i++) {
    const ch = cps[i]!;
    if (ch === '\u200c' || ch === '\u200d') {
      // a joiner between two visible characters; anywhere else it is invisible filler
      if (i > 0 && i < cps.length - 1 && VISIBLE_NEIGHBOUR.test(cps[i - 1]!) && VISIBLE_NEIGHBOUR.test(cps[i + 1]!)) spaced += ch;
      else spaced += ' ';
    } else spaced += ch;
  }
  const s = spaced.replace(/\s+/g, ' ').trim();
  const out = Array.from(s);
  return out.length > MAX_FWD_NAME ? out.slice(0, MAX_FWD_NAME).join('').trim() : s;
}

/** Valid reply reference, or undefined. Only the three known keys are ever read (nothing from the sender's object is copied wholesale). */
export function decodeReply(x: unknown): ReplyRef | undefined {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return undefined;
  const r = x as Record<string, unknown>;
  if (!isStr(r.id) || !UUID_RE.test(r.id) || !isStr(r.from) || !USER_RE.test(r.from)) return undefined;
  const out: ReplyRef = { id: r.id, from: r.from };
  if (r.seq !== undefined) {
    if (!isInt(r.seq, 1, 2 ** 31 - 1)) return undefined;
    out.seq = r.seq;
  }
  return out;
}

/** Valid forward header, or undefined. An oversized or empty name drops the field (the message itself is still shown). */
export function decodeFwd(x: unknown): FwdInfo | undefined {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return undefined;
  const raw = (x as Record<string, unknown>).name;
  if (!isStr(raw) || raw.length > 256) return undefined;
  const name = sanitizeFwdName(raw);
  return name ? { name } : undefined;
}

/** For SENDING: validates caller-supplied extras with the receiver's own rules. Invalid input -> null (the caller throws BAD_ARGUMENT), never silently dropped. */
export function normalizeExtras(x: { reply?: unknown; fwd?: unknown } | undefined): Extras | null {
  const out: Extras = {};
  if (!x) return out;
  if (x.reply !== undefined) {
    const r = decodeReply(x.reply);
    if (!r) return null;
    out.reply = r;
  }
  if (x.fwd !== undefined) {
    const f = decodeFwd(x.fwd);
    if (!f) return null;
    out.fwd = f;
  }
  return out;
}

function decodeExtras(o: Record<string, unknown>): Extras {
  const out: Extras = {};
  const reply = o.reply !== undefined ? decodeReply(o.reply) : undefined;
  if (reply) out.reply = reply;
  const fwd = o.fwd !== undefined ? decodeFwd(o.fwd) : undefined;
  if (fwd) out.fwd = fwd;
  return out;
}

function decodeCommon(o: Record<string, unknown>): MediaCommon | null {
  if (!isStr(o.mediaId) || !UUID_RE.test(o.mediaId)) return null;
  if (!isStr(o.key) || o.key.length !== 43 || !B64_RE.test(o.key)) return null;
  if (!isStr(o.noncePrefix) || o.noncePrefix.length !== 11 || !B64_RE.test(o.noncePrefix)) return null;
  if (!isStr(o.ctSha256) || o.ctSha256.length !== 43 || !B64_RE.test(o.ctSha256)) return null;
  if (!isStr(o.mime) || o.mime.length > 100 || !/^[\w.+-]+\/[\w.+-]+(;[\w=.+, \-"]+)?$/.test(o.mime)) return null;
  if (!isInt(o.size, 1, MAX_MEDIA_SIZE)) return null;
  const out: MediaCommon = { mediaId: o.mediaId, key: o.key, noncePrefix: o.noncePrefix, ctSha256: o.ctSha256, mime: o.mime, size: o.size };
  if (o.thumb !== undefined) {
    if (!isStr(o.thumb) || o.thumb.length > 3000 || !/^[A-Za-z0-9+/=_-]*$/.test(o.thumb)) return null;
    out.thumb = o.thumb;
  }
  return out;
}

function decodeWallpaper(o: Record<string, unknown>): WallpaperBody | null {
  if (!isStr(o.id) || o.id.length > 16 || !isInt(o.blur, 0, 100) || !isInt(o.dim, 0, 100) || typeof o.pattern !== 'boolean' || !isInt(o.at, 0, Number.MAX_SAFE_INTEGER)) return null;
  const base = { v: 1 as const, t: 'wallpaper' as const, id: o.id, blur: o.blur, dim: o.dim, pattern: o.pattern, at: o.at };
  if (o.kind === 'preset' || o.kind === 'none') return { ...base, kind: o.kind };
  if (o.kind !== 'photo' || o.id !== '' || o.mime !== 'image/jpeg' || o.thumb !== undefined) return null;
  const c = decodeCommon(o);
  if (!c || c.size > WALLPAPER_PHOTO_MAX_BYTES || !isInt(o.w, 1, WALLPAPER_PHOTO_MAX_SIDE) || !isInt(o.h, 1, WALLPAPER_PHOTO_MAX_SIDE)) return null;
  return { ...base, kind: 'photo', mediaId: c.mediaId, key: c.key, noncePrefix: c.noncePrefix, ctSha256: c.ctSha256, mime: c.mime, size: c.size, w: o.w, h: o.h };
}

function decodePhotoItem(o: Record<string, unknown>): PhotoItem | null {
  const c = decodeCommon(o);
  if (!c || !isInt(o.w, 1, 30000) || !isInt(o.h, 1, 30000)) return null;
  const it: PhotoItem = { ...c, w: o.w, h: o.h };
  if (o.bg !== undefined) {
    if (!isStr(o.bg) || !/^[0-9a-f]{6}$/.test(o.bg)) return null;
    it.bg = o.bg;
  }
  return it;
}

function decodePhoto(o: Record<string, unknown>): PhotoBody | null {
  const first = decodePhotoItem(o);
  if (!first) return null;
  const out: PhotoBody = { v: 1, t: 'photo', ...first, ...decodeExtras(o) };
  if (o.caption !== undefined) {
    if (!isStr(o.caption) || o.caption.length > 4000) return null;
    out.caption = o.caption;
  }
  if (o.more !== undefined) {
    if (!Array.isArray(o.more) || o.more.length > MAX_ALBUM - 1) return null;
    const more: PhotoItem[] = [];
    for (const m of o.more) {
      const it = m && typeof m === 'object' ? decodePhotoItem(m as Record<string, unknown>) : null;
      if (!it) return null;
      more.push(it);
    }
    if (more.length) out.more = more;
  }
  return out;
}

function decodeFile(o: Record<string, unknown>): FileBody | null {
  const c = decodeCommon(o);
  if (!c || !isStr(o.name) || o.name.length === 0 || o.name.length > 255) return null;
  return { v: 1, t: 'file', ...c, name: o.name, ...decodeExtras(o) };
}

function decodeVoice(o: Record<string, unknown>): VoiceBody | null {
  const c = decodeCommon(o);
  if (!c || typeof o.duration !== 'number' || !(o.duration >= 0 && o.duration <= 3600)) return null;
  if (!Array.isArray(o.waveform) || o.waveform.length > 128 || !o.waveform.every((x) => isInt(x, 0, 255))) return null;
  return { v: 1, t: 'voice', ...c, duration: o.duration, waveform: o.waveform as number[], ...decodeExtras(o) };
}

/** Lenient on unknown kinds (forward compatible), strict on the kinds this stage understands. Returns null when unusable. */
export function decodeBody(bytes: Uint8Array): MessageBody | null {
  let j: unknown;
  try {
    j = JSON.parse(dec.decode(bytes));
  } catch {
    return null;
  }
  if (!j || typeof j !== 'object') return null;
  const o = j as Record<string, unknown>;
  if (o.v !== 1 || !isStr(o.t)) return null;
  switch (o.t) {
    case 'text':
      return isStr(o.text) ? { v: 1, t: 'text', text: o.text, ...decodeExtras(o) } : null;
    case 'meta':
      return o.op === 'name' && isStr(o.name) && o.name.length <= 200 ? { v: 1, t: 'meta', op: 'name', name: o.name } : null;
    case 'profile':
      return isStr(o.name) && o.name.length <= 200 ? { v: 1, t: 'profile', name: o.name, avatar: decodeAvatar(o.avatar), ...decodeApp(o) } : null;
    case 'member_add':
    {
      const fpOk = (x: unknown): x is { userId: string; deviceId: string; fp: string } =>
        !!x && typeof x === 'object' && isStr((x as Record<string, unknown>).userId) && isStr((x as Record<string, unknown>).deviceId) && isStr((x as Record<string, unknown>).fp) && /^[0-9a-f]{64}$/.test((x as { fp: string }).fp);
      if (!fpOk(o)) return null;
      let others: { userId: string; deviceId: string; fp: string }[] | undefined;
      const raw = (o as Record<string, unknown>).others;
      if (raw !== undefined) {
        if (!Array.isArray(raw) || raw.length > 50 || !raw.every(fpOk)) return null;
        others = raw.map((x: { userId: string; deviceId: string; fp: string }) => ({ userId: x.userId, deviceId: x.deviceId, fp: x.fp }));
      }
      return { v: 1, t: 'member_add', userId: o.userId, deviceId: o.deviceId, fp: o.fp, ...(others ? { others } : {}) };
    }
    case 'call':
      return isStr(o.callId) && isStr(o.callKey) && typeof o.video === 'boolean' ? { v: 1, t: 'call', callId: o.callId, callKey: o.callKey, video: o.video, ...(o.hb === 1 ? { hb: 1 as const } : {}) } : null;
    case 'xfer':
      return isStr(o.xferId) && /^[A-Za-z0-9_-]{8,40}$/.test(o.xferId) && isStr(o.key) && o.key.length === 43 && B64_RE.test(o.key) && isStr(o.name) && o.name.length > 0 && o.name.length <= 255 && isInt(o.size, 0, Number.MAX_SAFE_INTEGER)
        ? { v: 1, t: 'xfer', xferId: o.xferId, key: o.key, name: o.name, size: o.size }
        : { v: 1, t: 'unknown' };
    case 'delete': {
      const ids = o.ids;
      if (!Array.isArray(ids) || ids.length < 1 || ids.length > MAX_DELETE_IDS) return { v: 1, t: 'unknown' };
      if (!ids.every((x) => isStr(x) && UUID_RE.test(x))) return { v: 1, t: 'unknown' };
      return { v: 1, t: 'delete', ids: [...new Set(ids as string[])] };
    }
    case 'reaction': {
      // well-formed `e` outside the allowlist = "no reaction" (never rendered); structural problems = unknown. Only the five known keys are read.
      if (!isUuid(o.id) || !isStr(o.from) || !USER_RE.test(o.from) || !isStr(o.e) || o.e.length > 16 || !isInt(o.at, 0, Number.MAX_SAFE_INTEGER)) return { v: 1, t: 'unknown' };
      const e = o.e === '\u2764' ? '\u2764\uFE0F' : o.e;
      return { v: 1, t: 'reaction', id: o.id, from: o.from, e: REACTIONS_KNOWN.has(e) ? e : '', at: o.at };
    }
    case 'pin': // only the five known keys are read; anything malformed = unknown
      return isUuid(o.id) && isStr(o.from) && USER_RE.test(o.from) && isInt(o.seq, 1, 2 ** 31 - 1) && typeof o.on === 'boolean' && isInt(o.at, 0, Number.MAX_SAFE_INTEGER)
        ? { v: 1, t: 'pin', id: o.id, from: o.from, seq: o.seq, on: o.on, at: o.at }
        : { v: 1, t: 'unknown' };
    case 'wallpaper': // only the known keys are read; anything malformed = unknown
      return decodeWallpaper(o) ?? { v: 1, t: 'unknown' };
    case 'photo':
      return decodePhoto(o);
    case 'file':
      return decodeFile(o);
    case 'voice':
      return decodeVoice(o);
    default:
      return { v: 1, t: 'unknown' };
  }
}

/** Every media id a body references (for cache purge / best-effort blob deletion). */
export function mediaIdsOf(b: MessageBody | null): string[] {
  if (!b) return [];
  if (b.t === 'photo') return [b.mediaId, ...(b.more ?? []).map((m) => m.mediaId)];
  if (b.t === 'file' || b.t === 'voice') return [b.mediaId];
  return [];
}

/** Short text for chat-list previews and notifications. */
export function previewOf(b: MessageBody | null): string {
  if (!b) return '';
  switch (b.t) {
    case 'text':
      return b.text.length > 140 ? b.text.slice(0, 140) : b.text;
    case 'photo':
      return b.caption ? b.caption.slice(0, 140) : ''; // no caption: the UI shows the localized "Photo" label
    case 'file':
    case 'xfer':
      return b.name;
    case 'voice':
      return `${Math.floor(b.duration / 60)}:${String(Math.floor(b.duration % 60)).padStart(2, '0')}`; // duration only: the UI adds the localized label
    default:
      return '';
  }
}
