import { lang } from '../../i18n';

/** Strings of the diagram blocks and of their Settings row, kept with the feature (shared dictionaries untouched). */
const S = {
  en: {
    row: 'Diagrams in articles',
    code: 'Code',
    both: 'Both',
    diagram: 'Diagram',
    alt: 'Diagram',
    preview: 'Diagram',
    loading: 'Drawing the diagram…',
    error: 'The diagram could not be drawn',
    big: 'The diagram is too large to draw',
    showSrc: 'Show source',
    hideSrc: 'Hide source',
  },
  ru: {
    row: 'Диаграммы в статьях',
    code: 'Код',
    both: 'Оба',
    diagram: 'Диаграмма',
    alt: 'Диаграмма',
    preview: 'Диаграмма',
    loading: 'Рисуем диаграмму…',
    error: 'Не удалось нарисовать диаграмму',
    big: 'Диаграмма слишком большая, чтобы её нарисовать',
    showSrc: 'Показать код',
    hideSrc: 'Скрыть код',
  },
  uk: {
    row: 'Діаграми в статтях',
    code: 'Код',
    both: 'Обидва',
    diagram: 'Діаграма',
    alt: 'Діаграма',
    preview: 'Діаграма',
    loading: 'Малюємо діаграму…',
    error: 'Не вдалося намалювати діаграму',
    big: 'Діаграма завелика, щоб її намалювати',
    showSrc: 'Показати код',
    hideSrc: 'Сховати код',
  },
} as const;

export type MmKey = keyof (typeof S)['en'];
export const mm = (k: MmKey): string => (S[lang.value as keyof typeof S] ?? S.en)[k] ?? S.en[k];
