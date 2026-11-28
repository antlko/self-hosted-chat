/** Playback fallback for browsers that cannot play webm/opus (iOS 16.4-18.3): demux + WASM Opus decode (lazy chunk) -> PCM. */
import { demuxWebmOpus } from './webm';

export interface Pcm {
  channels: Float32Array[];
  sampleRate: number;
  duration: number;
}

export const canFallback = (mime: string): boolean => /^audio\/(webm|ogg)/i.test(mime) && /opus/i.test(mime) && typeof WebAssembly !== 'undefined';

export async function decodeWebmOpus(blob: Blob): Promise<Pcm> {
  const track = demuxWebmOpus(new Uint8Array(await blob.arrayBuffer()));
  const { OpusDecoder } = await import('opus-decoder'); // ~68 KB gzip incl. WASM, lazy; MIT
  const dec = new OpusDecoder({ channels: track.channels, preSkip: track.preSkip });
  try {
    await dec.ready;
    const r = dec.decodeFrames(track.frames);
    return { channels: r.channelData, sampleRate: r.sampleRate, duration: r.samplesDecoded / r.sampleRate };
  } finally {
    dec.free();
  }
}
