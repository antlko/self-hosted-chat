// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { ManualEnv } from '../api/env';
import { MemoryStore } from '../store/memory';
import { Engine } from './engine';
import { FakeBackend } from './fake-backend.test-util';
import { decodeBody, encodeBody, previewOf, type PhotoBody } from './body';
import { sendMedia } from './media';

vi.setConfig({ testTimeout: 30_000 });

function leaks(v: unknown, marker: string, seen = new Set<unknown>()): boolean {
  if (typeof v === 'string') return v.includes(marker);
  if (v instanceof Uint8Array) return new TextDecoder('latin1').decode(v).includes(marker);
  if (!v || typeof v !== 'object' || seen.has(v)) return false;
  seen.add(v);
  if (v instanceof Map) return [...v].some(([k, x]) => leaks(k, marker, seen) || leaks(x, marker, seen));
  if (Array.isArray(v)) return v.some((x) => leaks(x, marker, seen));
  return Object.entries(v).some(([k, x]) => k.includes(marker) || leaks(x, marker, seen));
}
const b64 = (n: number, c = 'A') => c.repeat(n);
const common = { mediaId: '11111111-2222-4333-8444-555555555555', key: b64(43, 'K'), noncePrefix: b64(11, 'N'), ctSha256: b64(43, 'H'), mime: 'image/jpeg', size: 1234, thumb: 'MARKER-THUMB-9921' };
const photo = (over: Partial<PhotoBody> = {}): PhotoBody => ({ v: 1, t: 'photo', ...common, w: 800, h: 600, caption: 'MARKER-CAPTION-9921', ...over });

describe('media bodies', () => {
  it('round-trip photo (album), file, voice', () => {
    const p = photo({ more: [{ ...common, mediaId: '11111111-2222-4333-8444-555555555556', w: 10, h: 20, bg: 'a0b0c0' }] });
    expect(decodeBody(encodeBody(p))).toEqual(p);
    const f = { v: 1 as const, t: 'file' as const, ...common, mime: 'application/pdf', name: 'a b.pdf' };
    expect(decodeBody(encodeBody(f))).toEqual(f);
    const v = { v: 1 as const, t: 'voice' as const, ...common, mime: 'audio/webm;codecs=opus', duration: 3.2, waveform: Array.from({ length: 64 }, (_, i) => i) };
    expect(decodeBody(encodeBody(v))).toEqual(v);
    expect(previewOf(p)).toBe('MARKER-CAPTION-9921');
  });
  it('rejects hostile / malformed media bodies', () => {
    const bad: unknown[] = [
      { ...photo(), mediaId: '../../etc/passwd' },
      { ...photo(), key: 'short' },
      { ...photo(), size: -1 },
      { ...photo(), size: 2 ** 40 },
      { ...photo(), w: 0 },
      { ...photo(), thumb: 'x'.repeat(3001) },
      { ...photo(), thumb: '<script>' },
      { ...photo(), mime: 'a'.repeat(200) },
      { ...photo(), more: new Array(10).fill(photo()) },
      { ...photo(), bg: 'zzzzzz' },
      { v: 1, t: 'file', ...common, name: '' },
      { v: 1, t: 'voice', ...common, duration: -1, waveform: [] },
      { v: 1, t: 'voice', ...common, duration: 1, waveform: ['x'] },
    ];
    for (const b of bad) expect(decodeBody(new TextEncoder().encode(JSON.stringify(b))), JSON.stringify(b).slice(0, 80)).toBeNull();
  });
  it('a 10-photo album fits the body limit', () => {
    const more = Array.from({ length: 9 }, (_, i) => ({ ...common, mediaId: `11111111-2222-4333-8444-5555555555${10 + i}`, w: 1, h: 1, thumb: 'A'.repeat(2700) }));
    const p = photo({ thumb: 'A'.repeat(2700), more });
    expect(encodeBody(p).length).toBeLessThan(60_000);
  });
});

describe('sendMedia through the engine', () => {
  it('persists in the outbox (sealed at rest, new fields included) before sending, and reads back', async () => {
    const raw = new MemoryStore();
    const be = new FakeBackend();
    const e = await Engine.create({ store: raw, baseUrl: 'http://fake', origin: 'http://fake', fetch: be.fetch, webSocket: be.webSocket, env: new ManualEnv(), storage: null, allowUnlockedSingleTab: true, lockIterations: 1000, minIterations: 1000, ackDebounceMs: 5 });
    await e.onboard({ setupToken: 't', displayName: 'Ann' });
    const chatId = await e.createChat('group', 'g');
    // not started: nothing can be sent, so the outbox row is the only copy
    const id = await sendMedia(e, chatId, photo());
    const out = await e.loadLatest(chatId, 10);
    const m = out.messages.find((x) => x.clientMsgId === id)!;
    expect(m.kind).toBe('photo');
    expect((m.body as PhotoBody).key).toBe(common.key);
    // sealed: neither the media key, the thumb marker nor the caption appear in clear in any record
    for (const marker of [common.key, 'MARKER-THUMB-9921', 'MARKER-CAPTION-9921']) expect(leaks(raw.snapshot(), marker), marker).toBe(false);
    expect(leaks({ x: new TextEncoder().encode('..MARKER-CAPTION-9921..') }, 'MARKER-CAPTION-9921')).toBe(true); // scanner sanity
    await expect(sendMedia(e, chatId, { ...photo(), key: 'bad' })).rejects.toMatchObject({ code: 'BAD_ARGUMENT' });
    await e.stop();
  });
});
