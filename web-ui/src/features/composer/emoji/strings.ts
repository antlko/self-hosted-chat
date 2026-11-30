import { lang } from '../../../i18n';
import type { GroupId } from './en';

/** Picker texts (lazy chunk; the toggle button's label lives in EmojiButton). */
const S = {
  en: {
    search: 'Search emoji',
    list: 'Emoji',
    none: 'No emoji found',
    recent: 'Recent',
    smileys: 'Smileys',
    people: 'People and gestures',
    animals: 'Animals and nature',
    food: 'Food and drink',
    activities: 'Activities',
    travel: 'Travel and places',
    objects: 'Objects',
    symbols: 'Symbols',
    flags: 'Flags',
    results: 'Search results',
  },
  ru: {
    search: 'Поиск эмодзи',
    list: 'Эмодзи',
    none: 'Эмодзи не найдены',
    recent: 'Недавние',
    smileys: 'Смайлики',
    people: 'Люди и жесты',
    animals: 'Животные и природа',
    food: 'Еда и напитки',
    activities: 'Активности',
    travel: 'Путешествия',
    objects: 'Предметы',
    symbols: 'Символы',
    flags: 'Флаги',
    results: 'Результаты поиска',
  },
  uk: {
    search: 'Пошук емодзі',
    list: 'Емодзі',
    none: 'Емодзі не знайдено',
    recent: 'Нещодавні',
    smileys: 'Смайлики',
    people: 'Люди та жести',
    animals: 'Тварини та природа',
    food: 'Їжа та напої',
    activities: 'Активності',
    travel: 'Подорожі',
    objects: 'Предмети',
    symbols: 'Символи',
    flags: 'Прапори',
    results: 'Результати пошуку',
  },
} as const;
export type EmojiKey = keyof (typeof S)['en'];
export const es = (k: EmojiKey | GroupId): string => S[lang.value][k] ?? S.en[k];
