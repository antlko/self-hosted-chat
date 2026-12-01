import { lang } from '../../i18n';

/** Strings of the QR move, kept with the feature (they load with its lazy chunk; the shared dictionaries stay untouched). Short, plain wording. */
const S = {
  en: {
    titleOld: 'Move to another device',
    titleNew: 'Move from another phone',
    what: 'Chats, contacts, verifications and your profile move. Message history stays on this phone and is erased with it.',
    whatNew: 'Chats, contacts, verifications and your profile will move here. Message history stays on the old phone.',
    checks: 'Before you start',
    chkOnline: 'Connected to the server',
    chkSynced: 'All messages received',
    chkOutbox: 'Nothing waiting to be sent',
    fixOffline: 'Connect to the internet and try again.',
    fixSyncing: 'Wait until the messages finish loading, then try again.',
    fixOutbox: 'Some messages are not sent yet. Wait until they are sent, then try again.',
    recheck: 'Check again',
    lockAsk: 'Enter your PIN or passphrase to continue.',
    lockWrong: 'Wrong PIN or passphrase.',
    lockWait: 'Too many wrong attempts. Try again later.',
    warnTitle: 'Only scan the code on YOUR new phone',
    warn: 'Anyone who scans this QR code takes over your account. Only scan the code shown by YOUR new phone.',
    cont: 'Continue',
    cancel: 'Cancel',
    back: 'Back',
    close: 'Close',
    scan: 'Scan the QR code',
    scanNote: 'Scan it here in the app. The camera app of the phone does not work for this.',
    scanNot: 'This is not the code of a new phone',
    pasteLabel: 'Or paste the link',
    pasteUse: 'Use the link',
    cmpTitle: 'Compare the codes',
    cmpBody: 'Check that the same code is shown on both phones. If not, press "The codes differ".',
    match: 'The codes match',
    differ: 'The codes differ',
    waitOther: 'Waiting for the other phone…',
    working: 'Moving…',
    movedOld: 'Moved. This phone is being erased',
    stepsNew: 'On your old phone open Settings, choose "Move to another device" and scan this code.',
    expires: 'Expires in {time}',
    finishing: 'Almost done…',
    asTitle: 'Continue as {name}?',
    asTitleNoName: 'Join your account?',
    asBody: 'This phone becomes your account. Fingerprint of this phone: {fp}',
    asPartial: 'The chat data could not be read. Your account works here, and chats arrive from the server without their earlier data.',
    asGo: 'Continue',
    asNo: 'Cancel and erase',
    partialToast: 'Your account works here. Some earlier data could not be moved.',
    eExpired: 'The request expired or was cancelled on the other phone. Start again.',
    eActive: 'An earlier request is still open. Wait a few minutes and try again.',
    eBusy: 'Another request is open. Cancel it on the new phone and try again.',
    eTooLarge: 'There is too much data to move.',
    eOffline: 'No connection. Check the internet and try again.',
    eThrottled: 'Too many attempts. Try again later.',
    eRefused: 'The move was refused. Nothing was changed.',
    eCancelled: 'Cancelled. Nothing was changed.',
    eBadQr: 'This is not the code of a new phone. Open "Move from another phone" on the new phone.',
    eNotReady: 'This phone is not ready to move.',
    eRestore: 'Finish the restore first, then try again.',
    eFailed: 'Something went wrong. Nothing was changed on this phone.',
    eFailedNew: 'Something went wrong. Try again.',
    again: 'Try again',
    qr: 'QR code to scan with your old phone',
  },
  ru: {
    titleOld: 'Перенести на другое устройство',
    titleNew: 'Перенести с другого телефона',
    what: 'Чаты, контакты, проверки и ваш профиль переносятся. История сообщений остаётся на этом телефоне и стирается вместе с ним.',
    whatNew: 'Чаты, контакты, проверки и ваш профиль переедут сюда. История сообщений останется на старом телефоне.',
    checks: 'Перед началом',
    chkOnline: 'Есть связь с сервером',
    chkSynced: 'Все сообщения получены',
    chkOutbox: 'Нет неотправленных сообщений',
    fixOffline: 'Подключитесь к интернету и повторите.',
    fixSyncing: 'Дождитесь загрузки сообщений и повторите.',
    fixOutbox: 'Часть сообщений ещё не отправлена. Дождитесь отправки и повторите.',
    recheck: 'Проверить снова',
    lockAsk: 'Введите PIN-код или пароль, чтобы продолжить.',
    lockWrong: 'Неверный PIN-код или пароль.',
    lockWait: 'Слишком много неверных попыток. Попробуйте позже.',
    warnTitle: 'Сканируйте только код на ВАШЕМ новом телефоне',
    warn: 'Любой, кто отсканирует этот QR-код, получит ваш аккаунт. Сканируйте только код, который показывает ВАШ новый телефон.',
    cont: 'Продолжить',
    cancel: 'Отмена',
    back: 'Назад',
    close: 'Закрыть',
    scan: 'Сканировать QR-код',
    scanNote: 'Сканируйте здесь, в приложении. Камера телефона для этого не подходит.',
    scanNot: 'Это не код нового телефона',
    pasteLabel: 'Или вставьте ссылку',
    pasteUse: 'Использовать ссылку',
    cmpTitle: 'Сравните коды',
    cmpBody: 'Проверьте, что на обоих телефонах показан одинаковый код. Если нет, нажмите «Коды разные».',
    match: 'Коды совпадают',
    differ: 'Коды разные',
    waitOther: 'Ждём второй телефон…',
    working: 'Переносим…',
    movedOld: 'Перенесено. Этот телефон стирается',
    stepsNew: 'На старом телефоне откройте «Настройки», выберите «Перенести на другое устройство» и отсканируйте этот код.',
    expires: 'Действует ещё {time}',
    finishing: 'Почти готово…',
    asTitle: 'Продолжить как {name}?',
    asTitleNoName: 'Войти в ваш аккаунт?',
    asBody: 'Этот телефон станет вашим аккаунтом. Отпечаток этого телефона: {fp}',
    asPartial: 'Данные чатов прочитать не удалось. Аккаунт здесь работает, чаты придут с сервера без прежних данных.',
    asGo: 'Продолжить',
    asNo: 'Отменить и стереть',
    partialToast: 'Аккаунт здесь работает. Часть прежних данных перенести не удалось.',
    eExpired: 'Запрос истёк или отменён на другом телефоне. Начните заново.',
    eActive: 'Прежний запрос ещё открыт. Подождите несколько минут и повторите.',
    eBusy: 'Открыт другой запрос. Отмените его на новом телефоне и повторите.',
    eTooLarge: 'Слишком много данных для переноса.',
    eOffline: 'Нет связи. Проверьте интернет и повторите.',
    eThrottled: 'Слишком много попыток. Повторите позже.',
    eRefused: 'Перенос отклонён. Ничего не изменилось.',
    eCancelled: 'Отменено. Ничего не изменилось.',
    eBadQr: 'Это не код нового телефона. На новом телефоне откройте «Перенести с другого телефона».',
    eNotReady: 'Этот телефон не готов к переносу.',
    eRestore: 'Сначала завершите восстановление, затем повторите.',
    eFailed: 'Что-то пошло не так. На этом телефоне ничего не изменилось.',
    eFailedNew: 'Что-то пошло не так. Попробуйте ещё раз.',
    again: 'Повторить',
    qr: 'QR-код для сканирования старым телефоном',
  },
  uk: {
    titleOld: 'Перенести на інший пристрій',
    titleNew: 'Перенести з іншого телефона',
    what: 'Чати, контакти, перевірки та ваш профіль переносяться. Історія повідомлень залишається на цьому телефоні й стирається разом з ним.',
    whatNew: 'Чати, контакти, перевірки та ваш профіль переїдуть сюди. Історія повідомлень залишиться на старому телефоні.',
    checks: 'Перед початком',
    chkOnline: 'Є зв’язок із сервером',
    chkSynced: 'Усі повідомлення отримано',
    chkOutbox: 'Немає непереданих повідомлень',
    fixOffline: 'Підключіться до інтернету та повторіть.',
    fixSyncing: 'Дочекайтеся завантаження повідомлень і повторіть.',
    fixOutbox: 'Частину повідомлень ще не надіслано. Дочекайтеся надсилання й повторіть.',
    recheck: 'Перевірити знову',
    lockAsk: 'Введіть PIN-код або пароль, щоб продовжити.',
    lockWrong: 'Невірний PIN-код або пароль.',
    lockWait: 'Забагато невдалих спроб. Спробуйте пізніше.',
    warnTitle: 'Скануйте лише код на ВАШОМУ новому телефоні',
    warn: 'Той, хто відскануює цей QR-код, отримає ваш акаунт. Скануйте лише код, який показує ВАШ новий телефон.',
    cont: 'Продовжити',
    cancel: 'Скасувати',
    back: 'Назад',
    close: 'Закрити',
    scan: 'Сканувати QR-код',
    scanNote: 'Скануйте тут, у застосунку. Камера телефона для цього не підходить.',
    scanNot: 'Це не код нового телефона',
    pasteLabel: 'Або вставте посилання',
    pasteUse: 'Використати посилання',
    cmpTitle: 'Порівняйте коди',
    cmpBody: 'Переконайтеся, що на обох телефонах показано однаковий код. Якщо ні, натисніть «Коди різні».',
    match: 'Коди збігаються',
    differ: 'Коди різні',
    waitOther: 'Чекаємо на другий телефон…',
    working: 'Переносимо…',
    movedOld: 'Перенесено. Цей телефон стирається',
    stepsNew: 'На старому телефоні відкрийте «Налаштування», виберіть «Перенести на інший пристрій» і відскануйте цей код.',
    expires: 'Діє ще {time}',
    finishing: 'Майже готово…',
    asTitle: 'Продовжити як {name}?',
    asTitleNoName: 'Увійти у ваш акаунт?',
    asBody: 'Цей телефон стане вашим акаунтом. Відбиток цього телефона: {fp}',
    asPartial: 'Дані чатів прочитати не вдалося. Акаунт тут працює, чати прийдуть із сервера без попередніх даних.',
    asGo: 'Продовжити',
    asNo: 'Скасувати й стерти',
    partialToast: 'Акаунт тут працює. Частину попередніх даних перенести не вдалося.',
    eExpired: 'Запит завершився або його скасовано на другому телефоні. Почніть знову.',
    eActive: 'Попередній запит ще відкритий. Зачекайте кілька хвилин і повторіть.',
    eBusy: 'Відкрито інший запит. Скасуйте його на новому телефоні та повторіть.',
    eTooLarge: 'Забагато даних для перенесення.',
    eOffline: 'Немає зв’язку. Перевірте інтернет і повторіть.',
    eThrottled: 'Забагато спроб. Повторіть пізніше.',
    eRefused: 'Перенесення відхилено. Нічого не змінилося.',
    eCancelled: 'Скасовано. Нічого не змінилося.',
    eBadQr: 'Це не код нового телефона. На новому телефоні відкрийте «Перенести з іншого телефона».',
    eNotReady: 'Цей телефон не готовий до перенесення.',
    eRestore: 'Спочатку завершіть відновлення, потім повторіть.',
    eFailed: 'Щось пішло не так. На цьому телефоні нічого не змінилося.',
    eFailedNew: 'Щось пішло не так. Спробуйте ще раз.',
    again: 'Повторити',
    qr: 'QR-код для сканування старим телефоном',
  },
} as const;

export type MvKey = keyof (typeof S)['en'];

export function mv(k: MvKey, params?: Record<string, string>): string {
  const s: string = S[lang.value][k] ?? S.en[k];
  return params ? s.replace(/\{(\w+)\}/g, (m, p: string) => params[p] ?? m) : s;
}

/** The message for a move failure reason. */
export function failureText(reason: string | undefined, side: 'old' | 'new'): string {
  switch (reason) {
    case 'expired':
      return mv('eExpired');
    case 'active':
      return mv('eActive');
    case 'busy':
      return mv('eBusy');
    case 'too-large':
      return mv('eTooLarge');
    case 'offline':
      return mv('eOffline');
    case 'throttled':
      return mv('eThrottled');
    case 'refused':
      return mv('eRefused');
    case 'cancelled':
      return mv('eCancelled');
    case 'bad-qr':
      return mv('eBadQr');
    case 'not-ready':
      return mv('eNotReady');
    case 'restore-pending':
      return mv('eRestore');
    default:
      return side === 'old' ? mv('eFailed') : mv('eFailedNew');
  }
}

/** Preference keys that travel with the move (the package accepts exactly these). */
export const MOVE_PREF_KEYS = ['lang', 'theme', 'calls.direct', 'calls.loud'] as const;
