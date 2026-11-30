import { lang } from '../../i18n';

/** Strings of the profile photo feature, kept with the feature (shared dictionaries untouched). */
export const photoStrings = {
  en: {
    change: 'Change photo',
    add: 'Add photo',
    remove: 'Remove photo',
    removed: 'Photo removed',
    saved: 'Photo updated',
    title: 'Profile photo',
    zoom: 'Zoom',
    hint: 'Drag the picture or use the arrow keys to move it.',
    preview: 'Photo preview',
    notImage: 'That file is not a picture we can use.',
    tooBig: 'That picture is too large. Please choose a smaller one.',
    failed: 'Could not save the photo. Please try again.',
    visible: 'Only people you chat with can see your photo.',
    loading: 'Loading...',
  },
  ru: {
    change: 'Изменить фото',
    add: 'Добавить фото',
    remove: 'Удалить фото',
    removed: 'Фото удалено',
    saved: 'Фото обновлено',
    title: 'Фото профиля',
    zoom: 'Масштаб',
    hint: 'Перетащите картинку или двигайте её стрелками.',
    preview: 'Предпросмотр фото',
    notImage: 'Этот файл не удалось использовать как картинку.',
    tooBig: 'Картинка слишком большая. Выберите поменьше.',
    failed: 'Не удалось сохранить фото. Попробуйте ещё раз.',
    visible: 'Ваше фото видят только те, с кем вы общаетесь.',
    loading: 'Загрузка...',
  },
  uk: {
    change: 'Змінити фото',
    add: 'Додати фото',
    remove: 'Видалити фото',
    removed: 'Фото видалено',
    saved: 'Фото оновлено',
    title: 'Фото профілю',
    zoom: 'Масштаб',
    hint: 'Перетягніть зображення або рухайте його стрілками.',
    preview: 'Попередній перегляд фото',
    notImage: 'Цей файл не вдалося використати як зображення.',
    tooBig: 'Зображення завелике. Виберіть менше.',
    failed: 'Не вдалося зберегти фото. Спробуйте ще раз.',
    visible: 'Ваше фото бачать лише ті, з ким ви спілкуєтесь.',
    loading: 'Завантаження...',
  },
} as const;
const S = photoStrings;

export type PhotoKey = keyof (typeof S)['en'];
export const ph = (k: PhotoKey): string => S[lang.value][k] ?? S.en[k];
