/** Plaintext message JSON (docs/ARCHITECTURE.md section 2): `{v:1,t:...}` padded and sealed by the crypto layer. */
import { dec, enc } from './text';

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
export interface PhotoBody extends PhotoItem {
  v: 1;
  t: 'photo';
  caption?: string;
  /** Album: up to 9 more photos after this one (docs/MEDIA.md). */
  more?: PhotoItem[];
}
export interface FileBody extends MediaCommon {
  v: 1;
  t: 'file';
  name: string;
}
export interface VoiceBody extends MediaCommon {
  v: 1;
  t: 'voice';
  duration: number;
  waveform: number[];
}

export interface TextBody {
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
  avatar?: string;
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
}
/** "Delete for everyone": asks every member to replace the listed messages (clientMsgIds) of THIS chat by a tombstone. Honoured only from the original sender. */
export interface DeleteBody {
  v: 1;
  t: 'delete';
  ids: string[];
}
export const MAX_DELETE_IDS = 50;
export interface UnknownBody {
  v: 1;
  t: 'unknown';
}

export type MessageBody = TextBody | MetaBody | ProfileBody | MemberAddBody | CallBody | PhotoBody | FileBody | VoiceBody | DeleteBody | UnknownBody;
export type MessageKind = MessageBody['t'];

/** Kinds that count for unread badges and last-message previews. */
export const PREVIEWABLE: ReadonlySet<MessageKind> = new Set<MessageKind>(['text', 'photo', 'file', 'voice', 'call']);

/** Kinds a user can delete (text and attachments). Calls, meta, profile, member_add, delete are protocol/system messages. */
export const DELETABLE: ReadonlySet<MessageKind> = new Set<MessageKind>(['text', 'photo', 'file', 'voice']);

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
  const out: PhotoBody = { v: 1, t: 'photo', ...first };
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
  return { v: 1, t: 'file', ...c, name: o.name };
}

function decodeVoice(o: Record<string, unknown>): VoiceBody | null {
  const c = decodeCommon(o);
  if (!c || typeof o.duration !== 'number' || !(o.duration >= 0 && o.duration <= 3600)) return null;
  if (!Array.isArray(o.waveform) || o.waveform.length > 128 || !o.waveform.every((x) => isInt(x, 0, 255))) return null;
  return { v: 1, t: 'voice', ...c, duration: o.duration, waveform: o.waveform as number[] };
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
      return isStr(o.text) ? { v: 1, t: 'text', text: o.text } : null;
    case 'meta':
      return o.op === 'name' && isStr(o.name) && o.name.length <= 200 ? { v: 1, t: 'meta', op: 'name', name: o.name } : null;
    case 'profile':
      return isStr(o.name) && o.name.length <= 200 ? { v: 1, t: 'profile', name: o.name, avatar: isStr(o.avatar) ? o.avatar : undefined } : null;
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
      return isStr(o.callId) && isStr(o.callKey) && typeof o.video === 'boolean' ? { v: 1, t: 'call', callId: o.callId, callKey: o.callKey, video: o.video } : null;
    case 'delete': {
      const ids = o.ids;
      if (!Array.isArray(ids) || ids.length < 1 || ids.length > MAX_DELETE_IDS) return { v: 1, t: 'unknown' };
      if (!ids.every((x) => isStr(x) && UUID_RE.test(x))) return { v: 1, t: 'unknown' };
      return { v: 1, t: 'delete', ids: [...new Set(ids as string[])] };
    }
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
      return b.name;
    case 'voice':
      return `${Math.floor(b.duration / 60)}:${String(Math.floor(b.duration % 60)).padStart(2, '0')}`; // duration only: the UI adds the localized label
    default:
      return '';
  }
}
