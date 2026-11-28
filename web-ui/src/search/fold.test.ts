import { describe, expect, it } from 'vitest';
import { foldChar, foldText } from './tokenizer';

/**
 * Folding fixtures written as explicit literals (not derived from the tokenizer or from the implementation's own tables), so a
 * change in the fold map or in normalization shows up here. Decisions are documented in docs/SEARCH.md:
 *  - й folds to и (мой == мои), ё to е, ґ to г, є to е, і to и, ї to и (a Russian keyboard can type none of the Ukrainian letters);
 *  - Latin diacritics are stripped, ß -> ss, ł/ø/đ map to their base letters; emoji are untouched; apostrophes are not part of fold.
 */
const FIXTURES: [string, string, string][] = [
  // [what, input, expected]
  ['ё/е', 'ёлка', 'елка'],
  ['Ё/е upper', 'ЁЛКА', 'елка'],
  ['всё/все', 'Всё', 'все'],
  ['мой/мои', 'мой', 'мои'],
  ['МОЙ upper', 'МОЙ', 'мои'],
  ['uk і', 'Київ', 'киив'],
  ['uk ї', 'ЇЖАК', 'ижак'],
  ['uk є', 'Європа', 'европа'],
  ['uk ґ', 'ґанок', 'ганок'],
  ['uk full word', 'Україна', 'украина'],
  ['uppercase Cyrillic', 'ПРИВЕТ МИР', 'привет мир'],
  ['mixed Cyrillic case', 'ПрИвЕт', 'привет'],
  ['latin acute', 'Café', 'cafe'],
  ['latin umlaut', 'Müller', 'muller'],
  ['latin tilde', 'Señor', 'senor'],
  ['latin cedilla', 'Façade', 'facade'],
  ['latin double acute', 'Őrült', 'orult'],
  ['latin caron', 'Žluťoučký', 'zlutoucky'],
  ['latin ogonek/stroke', 'Łódź', 'lodz'],
  ['ß', 'Straße', 'strasse'],
  ['ø', 'Øresund', 'oresund'],
  ['ligature', 'ﬁnal', 'final'],
  ['full width', 'ＡＢＣ', 'abc'],
  ['digits kept', 'Room 42', 'room 42'],
  ['emoji untouched', '😀', '😀'],
  ['emoji in text', 'ок👍', 'ок👍'],
  ['precomposed vs decomposed é', 'é', 'e'],
  ['decomposed й', 'й', 'и'],
];

describe('folding fixtures', () => {
  for (const [what, input, expected] of FIXTURES) {
    it(what, () => {
      expect(foldText(input)).toBe(expected);
    });
  }
  it('foldChar: single code points', () => {
    const table: Record<string, string> = { Ё: 'е', ё: 'е', Й: 'и', й: 'и', Ї: 'и', ї: 'и', Є: 'е', є: 'е', Ґ: 'г', ґ: 'г', І: 'и', і: 'и', É: 'e', ß: 'ss', Я: 'я', '́': '' };
    for (const [c, f] of Object.entries(table)) expect(foldChar(c), c).toBe(f);
  });
  it('idempotent and case-insensitive on every fixture', () => {
    for (const [, input] of FIXTURES) {
      expect(foldText(foldText(input))).toBe(foldText(input));
      expect(foldText(input.toUpperCase())).toBe(foldText(input.toLowerCase()));
    }
  });
});
