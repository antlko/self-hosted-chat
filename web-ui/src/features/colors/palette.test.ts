import { describe, expect, it } from 'vitest';
import { PALETTE, contrast, paletteById } from './palette';
import { ccStrings } from './strings';

const AA = 4.5;

describe('palette: curated colours for generated photos and the c-<id> profile background', () => {
  for (const p of PALETTE) {
    it(`${p.id}: white initials on both gradient stops are AA`, () => {
      for (const stop of p.avatar) expect(contrast('#ffffff', stop)).toBeGreaterThanOrEqual(AA);
    });
  }
  it('14 unique ids, a name in every language', () => {
    expect(new Set(PALETTE.map((p) => p.id)).size).toBe(PALETTE.length);
    expect(PALETTE.length).toBe(14);
    for (const l of ['en', 'ru', 'uk'] as const) for (const p of PALETTE) expect((ccStrings[l] as Record<string, string>)[p.id], `${l}.${p.id}`).toBeTruthy();
    expect(Object.keys(ccStrings.ru).sort()).toEqual(Object.keys(ccStrings.en).sort());
    expect(Object.keys(ccStrings.uk).sort()).toEqual(Object.keys(ccStrings.en).sort());
    expect(paletteById('nope')).toBeUndefined();
  });
  it('the per-chat colour and chat-list colour strings are gone', () => {
    for (const l of ['en', 'ru', 'uk'] as const) for (const k of ['chatTitle', 'chatHint', 'listTitle', 'listHint']) expect(Object.keys(ccStrings[l])).not.toContain(k);
  });
});
