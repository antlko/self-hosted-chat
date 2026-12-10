import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_LIMITS, classify, fmtLimit, mediaLimits, refreshLimits, resetLimits, ttlHours, uploadErrorKey } from './limits';

const reply = (body: unknown, status = 200) => async () => new Response(JSON.stringify(body), { status });
beforeEach(() => resetLimits());

describe('media limits', () => {
  it('defaults are the product numbers: 100 MB / 5 GB / 20 GB a day / 24 h', () => {
    expect(DEFAULT_LIMITS.smallMax).toBe(100 * 1024 * 1024);
    expect(DEFAULT_LIMITS.bigMax).toBe(5 * 1024 ** 3);
    expect(DEFAULT_LIMITS.bigDaily).toBe(20 * 1024 ** 3);
    expect(ttlHours()).toBe(24);
  });

  it('classifies by size', () => {
    expect(classify(1)).toBe('small');
    expect(classify(100 * 1024 * 1024)).toBe('small');
    expect(classify(100 * 1024 * 1024 + 1)).toBe('big');
    expect(classify(5 * 1024 ** 3)).toBe('big');
    expect(classify(5 * 1024 ** 3 + 1)).toBe('toobig');
  });

  it('reads the server numbers; garbage keeps the defaults; failures never throw', async () => {
    await refreshLimits(reply({ smallMaxBytes: 1048576, bigMaxBytes: 8388608, bigDailyBytes: 12582912, bigUsedBytes: 5, bigTtlSeconds: 7200, segmentMax: 8388608 }));
    expect(mediaLimits.value).toMatchObject({ smallMax: 1048576, bigMax: 8388608, bigDaily: 12582912, bigUsed: 5, ttl: 7200 });
    expect(ttlHours()).toBe(2);
    resetLimits();
    await refreshLimits(reply({ smallMaxBytes: 'x', bigMaxBytes: -1 }));
    expect(mediaLimits.value).toEqual(DEFAULT_LIMITS);
    resetLimits();
    await refreshLimits(reply({}, 500));
    await refreshLimits(async () => {
      throw new TypeError('offline');
    });
    expect(mediaLimits.value).toEqual(DEFAULT_LIMITS);
  });

  it('a fresh answer is not asked for again within 30 s', async () => {
    let n = 0;
    const f = async () => (n++, new Response(JSON.stringify({ smallMaxBytes: 5 })));
    const t = 1000;
    await refreshLimits(f, () => t);
    await refreshLimits(f, () => t + 10_000);
    expect(n).toBe(1);
    await refreshLimits(f, () => t + 40_000);
    expect(n).toBe(2);
  });

  it('labels and error sentences', () => {
    expect(fmtLimit(5 * 1024 ** 3)).toBe('5 GB');
    expect(fmtLimit(512 * 1024 ** 2)).toBe('512 MB');
    expect(uploadErrorKey('daily')).toBe('media.errDaily');
    expect(uploadErrorKey('network')).toBeNull();
  });
});
