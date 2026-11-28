/** Minimal WebM (Matroska) demuxer for a single Opus audio track, as written by MediaRecorder. Pure. */
export interface OpusTrack {
  frames: Uint8Array[];
  channels: number;
  preSkip: number;
}

const ID = { segment: 0x18538067, tracks: 0x1654ae6b, entry: 0xae, codec: 0x86, priv: 0x63a2, number: 0xd7, audio: 0xe1, channels: 0x9f, cluster: 0x1f43b675, group: 0xa0, block: 0xa1, simple: 0xa3 };
const MASTERS = new Set([ID.segment, ID.tracks, ID.entry, ID.audio, ID.cluster, ID.group]);

function vint(b: Uint8Array, p: number, keepMarker: boolean): { v: number; len: number; unknown: boolean } | null {
  if (p >= b.length) return null;
  const first = b[p]!;
  let len = 1;
  while (len <= 8 && !(first & (0x80 >> (len - 1)))) len++;
  if (len > 8 || p + len > b.length) return null;
  let v = keepMarker ? first : first & (0xff >> len);
  let allOnes = (first & (0xff >> len)) === (0xff >> len);
  for (let i = 1; i < len; i++) {
    v = v * 256 + b[p + i]!;
    if (b[p + i] !== 0xff) allOnes = false;
  }
  return { v, len, unknown: !keepMarker && allOnes };
}

export function demuxWebmOpus(b: Uint8Array): OpusTrack {
  const out: OpusTrack = { frames: [], channels: 1, preSkip: 312 };
  let opusTrack = -1;
  let cur = { number: -1, codec: '', channels: 1, priv: undefined as Uint8Array | undefined };
  const finishEntry = () => {
    if (cur.codec === 'A_OPUS' && opusTrack < 0) {
      opusTrack = cur.number;
      out.channels = cur.channels;
      if (cur.priv && cur.priv.length >= 12 && String.fromCharCode(...cur.priv.subarray(0, 8)) === 'OpusHead') {
        out.channels = cur.priv[9]!;
        out.preSkip = cur.priv[10]! | (cur.priv[11]! << 8);
      }
    }
    cur = { number: -1, codec: '', channels: 1, priv: undefined };
  };
  const walk = (start: number, end: number): void => {
    let p = start;
    while (p < end) {
      const id = vint(b, p, true);
      if (!id) return;
      const sz = vint(b, p + id.len, false);
      if (!sz) return;
      const body = p + id.len + sz.len;
      const stop = sz.unknown ? end : Math.min(end, body + sz.v);
      if (MASTERS.has(id.v)) {
        walk(body, stop);
        if (id.v === ID.entry) finishEntry();
      } else if (id.v === ID.number) cur.number = b.subarray(body, stop).reduce((a, x) => a * 256 + x, 0);
      else if (id.v === ID.codec) cur.codec = String.fromCharCode(...b.subarray(body, stop));
      else if (id.v === ID.channels) cur.channels = b[body] ?? 1;
      else if (id.v === ID.priv) cur.priv = b.subarray(body, stop);
      else if (id.v === ID.simple || id.v === ID.block) {
        const tn = vint(b, body, false);
        if (tn && tn.v === opusTrack && !(b[body + tn.len + 2]! & 0x06)) out.frames.push(b.subarray(body + tn.len + 3, stop)); // no lacing
      }
      p = stop;
    }
  };
  walk(0, b.length);
  if (!out.frames.length) throw new Error('no opus frames');
  return out;
}
