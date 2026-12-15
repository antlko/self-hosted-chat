import { lang } from '../../i18n';

/** Strings of the profile / group info screen (action tiles, photo sheet), kept with the feature (shared dictionaries untouched). */
export const infoStrings = {
  en: {
    message: 'Message',
    call: 'Call',
    video: 'Video',
    background: 'Background',
    invites: 'Invite links',
    photo: 'Photo',
    actions: 'Quick actions',
    photoSheet: 'Group photo',
    photoMore: 'Photo, colour or remove',
    danger: 'Chat actions',
  },
  ru: {
    message: 'Написать',
    call: 'Звонок',
    video: 'Видео',
    background: 'Фон',
    invites: 'Ссылки',
    photo: 'Фото',
    actions: 'Быстрые действия',
    photoSheet: 'Фото группы',
    photoMore: 'Фото, цвет или удаление',
    danger: 'Действия с чатом',
  },
  uk: {
    message: 'Написати',
    call: 'Дзвінок',
    video: 'Відео',
    background: 'Тло',
    invites: 'Посилання',
    photo: 'Фото',
    actions: 'Швидкі дії',
    photoSheet: 'Фото групи',
    photoMore: 'Фото, колір або видалення',
    danger: 'Дії з чатом',
  },
} as const;
const S = infoStrings;

export type InfoKey = keyof (typeof S)['en'];
export const inf = (k: InfoKey): string => S[lang.value][k] ?? S.en[k];
