// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { canFallback, decodeWebmOpus } from './opusFallback';
import { PcmAudio } from './pcmaudio';
import { Player } from './player';
import { demuxWebmOpus } from './webm';

// 2 s, 440 Hz, mono, 24 kbps libopus in webm (made with ffmpeg, like MediaRecorder output)
const fixture = new Uint8Array(readFileSync(join(import.meta.dirname, 'fixtures', 'tone.webm')));

describe('webm/opus fallback decoder (real fixture)', () => {
  it('demuxes the Opus track', () => {
    const t = demuxWebmOpus(fixture);
    expect(t.channels).toBe(1);
    expect(t.frames.length).toBeGreaterThan(50);
    expect(() => demuxWebmOpus(new Uint8Array([1, 2, 3]))).toThrow();
  });
  it('decodes to PCM of the right duration with real audio (not silence)', async () => {
    const pcm = await decodeWebmOpus(new Blob([fixture]));
    expect(pcm.sampleRate).toBe(48000);
    expect(pcm.channels).toHaveLength(1);
    expect(pcm.duration).toBeGreaterThan(1.9);
    expect(pcm.duration).toBeLessThan(2.1);
    const d = pcm.channels[0]!;
    let peak = 0;
    for (let i = 0; i < d.length; i++) peak = Math.max(peak, Math.abs(d[i]!));
    expect(peak).toBeGreaterThan(0.1);
    // dominant frequency ~440 Hz: zero crossings of the steady part
    let z = 0;
    for (let i = 24000; i < 72000; i++) if (d[i - 1]! < 0 && d[i]! >= 0) z++;
    expect(z / 1).toBeGreaterThan(400 * 0.95);
    expect(z).toBeLessThan(440 * 1.05);
  });
  it('only webm/ogg opus is a fallback candidate', () => {
    expect(canFallback('audio/webm;codecs=opus')).toBe(true);
    expect(canFallback('audio/mp4')).toBe(false);
  });
});

class FakeCtx {
  currentTime = 0;
  destination = {};
  started: { offset: number }[] = [];
  nodes: { onended: (() => void) | null }[] = [];
  createBuffer() {
    return { copyToChannel() {}, duration: 0 };
  }
  createBufferSource() {
    const n = { buffer: null as unknown, playbackRate: { value: 1 }, connect() {}, start: (_w: number, o: number) => this.started.push({ offset: o }), stop() {}, onended: null as (() => void) | null };
    this.nodes.push(n);
    return n;
  }
  async resume() {}
}

describe('PcmAudio + Player (WebAudio fallback)', () => {
  const pcm = { channels: [new Float32Array(480)], sampleRate: 48000, duration: 10 };
  it('plays, pauses at the right position, seeks and changes speed', async () => {
    const ctx = new FakeCtx();
    const a = new PcmAudio(ctx, pcm);
    await a.play();
    expect(a.paused).toBe(false);
    ctx.currentTime = 2;
    expect(a.currentTime).toBeCloseTo(2);
    a.playbackRate = 2;
    ctx.currentTime = 3; // 1 s at 2x
    expect(a.currentTime).toBeCloseTo(4);
    a.pause();
    expect(a.currentTime).toBeCloseTo(4);
    a.currentTime = 7;
    await a.play();
    expect(ctx.started.at(-1)!.offset).toBe(7);
  });
  it('ended resets and emits; Player drives it like an <audio>', async () => {
    const ctx = new FakeCtx();
    const a = new PcmAudio(ctx, pcm);
    const p = new Player(() => a, { request: () => 1, cancel: () => undefined });
    await p.playAlt('v1', a, 10);
    expect(p.state.value).toMatchObject({ id: 'v1', playing: true, dur: 10 });
    expect(p.isAlt()).toBe(true);
    p.pause();
    expect(p.state.value.playing).toBe(false);
    await p.toggle('v1', '', 10);
    expect(p.state.value.playing).toBe(true);
    p.cycleRate();
    expect(a.playbackRate).toBe(1.5);
    ctx.nodes.at(-1)!.onended!();
    expect(p.state.value).toMatchObject({ playing: false, pos: 0 });
  });
});
