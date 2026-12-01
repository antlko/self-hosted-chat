/** Notification content. The push payload carries only {"t":"m"|"c"}; all wording lives here (en/ru/uk). */
export type Lang = 'en' | 'ru' | 'uk';
export type Kind = 'm' | 'c';

const TEXT: Record<Lang, Record<Kind, string>> = {
  en: { m: 'New message', c: 'Incoming call' },
  ru: { m: 'Новое сообщение', c: 'Входящий звонок' },
  uk: { m: 'Нове повідомлення', c: 'Вхідний дзвінок' },
};

export function pickLang(stored: string | null | undefined, navLang: string | undefined): Lang {
  for (const c of [stored, navLang]) {
    const p = (c ?? '').toLowerCase().split('-')[0];
    if (p === 'en' || p === 'ru' || p === 'uk') return p;
  }
  return 'en';
}

/** Payload is untrusted: anything that is not exactly a call is a message. Never throws. */
export function parseKind(raw: string | null | undefined): Kind {
  try {
    const j = JSON.parse(raw ?? '') as { t?: unknown };
    return j && j.t === 'c' ? 'c' : 'm';
  } catch {
    return 'm';
  }
}

export interface NotifPlan {
  title: string;
  options: { tag: string; renotify: boolean; icon: string; badge: string; data: { t: Kind; at?: number }; requireInteraction: boolean; vibrate?: number[]; silent: false };
}

/** Same tag per kind: repeats replace each other instead of stacking. Messages never renotify (no repeated buzz); a call always does (a second call must ring again). */
export function plan(kind: Kind, lang: Lang): NotifPlan {
  return {
    title: TEXT[lang][kind],
    options: {
      tag: `chat-${kind}`,
      renotify: kind === 'c',
      icon: '/icons/icon-192.png',
      badge: '/icons/badge-96.png',
      data: { t: kind },
      requireInteraction: kind === 'c',
      ...(kind === 'c' ? { vibrate: [200, 100, 200, 100, 200] } : {}),
      silent: false,
    },
  };
}

/** Prefer focusing an existing window of this origin; otherwise open the app root. */
export function pickClient<T extends { url: string }>(clients: readonly T[], origin: string): T | undefined {
  return clients.find((c) => c.url.startsWith(origin));
}
