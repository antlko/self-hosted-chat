import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface Fake {
  released: boolean;
  release(): Promise<void>;
}
let sentinels: Fake[] = [];
let answers: ((s: Fake) => void)[] = [];
let keepAwake: (on: boolean) => void;

beforeEach(async () => {
  sentinels = [];
  answers = [];
  Object.defineProperty(navigator, 'wakeLock', {
    configurable: true,
    value: {
      request: () =>
        new Promise<Fake>((res) => {
          const s: Fake = { released: false, release: async () => void (s.released = true) };
          sentinels.push(s);
          answers.push(res);
        }),
    },
  });
  vi.resetModules();
  ({ keepAwake } = await import('./wakelock'));
});
afterEach(() => {
  Reflect.deleteProperty(navigator, 'wakeLock');
});

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('screen wake lock', () => {
  it('repeated keepAwake(true) while the request is pending asks once (a lost sentinel would keep the screen on after the call)', async () => {
    keepAwake(true);
    keepAwake(true);
    keepAwake(true);
    await flush();
    expect(sentinels).toHaveLength(1);
    answers[0]!(sentinels[0]!);
    await flush();
    keepAwake(false);
    await flush();
    expect(sentinels.every((s) => s.released)).toBe(true);
  });
  it('the call ends before the browser answers: the late sentinel is released at once', async () => {
    keepAwake(true);
    await flush();
    keepAwake(false);
    answers[0]!(sentinels[0]!);
    await flush();
    expect(sentinels[0]!.released).toBe(true);
  });
});
