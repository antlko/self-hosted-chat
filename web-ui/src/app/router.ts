import { signal } from '@preact/signals';

export const path = signal<string>(typeof location === 'undefined' ? '/' : location.pathname);

export type Route =
  | { name: 'home' }
  | { name: 'chat'; chatId: string }
  | { name: 'info'; chatId: string }
  | { name: 'invite'; chatId: string }
  | { name: 'invites'; chatId: string }
  | { name: 'background'; chatId: string }
  | { name: 'safety'; chatId: string; userId: string }
  | { name: 'new' }
  | { name: 'archive' }
  | { name: 'folders' }
  | { name: 'settings' }
  | { name: 'profilebg' }
  | { name: 'themes' }
  | { name: 'admin' };

export function parse(p: string): Route {
  const s = p.split('/').filter(Boolean);
  if (s[0] === 'c' && s[1]) {
    const chatId = decodeURIComponent(s[1]);
    if (s[2] === 'info') return { name: 'info', chatId };
    if (s[2] === 'invite') return { name: 'invite', chatId };
    if (s[2] === 'invites') return { name: 'invites', chatId };
    if (s[2] === 'background') return { name: 'background', chatId };
    if (s[2] === 'safety' && s[3]) return { name: 'safety', chatId, userId: decodeURIComponent(s[3]) };
    return { name: 'chat', chatId };
  }
  if (s[0] === 'new') return { name: 'new' };
  if (s[0] === 'archive') return { name: 'archive' };
  if (s[0] === 'folders') return { name: 'folders' };
  if (s[0] === 'settings' && s[1] === 'profile-background') return { name: 'profilebg' };
  if (s[0] === 'settings' && s[1] === 'themes') return { name: 'themes' };
  if (s[0] === 'settings' && s[1] === 'admin') return { name: 'admin' };
  if (s[0] === 'settings') return { name: 'settings' };
  return { name: 'home' };
}

export const chatPath = (id: string) => `/c/${encodeURIComponent(id)}`;

export function navigate(to: string, opts: { replace?: boolean } = {}): void {
  if (to === path.value) return;
  if (opts.replace) history.replaceState(history.state, '', to);
  else history.pushState({ depth: ((history.state as { depth?: number } | null)?.depth ?? 0) + 1 }, '', to);
  path.value = to;
}

/** Back one step if there is app history, else go to `fallback`. */
export function goBack(fallback: string): void {
  if (((history.state as { depth?: number } | null)?.depth ?? 0) > 0) history.back();
  else navigate(fallback, { replace: true });
}

export function initRouter(): void {
  window.addEventListener('popstate', () => {
    path.value = location.pathname;
  });
}
