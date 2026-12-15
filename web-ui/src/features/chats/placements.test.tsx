import { cleanup, render, screen } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ownProfile } from '../../app/profile';
import { chats, setEngineForTests } from '../../app/state';
import type { ChatSummary, Engine, MemberView } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { SafetyScreen } from '../messages/SafetyScreen';
import { ChatList } from './ChatList';
import { GroupInfo } from './GroupInfo';

let peerBg: string | undefined;
let ownBg: string | undefined;
const eng = {
  me: { userId: 'u1', deviceId: 'd', role: 'user', fingerprint: 'ab'.repeat(16) },
  getProfile: async () => ({ name: 'Me', bg: ownBg }),
  contactBackground: () => peerBg,
  getSafetyNumber: async () => ({ digits: '', qrPayload: '', trust: 'unverified', forPendingKey: false }),
  setOpenChat: () => undefined,
  subscribe: () => () => undefined,
};
const member = (id: string, o: Partial<MemberView> = {}): MemberView => ({ userId: id, deviceId: 'd', name: id, role: 'member', left: false, self: false, trust: 'verified', keyChanged: false, newMemberPending: false, ...o });
const chat = (kind: 'direct' | 'group'): ChatSummary => ({
  chatId: 'c', kind, state: 'active', name: 'Bob', title: 'Bob', role: 'admin', unread: 0, lastActivityTs: 1, lastMessage: null,
  members: [member('u1', { self: true, trust: 'self', role: 'admin' }), member('bob')], waitingForJoin: false, blockedBy: [], syncStalled: false, draft: '', archived: false,
});

beforeEach(() => {
  setDict(en, 'en');
  peerBg = undefined;
  ownBg = undefined;
  ownProfile.value = null;
  setEngineForTests(eng as unknown as Engine);
  chats.value = [];
});
afterEach(cleanup);

describe('profile hero placements (ADR-016)', () => {
  it('direct Info: the contact bg wraps the whole head block (avatar, name, last seen); no bg = neutral wrapper; a group never gets one', () => {
    chats.value = [chat('direct')];
    peerBg = 'pf-winter';
    const r = render(<GroupInfo chatId="c" />);
    const hero = r.container.querySelector('.ph-info[data-has-bg="1"]') as HTMLElement;
    expect(hero.dataset.bg).toBe('pf-winter');
    expect(hero.querySelector('.info-head h3')).not.toBeNull();
    expect(hero.querySelector('.info-head .avatar, .info-head [class*="avatar"]')).not.toBeNull();
    cleanup();
    peerBg = undefined;
    expect(render(<GroupInfo chatId="c" />).container.querySelector('.ph-info[data-has-bg="0"] > .ph-content > .info-head')).not.toBeNull();
    cleanup();
    peerBg = 'pf-winter';
    chats.value = [chat('group')];
    expect(render(<GroupInfo chatId="c" />).container.querySelector('.ph[data-has-bg="1"]')).toBeNull();
  });

  it('Safety screen: the contact bg wraps the head block', () => {
    chats.value = [chat('direct')];
    peerBg = 'pf-spring';
    const r = render(<SafetyScreen chatId="c" userId="bob" />);
    expect(r.container.querySelector('.ph-info[data-has-bg="1"][data-bg="pf-spring"] .info-head h3')).not.toBeNull();
  });

  it('chat list: the OWN bg (even when not shared) sits behind the bar, extras and tabs; none = layout-neutral', async () => {
    ownBg = 'pf-autumn';
    const r = render(<ChatList />);
    const hero = await vi_waitFor(() => r.container.querySelector('.ph-list[data-has-bg="1"]') as HTMLElement | null);
    expect(hero.dataset.bg).toBe('pf-autumn');
    expect(hero.querySelector('header.bar')).not.toBeNull();
    cleanup();
    ownBg = undefined;
    ownProfile.value = null;
    render(<ChatList />);
    expect(screen.getByRole('heading', { name: 'Chats' }).closest('.ph-list')?.getAttribute('data-has-bg')).toBe('0');
  });
});

async function vi_waitFor<T>(f: () => T | null): Promise<T> {
  for (let i = 0; i < 50; i++) {
    const v = f();
    if (v) return v;
    await new Promise((res) => setTimeout(res, 20));
  }
  throw new Error('timeout');
}
