import { lang } from '../../i18n';

/** Strings of the call details card (ADR-009). Lazy chunk only; the one initial string (the bubble's label) lives in strings.ts. */
const L = {
  en: {
    title: 'Call details', open: 'Call details', live: 'Updating while the call is on.', measuring: 'Measuring…',
    encYes: 'Encrypted between your devices', encYesSub: 'Audio and video are encrypted end to end; the relay cannot read them. This card does not check who the other person is: see Safety in the chat to verify.', cVerified: 'Contact verified', cUnverified: 'Contact not verified',
    encUnconfirmed: 'Encryption could not be confirmed', encUnconfirmedSub: 'The secure channel did not report a verified certificate. Do not rely on this call being private.',
    notConnected: 'This call did not connect', notConnectedSub: 'No sound or video was exchanged.',
    pathRelay: 'Through a relay server', pathDirect: 'Direct connection', ping: 'Ping', ms: 'ms', duration: 'Duration',
    q_excellent: 'Excellent', q_good: 'Good', q_fair: 'Fair', q_poor: 'Poor',
    tech: 'Technical details', tProto: 'Transport', tLocal: 'Your side', tRemote: 'Other side', tFallback: 'Direct fallback',
    tPing: 'Ping min / avg / max', tJitter: 'Jitter (max)', tLoss: 'Packet loss', tAudio: 'Audio codec', tVideo: 'Video codec',
    tIn: 'Bitrate in', tOut: 'Bitrate out', tRes: 'Video size', tDtls: 'Encryption', tSrtp: 'Media encryption', tPinned: 'Certificate matches the signed signalling',
    tSig: 'Signalling', sigVal: 'sealed and signed', tRestarts: 'Connection restarts', tConn: 'Time to connect', tMedia: 'Time to first media', tEnd: 'End reason',
    yes: 'yes', no: 'no', kbps: 'kbit/s', s: 's',
    local: 'Details are only kept on the device where the call happened.', none: 'No details are stored for this call.',
    unknown: 'unknown',
  },
  ru: {
    title: 'Сведения о звонке', open: 'Сведения о звонке', live: 'Обновляется, пока идёт звонок.', measuring: 'Измеряем…',
    encYes: 'Зашифровано между вашими устройствами', encYesSub: 'Звук и видео зашифрованы сквозным шифрованием; ретранслятор их прочитать не может. Эта карточка не проверяет, кто собеседник: для проверки откройте «Безопасность» в чате.', cVerified: 'Контакт подтверждён', cUnverified: 'Контакт не подтверждён',
    encUnconfirmed: 'Шифрование не удалось подтвердить', encUnconfirmedSub: 'Защищённый канал не сообщил о проверенном сертификате. Не рассчитывайте на приватность этого звонка.',
    notConnected: 'Звонок не соединился', notConnectedSub: 'Звук и видео не передавались.',
    pathRelay: 'Через сервер-ретранслятор', pathDirect: 'Прямое соединение', ping: 'Пинг', ms: 'мс', duration: 'Длительность',
    q_excellent: 'Отлично', q_good: 'Хорошо', q_fair: 'Средне', q_poor: 'Плохо',
    tech: 'Технические подробности', tProto: 'Транспорт', tLocal: 'Ваша сторона', tRemote: 'Сторона собеседника', tFallback: 'Запасное прямое соединение',
    tPing: 'Пинг мин / сред / макс', tJitter: 'Джиттер (макс)', tLoss: 'Потеря пакетов', tAudio: 'Аудиокодек', tVideo: 'Видеокодек',
    tIn: 'Скорость входящая', tOut: 'Скорость исходящая', tRes: 'Размер видео', tDtls: 'Шифрование', tSrtp: 'Шифрование медиа', tPinned: 'Сертификат совпадает с подписанной сигнализацией',
    tSig: 'Сигнализация', sigVal: 'зашифрована и подписана', tRestarts: 'Перезапуски соединения', tConn: 'Время соединения', tMedia: 'Время до первого звука/видео', tEnd: 'Причина завершения',
    yes: 'да', no: 'нет', kbps: 'кбит/с', s: 'с',
    local: 'Сведения хранятся только на устройстве, где состоялся звонок.', none: 'Для этого звонка сведений нет.',
    unknown: 'неизвестно',
  },
  uk: {
    title: 'Відомості про дзвінок', open: 'Відомості про дзвінок', live: 'Оновлюється, поки триває дзвінок.', measuring: 'Вимірюємо…',
    encYes: 'Зашифровано між вашими пристроями', encYesSub: 'Звук і відео зашифровані наскрізним шифруванням; реле їх прочитати не може. Ця картка не перевіряє, хто співрозмовник: для перевірки відкрийте «Безпека» в чаті.', cVerified: 'Контакт підтверджено', cUnverified: 'Контакт не підтверджено',
    encUnconfirmed: 'Шифрування не вдалося підтвердити', encUnconfirmedSub: 'Захищений канал не повідомив про перевірений сертифікат. Не розраховуйте на приватність цього дзвінка.',
    notConnected: 'Дзвінок не з’єднався', notConnectedSub: 'Звук і відео не передавалися.',
    pathRelay: 'Через сервер-ретранслятор', pathDirect: 'Пряме з’єднання', ping: 'Пінг', ms: 'мс', duration: 'Тривалість',
    q_excellent: 'Чудово', q_good: 'Добре', q_fair: 'Середньо', q_poor: 'Погано',
    tech: 'Технічні подробиці', tProto: 'Транспорт', tLocal: 'Ваша сторона', tRemote: 'Сторона співрозмовника', tFallback: 'Запасне пряме з’єднання',
    tPing: 'Пінг мін / серед / макс', tJitter: 'Джитер (макс)', tLoss: 'Втрата пакетів', tAudio: 'Аудіокодек', tVideo: 'Відеокодек',
    tIn: 'Швидкість вхідна', tOut: 'Швидкість вихідна', tRes: 'Розмір відео', tDtls: 'Шифрування', tSrtp: 'Шифрування медіа', tPinned: 'Сертифікат збігається з підписаною сигналізацією',
    tSig: 'Сигналізація', sigVal: 'зашифрована й підписана', tRestarts: 'Перезапуски з’єднання', tConn: 'Час з’єднання', tMedia: 'Час до першого звуку/відео', tEnd: 'Причина завершення',
    yes: 'так', no: 'ні', kbps: 'кбіт/с', s: 'с',
    local: 'Відомості зберігаються лише на пристрої, де відбувся дзвінок.', none: 'Для цього дзвінка відомостей немає.',
    unknown: 'невідомо',
  },
} as const;

export type InfoStr = keyof (typeof L)['en'];
export function ci(key: InfoStr): string {
  return (L[lang.value] ?? L.en)[key] ?? L.en[key];
}
export const infoStrings = L;
