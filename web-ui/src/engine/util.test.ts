// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { decodeBody, encodeBody, previewOf } from './body';
import { Emitter, KeyedMutex, Mutex, Pacer, bytesToUuid, isUuid, newUuid, uuidToBytes } from './util';

describe('uuid helpers', () => {
  it('round trip and validation', () => {
    const id = newUuid();
    expect(isUuid(id)).toBe(true);
    expect(id[14]).toBe('4');
    expect(bytesToUuid(uuidToBytes(id))).toBe(id);
    expect(isUuid(id.toUpperCase())).toBe(false);
    expect(() => uuidToBytes('nope')).toThrow();
  });
});

describe('Mutex / KeyedMutex', () => {
  it('serialises tasks, survives errors, and does not leak keys', async () => {
    const order: number[] = [];
    const m = new Mutex();
    const p = [
      m.run(async () => {
        await new Promise((r) => setTimeout(r, 15));
        order.push(1);
      }),
      m.run(async () => {
        throw new Error('x');
      }),
      m.run(async () => void order.push(3)),
    ];
    await expect(p[1]).rejects.toThrow('x');
    await Promise.all([p[0], p[2]]);
    expect(order).toEqual([1, 3]);
    const km = new KeyedMutex();
    await Promise.all(['a', 'b', 'a'].map((k) => km.run(k, async () => undefined)));
    expect((km as unknown as { m: Map<string, unknown> }).m.size).toBe(0);
  });
});

describe('Emitter', () => {
  it('delivers, unsubscribes, and isolates listener errors', () => {
    const e = new Emitter<{ x: number }>();
    const got: number[] = [];
    const off = e.on('x', (n) => got.push(n));
    e.on('x', () => {
      throw new Error('boom');
    });
    const any: unknown[] = [];
    e.onAny((t, p) => any.push([t, p]));
    e.emit('x', 1);
    off();
    e.emit('x', 2);
    expect(got).toEqual([1]);
    expect(any).toEqual([['x', 1], ['x', 2]]);
  });
});

describe('Pacer', () => {
  it('allows the burst then rate-limits', async () => {
    vi.useFakeTimers();
    const p = new Pacer(10, 3);
    let done = 0;
    const run = (async () => {
      for (let i = 0; i < 6; i++) {
        await p.take();
        done++;
      }
    })();
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(3);
    await vi.advanceTimersByTimeAsync(100);
    expect(done).toBe(4);
    await vi.advanceTimersByTimeAsync(300);
    await run;
    expect(done).toBe(6);
    vi.useRealTimers();
  });
});

describe('message bodies', () => {
  it('round trips every kind this stage builds and tolerates unknown kinds', () => {
    const bodies = [
      { v: 1, t: 'text', text: 'héllo \u{1F600}' },
      { v: 1, t: 'meta', op: 'name', name: 'Team' },
      { v: 1, t: 'profile', name: 'Ann' },
      { v: 1, t: 'member_add', userId: 'u', deviceId: 'd', fp: 'ab'.repeat(32) },
      { v: 1, t: 'call', callId: 'c', callKey: 'k', video: true },
    ] as const;
    for (const b of bodies) expect(decodeBody(encodeBody(b))).toMatchObject(b);
    expect(decodeBody(new TextEncoder().encode('{"v":1,"t":"future"}'))).toEqual({ v: 1, t: 'unknown' });
    expect(decodeBody(new TextEncoder().encode('{"v":2,"t":"text","text":"x"}'))).toBeNull();
    expect(decodeBody(new TextEncoder().encode('not json'))).toBeNull();
    expect(decodeBody(new TextEncoder().encode('{"v":1,"t":"member_add","userId":"u","deviceId":"d","fp":"zz"}'))).toBeNull();
    expect(previewOf({ v: 1, t: 'text', text: 'x'.repeat(500) }).length).toBe(140);
    const att = { mediaId: '11111111-1111-4111-8111-111111111111', key: 'k', noncePrefix: 'n', ctSha256: 'h', mime: 'image/jpeg', size: 1 };
    expect(previewOf({ v: 1, t: 'photo', ...att } as never)).toBe(''); // the UI shows the localized label
    expect(previewOf({ v: 1, t: 'voice', ...att, duration: 65, waveform: [] } as never)).toBe('1:05');
  });
});
