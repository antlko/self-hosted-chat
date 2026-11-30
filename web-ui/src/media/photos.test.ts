import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./image', async (orig) => ({ ...(await orig<typeof import('./image')>()), processPhoto: vi.fn(async () => ({ fromMainThread: true })) }));
vi.mock('./imageBackends', () => ({ canvasBackend: () => ({}) }));

class FakeWorker {
  static all: FakeWorker[] = [];
  terminated = false;
  posted: { id: number }[] = [];
  private ls = new Map<string, Set<(e: unknown) => void>>();
  constructor() {
    FakeWorker.all.push(this);
  }
  addEventListener(t: string, f: (e: unknown) => void): void {
    (this.ls.get(t) ?? this.ls.set(t, new Set()).get(t)!).add(f);
  }
  removeEventListener(t: string, f: (e: unknown) => void): void {
    this.ls.get(t)?.delete(f);
  }
  postMessage(m: { id: number }): void {
    this.posted.push(m);
  }
  terminate(): void {
    this.terminated = true;
  }
  emit(t: string, e: unknown): void {
    for (const f of [...(this.ls.get(t) ?? [])]) f(e);
  }
}

const RESULT = { fromWorker: true };
let processOne: typeof import('./photos').processOne;

beforeEach(async () => {
  vi.useFakeTimers();
  FakeWorker.all = [];
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('OffscreenCanvas', class {});
  vi.resetModules();
  ({ processOne } = await import('./photos'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('photo worker lifetime', () => {
  it('a job that takes longer than the idle timeout keeps its worker and still settles', async () => {
    const p = processOne(new Blob(['x']));
    const w = FakeWorker.all[0]!;
    await vi.advanceTimersByTimeAsync(25_000); // slower than the 20 s idle timer
    expect(w.terminated).toBe(false);
    w.emit('message', { data: { id: w.posted[0]!.id, ok: RESULT } });
    await expect(p).resolves.toEqual({ ok: true, result: RESULT });
    // idle again: the worker is released 20 s after the LAST job finished
    await vi.advanceTimersByTimeAsync(19_000);
    expect(w.terminated).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(w.terminated).toBe(true);
  });

  it('a worker crash settles every waiting job (main-thread fallback) instead of leaving them pending', async () => {
    const a = processOne(new Blob(['a']));
    const b = processOne(new Blob(['b']));
    const w = FakeWorker.all[0]!;
    expect(w.posted).toHaveLength(2);
    w.emit('error', {});
    await expect(a).resolves.toMatchObject({ ok: true, result: { fromMainThread: true } });
    await expect(b).resolves.toMatchObject({ ok: true, result: { fromMainThread: true } });
    expect(w.terminated).toBe(true);
  });

  it('a second job while the first is in flight does not re-arm the timer under it', async () => {
    const a = processOne(new Blob(['a']));
    const w = FakeWorker.all[0]!;
    await vi.advanceTimersByTimeAsync(15_000);
    const b = processOne(new Blob(['b']));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(w.terminated).toBe(false);
    w.emit('message', { data: { id: w.posted[0]!.id, ok: RESULT } });
    w.emit('message', { data: { id: w.posted[1]!.id, ok: RESULT } });
    await Promise.all([a, b]);
    expect(FakeWorker.all).toHaveLength(1);
  });

  it('a postMessage that throws settles the job, falls back to the main thread and lets the idle timer run', async () => {
    const orig = FakeWorker.prototype.postMessage;
    FakeWorker.prototype.postMessage = () => {
      throw new Error('DataCloneError');
    };
    try {
      const r = await processOne(new Blob(['x']));
      expect(r).toEqual({ ok: true, result: { fromMainThread: true } });
    } finally {
      FakeWorker.prototype.postMessage = orig;
    }
    const w = FakeWorker.all[0]!;
    expect(w.terminated).toBe(false);
    await vi.advanceTimersByTimeAsync(20_001);
    expect(w.terminated).toBe(true); // inflight was given back, so the idle timer was armed and fired
  });
});
