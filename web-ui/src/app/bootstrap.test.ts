import { beforeEach, describe, expect, it, vi } from 'vitest';

const eng = vi.hoisted(() => ({ state: 'unregistered' as string }));
vi.mock('../engine', () => ({
  openIdbStore: async () => ({}),
  Engine: {
    create: async () => ({
      get sessionState() {
        return eng.state;
      },
      tabState: 'active',
      accountGone: null,
      appLockEnabled: false,
      subscribe: () => () => undefined,
      listChats: () => [],
      getChatFolders: () => ({ pins: [], folders: [] }),
      start: async () => undefined,
    }),
  },
}));

import { setDict } from '../i18n';
import en from '../i18n/en.json';
import { bootstrap, entry } from './state';
import { toasts } from './toast';

beforeEach(() => {
  setDict(en, 'en');
  eng.state = 'unregistered';
  toasts.value = [];
  entry.value = { kind: 'none', value: '' };
});

describe('bootstrap: secret link fragments', () => {
  it.each([
    ['/r#TOKEN_abc-1', 'restore'],
    ['/j#invitecode', 'invite'],
    ['/setup#setuptoken', 'setup'],
  ])('%s is read once and removed from the address bar at once', async (url, kind) => {
    history.replaceState(null, '', url);
    await bootstrap();
    expect(location.hash).toBe('');
    expect(location.href).not.toMatch(/#/);
    expect(entry.value.kind).toBe(kind); // the value stays in memory for the onboarding screen
    expect(entry.value.value).not.toBe('');
  });

  it('a registered device opening /r#token drops the token everywhere and says the link is for a new device', async () => {
    eng.state = 'ready';
    history.replaceState(null, '', '/r#TOKEN_abc-1');
    await bootstrap();
    expect(location.pathname).toBe('/');
    expect(location.hash).toBe('');
    expect(entry.value).toEqual({ kind: 'none', value: '' });
    expect(toasts.value.map((x) => x.text)).toContain('This link is for a new device.');
  });
});
