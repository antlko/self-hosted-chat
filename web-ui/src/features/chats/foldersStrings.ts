import { lang } from '../../i18n';

/** Strings of pinned chats and chat folders, kept with the feature (shared dictionaries untouched). */
export const foldersStrings = {
  en: {
    pin: 'Pin to top',
    unpin: 'Unpin',
    pinned: 'Pinned',
    maxPins: 'You can pin up to 5 chats here',
    errFailed: 'Could not do that. Please try again.',
    tabAll: 'All',
    tabs: 'Chat folders',
    emptyTab: 'No chats in this folder yet.',
    // settings screen
    title: 'Chat folders',
    hint: 'Folders appear as tabs above the chat list. They exist on this device only.',
    open: 'Set up folders',
    none: 'No folders yet.',
    newName: 'New folder name',
    add: 'Add folder',
    addShort: 'Add', // the visible label (the field beside it says "folder"); `add` is the accessible name
    rename: 'Rename',
    save: 'Save',
    del: 'Delete',
    delConfirm: 'Delete this folder? Your chats stay as they are.',
    chooseChats: 'Choose chats',
    sumDirect: 'All direct chats',
    sumGroups: 'All groups',
    sumNone: 'No chats yet',
    pickTitle: 'Chats in this folder',
    pickEmpty: 'No chats to choose from.',
    up: 'Move up',
    down: 'Move down',
    tooMany: 'You can have up to 20 folders',
    nameBad: 'The name must be 1 to 30 characters',
    back: 'Back to folders',
    autoTitle: 'Include automatically',
    autoDirect: 'Direct chats (1:1)',
    autoGroups: 'Groups',
    autoHint: 'Chats you tick below are added on top of these.',
    pickExtra: 'Also include these chats',
    create: 'Create folder',
    delFolder: 'Delete folder',
    cancel: 'Cancel',
    nameLabel: 'Folder name',
    allHint: 'Every chat. Move it to where you want it.',
  },
  ru: {
    pin: 'Закрепить',
    unpin: 'Открепить',
    pinned: 'Закреплён',
    maxPins: 'Здесь можно закрепить не больше 5 чатов',
    errFailed: 'Не получилось. Попробуйте ещё раз.',
    tabAll: 'Все',
    tabs: 'Папки чатов',
    emptyTab: 'В этой папке пока нет чатов.',
    title: 'Папки чатов',
    hint: 'Папки показываются вкладками над списком чатов. Они есть только на этом устройстве.',
    open: 'Настроить папки',
    none: 'Папок пока нет.',
    newName: 'Название папки',
    add: 'Добавить папку',
    addShort: 'Добавить',
    rename: 'Переименовать',
    save: 'Сохранить',
    del: 'Удалить',
    delConfirm: 'Удалить эту папку? Сами чаты не изменятся.',
    chooseChats: 'Выбрать чаты',
    sumDirect: 'Все личные чаты',
    sumGroups: 'Все группы',
    sumNone: 'Чатов пока нет',
    pickTitle: 'Чаты в этой папке',
    pickEmpty: 'Нет чатов для выбора.',
    up: 'Выше',
    down: 'Ниже',
    tooMany: 'Папок может быть не больше 20',
    nameBad: 'Название: от 1 до 30 символов',
    back: 'К списку папок',
    autoTitle: 'Включать автоматически',
    autoDirect: 'Личные чаты (1:1)',
    autoGroups: 'Группы',
    autoHint: 'Чаты, отмеченные ниже, добавляются к этим.',
    pickExtra: 'Дополнительно включить чаты',
    create: 'Создать папку',
    delFolder: 'Удалить папку',
    cancel: 'Отмена',
    nameLabel: 'Название папки',
    allHint: 'Все чаты. Переместите вкладку, куда удобно.',
  },
  uk: {
    pin: 'Закріпити',
    unpin: 'Відкріпити',
    pinned: 'Закріплено',
    maxPins: 'Тут можна закріпити не більше 5 чатів',
    errFailed: 'Не вийшло. Спробуйте ще раз.',
    tabAll: 'Усі',
    tabs: 'Папки чатів',
    emptyTab: 'У цій папці ще немає чатів.',
    title: 'Папки чатів',
    hint: 'Папки показуються вкладками над списком чатів. Вони є лише на цьому пристрої.',
    open: 'Налаштувати папки',
    none: 'Папок ще немає.',
    newName: 'Назва папки',
    add: 'Додати папку',
    addShort: 'Додати',
    rename: 'Перейменувати',
    save: 'Зберегти',
    del: 'Видалити',
    delConfirm: 'Видалити цю папку? Самі чати не зміняться.',
    chooseChats: 'Вибрати чати',
    sumDirect: 'Усі особисті чати',
    sumGroups: 'Усі групи',
    sumNone: 'Чатів ще немає',
    pickTitle: 'Чати в цій папці',
    pickEmpty: 'Немає чатів для вибору.',
    up: 'Вище',
    down: 'Нижче',
    tooMany: 'Папок може бути не більше 20',
    nameBad: 'Назва: від 1 до 30 символів',
    back: 'До списку папок',
    autoTitle: 'Включати автоматично',
    autoDirect: 'Особисті чати (1:1)',
    autoGroups: 'Групи',
    autoHint: 'Чати, позначені нижче, додаються до цих.',
    pickExtra: 'Додатково включити чати',
    create: 'Створити папку',
    delFolder: 'Видалити папку',
    cancel: 'Скасувати',
    nameLabel: 'Назва папки',
    allHint: 'Усі чати. Перемістіть вкладку, куди зручно.',
  },
} as const;

const S = foldersStrings;
export type FoldersKey = keyof (typeof S)['en'];
export const fs = (k: FoldersKey, params?: Record<string, string | number>): string => {
  const s: string = S[lang.value][k] ?? S.en[k];
  return params ? s.replace(/\{(\w+)\}/g, (_, n: string) => String(params[n] ?? '')) : s;
};

const CHATS_N: Record<'en' | 'ru' | 'uk', Partial<Record<Intl.LDMLPluralRule, string>> & { other: string }> = {
  en: { one: '{n} chat', other: '{n} chats' },
  ru: { one: '{n} чат', few: '{n} чата', many: '{n} чатов', other: '{n} чата' },
  uk: { one: '{n} чат', few: '{n} чати', many: '{n} чатів', other: '{n} чату' },
};
/** "1 chat" / "2 чата" / "5 чатів": the plural form of a chat count in the UI language. */
export const chatsN = (n: number): string => {
  const l = lang.value;
  let cat: Intl.LDMLPluralRule = 'other';
  try {
    cat = new Intl.PluralRules(l).select(n);
  } catch {
    /* other */
  }
  return (CHATS_N[l][cat] ?? CHATS_N[l].other).replace('{n}', String(n));
};

/** What a folder includes, in words: "All direct chats + 2 chats", "3 chats", "No chats yet". `kindOf` knows the chats on this device. */
export const folderSummary = (f: { chatIds: readonly string[]; direct: boolean; groups: boolean }, kindOf: (id: string) => string | undefined): string => {
  const parts: string[] = [];
  if (f.direct) parts.push(fs('sumDirect'));
  if (f.groups) parts.push(fs('sumGroups'));
  const extra = f.chatIds.filter((id) => {
    const k = kindOf(id);
    return !((f.direct && k === 'direct') || (f.groups && k === 'group'));
  }).length;
  if (extra > 0) parts.push(chatsN(extra));
  return parts.length ? parts.join(' + ') : fs('sumNone');
};
