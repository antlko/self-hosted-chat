import { describe, expect, it } from 'vitest';
import { lazyStrings } from './strings.lazy';

describe('call screen strings (lazy)', () => {
  it('en, ru and uk have the same keys and no empty text', () => {
    const keys = Object.keys(lazyStrings.en).sort();
    expect(Object.keys(lazyStrings.ru).sort()).toEqual(keys);
    expect(Object.keys(lazyStrings.uk).sort()).toEqual(keys);
    for (const l of Object.values(lazyStrings)) for (const v of Object.values(l)) expect(v.length).toBeGreaterThan(3);
  });
});
