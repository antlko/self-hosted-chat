import { describe, expect, it } from 'vitest';
import { infoStrings } from './info.strings';

describe('call details strings', () => {
  it('en, ru and uk have the same keys and no empty text', () => {
    const keys = Object.keys(infoStrings.en).sort();
    expect(Object.keys(infoStrings.ru).sort()).toEqual(keys);
    expect(Object.keys(infoStrings.uk).sort()).toEqual(keys);
    for (const l of Object.values(infoStrings)) for (const v of Object.values(l)) expect(v.length).toBeGreaterThan(0);
  });
});
