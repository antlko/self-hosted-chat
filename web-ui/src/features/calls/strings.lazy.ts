import { lang } from '../../i18n';

/** Strings only the call screen needs. Kept apart from strings.ts because that file is part of the initial bundle (budget). */
const L = {
  en: { ringing: 'Ringing…', slow: 'Slow network, still trying…', tryingDirect: 'Trying a direct connection…',
    fallback: 'Direct connection fallback', fallbackHint: 'If the relay does not connect within about 12 seconds, try a direct connection. The other person will see your IP address.', fFallback: 'Direct fallback',
    diagTitle: 'Call diagnostics', diagIntro: 'The last calls of this session. Kept in memory only, never saved or sent; no addresses, names or ids.',
    diagEmpty: 'No calls in this session; data is kept in memory only and never sent.', diagCopy: 'Copy', diagCopied: 'Copied', diagCalls: 'Recent calls',
    outgoing: 'Outgoing', incoming: 'Incoming', audio: 'audio', video: 'video', running: 'in progress', never: 'never', na: 'unknown',
    fEnd: 'Ended', fRelay: 'Relay found after', fProto: 'Relay protocol', fRtt: 'Round trip', fMedia: 'First media after', fSent: 'Signals sent', fRecv: 'Signals received', fUrls: 'ICE servers', fStates: 'Connection steps', fResent: 'Resent',
    hint_no_relay: 'No TURN relay could be reached: open the TURN ports (3478, 5349) or use TLS on 443.',
    hint_dtls_stuck: 'The network path opened but the encrypted channel never finished. Often a firewall or a very lossy network.',
    hint_ice_failed: 'No working network path to the other phone was found. Try Wi-Fi or another network.',
    hint_timeout: 'The connection did not complete in 30 seconds.',
    hint_no_media: 'Connected, but no sound or video arrived.',
    hint_declined: 'The other person declined.', hint_busy: 'The other person was in another call.', hint_hangup: 'Ended normally.',
    hint_noanswer: 'Nobody answered in 45 seconds.', hint_missed: 'Not answered, or the caller gave up.', hint_failed: 'The connection was lost.',
    hint_denied: 'Microphone or camera permission was refused.', hint_unavailable: 'Calls are not available (no TURN server or not supported).', hint_glare: 'Both of you called at once; one call was dropped.', hint_other: 'Unknown reason.' },
  ru: { ringing: 'Звонит…', slow: 'Медленная сеть, всё ещё пробуем…', tryingDirect: 'Пробуем прямое соединение…',
    fallback: 'Запасное прямое соединение', fallbackHint: 'Если через релей соединиться не удалось примерно за 12 секунд, попробовать прямое соединение. Собеседник увидит ваш IP-адрес.', fFallback: 'Прямое соединение',
    diagTitle: 'Диагностика звонков', diagIntro: 'Последние звонки этой сессии. Хранятся только в памяти, не сохраняются и не отправляются; без адресов, имён и идентификаторов.',
    diagEmpty: 'В этой сессии звонков не было; данные хранятся только в памяти и никуда не отправляются.', diagCopy: 'Копировать', diagCopied: 'Скопировано', diagCalls: 'Последние звонки',
    outgoing: 'Исходящий', incoming: 'Входящий', audio: 'аудио', video: 'видео', running: 'идёт', never: 'никогда', na: 'неизвестно',
    fEnd: 'Завершён', fRelay: 'Релей найден через', fProto: 'Протокол релея', fRtt: 'Задержка (RTT)', fMedia: 'Первый звук/видео через', fSent: 'Сигналов отправлено', fRecv: 'Сигналов получено', fUrls: 'ICE-серверы', fStates: 'Этапы соединения', fResent: 'Повторы',
    hint_no_relay: 'TURN-релей недоступен: откройте порты TURN (3478, 5349) или используйте TLS на 443.',
    hint_dtls_stuck: 'Сетевой путь открылся, но шифрованный канал так и не установился. Часто это файрвол или очень плохая сеть.',
    hint_ice_failed: 'Рабочий сетевой путь до собеседника не найден. Попробуйте Wi-Fi или другую сеть.',
    hint_timeout: 'Соединение не установилось за 30 секунд.',
    hint_no_media: 'Соединились, но звук или видео не пошли.',
    hint_declined: 'Собеседник отклонил звонок.', hint_busy: 'Собеседник был в другом звонке.', hint_hangup: 'Завершён обычным образом.',
    hint_noanswer: 'Никто не ответил за 45 секунд.', hint_missed: 'Без ответа или звонящий сбросил.', hint_failed: 'Соединение потеряно.',
    hint_denied: 'Доступ к микрофону или камере не разрешён.', hint_unavailable: 'Звонки недоступны (нет TURN-сервера или не поддерживаются).', hint_glare: 'Вы позвонили друг другу одновременно; один звонок отброшен.', hint_other: 'Причина неизвестна.' },
  uk: { ringing: 'Дзвонить…', slow: 'Повільна мережа, ще пробуємо…', tryingDirect: 'Пробуємо пряме з’єднання…',
    fallback: 'Запасне пряме з’єднання', fallbackHint: 'Якщо через реле з’єднатися не вдалося приблизно за 12 секунд, спробувати пряме з’єднання. Співрозмовник побачить вашу IP-адресу.', fFallback: 'Пряме з’єднання',
    diagTitle: 'Діагностика дзвінків', diagIntro: 'Останні дзвінки цієї сесії. Зберігаються лише в пам’яті, не записуються й не надсилаються; без адрес, імен та ідентифікаторів.',
    diagEmpty: 'У цій сесії дзвінків не було; дані зберігаються лише в пам’яті й нікуди не надсилаються.', diagCopy: 'Копіювати', diagCopied: 'Скопійовано', diagCalls: 'Останні дзвінки',
    outgoing: 'Вихідний', incoming: 'Вхідний', audio: 'аудіо', video: 'відео', running: 'триває', never: 'ніколи', na: 'невідомо',
    fEnd: 'Завершено', fRelay: 'Реле знайдено через', fProto: 'Протокол реле', fRtt: 'Затримка (RTT)', fMedia: 'Перший звук/відео через', fSent: 'Сигналів надіслано', fRecv: 'Сигналів отримано', fUrls: 'ICE-сервери', fStates: 'Етапи з’єднання', fResent: 'Повтори',
    hint_no_relay: 'TURN-реле недоступне: відкрийте порти TURN (3478, 5349) або використайте TLS на 443.',
    hint_dtls_stuck: 'Мережевий шлях відкрився, але зашифрований канал так і не встановився. Часто це файрвол або дуже погана мережа.',
    hint_ice_failed: 'Робочого мережевого шляху до співрозмовника не знайдено. Спробуйте Wi-Fi або іншу мережу.',
    hint_timeout: 'З’єднання не встановилося за 30 секунд.',
    hint_no_media: 'З’єдналися, але звук чи відео не пішли.',
    hint_declined: 'Співрозмовник відхилив дзвінок.', hint_busy: 'Співрозмовник був в іншому дзвінку.', hint_hangup: 'Завершено звичайним чином.',
    hint_noanswer: 'Ніхто не відповів за 45 секунд.', hint_missed: 'Без відповіді або той, хто дзвонив, скинув.', hint_failed: 'З’єднання втрачено.',
    hint_denied: 'Доступ до мікрофона чи камери не надано.', hint_unavailable: 'Дзвінки недоступні (немає TURN-сервера або не підтримуються).', hint_glare: 'Ви зателефонували одне одному одночасно; один дзвінок скинуто.', hint_other: 'Причина невідома.' },
} as const;

export type LazyStr = keyof (typeof L)['en'];
export function ctl(key: LazyStr): string {
  return (L[lang.value] ?? L.en)[key] ?? L.en[key];
}
export const lazyStrings = L;
