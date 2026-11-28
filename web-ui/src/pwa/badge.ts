/** Unread badge (Badging API) and "(3) Chat" title while the app is not visible. Cleared as soon as the app is visible again. */
export const totalUnread = (chats: readonly { unread: number }[]): number => chats.reduce((n, c) => n + (c.unread > 0 ? c.unread : 0), 0);

export const titleFor = (base: string, unread: number): string => (unread > 0 ? `(${unread > 99 ? '99+' : unread}) ${base}` : base);

type BadgeNav = { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };

export interface Attention {
  update(unread: number): void;
  visibilityChanged(): void;
}

/** Wires the badge and the title; `doc`/`nav` are injectable for tests. */
export function createAttention(doc: Pick<Document, 'visibilityState' | 'title'>, nav: BadgeNav, baseTitle = doc.title || 'Chat'): Attention {
  let unread = 0;
  const apply = (): void => {
    const hidden = doc.visibilityState === 'hidden';
    doc.title = hidden ? titleFor(baseTitle, unread) : baseTitle;
    const p = !hidden || unread === 0 ? nav.clearAppBadge?.() : nav.setAppBadge?.(unread);
    p?.catch(() => undefined);
  };
  return {
    update(n) {
      unread = n;
      apply();
    },
    visibilityChanged: apply,
  };
}
