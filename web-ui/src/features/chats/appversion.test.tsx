import { cleanup, render, screen } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chats, setEngineForTests } from '../../app/state';
import type { ChatSummary, Engine, MemberView } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import ru from '../../i18n/ru.json';
import uk from '../../i18n/uk.json';
import { GroupInfo } from './GroupInfo';
import { appVersionText } from './appVersion';

const eng = { me: { userId: 'u1' }, getProfile: async () => ({ name: 'Me' }), setOpenChat: () => undefined };
const member = (id: string, o: Partial<MemberView> = {}): MemberView => ({ userId: id, deviceId: 'd', name: id, role: 'member', left: false, self: false, trust: 'verified', keyChanged: false, newMemberPending: false, ...o });
const mk = (kind: 'direct' | 'group', others: MemberView[]): ChatSummary => ({
  chatId: 'c', kind, state: 'active', name: null, title: 'T', role: 'admin', unread: 0, lastActivityTs: 1, lastMessage: null,
  members: [member('u1', { self: true, trust: 'self' }), ...others], waitingForJoin: false, blockedBy: [], syncStalled: false, draft: '', archived: false,
});

beforeEach(() => {
  setDict(en, 'en');
  setEngineForTests(eng as unknown as Engine);
});
afterEach(cleanup);

describe('chat info: peer app version (ADR-011)', () => {
  it('direct chat: shows tag and build', () => {
    chats.value = [mk('direct', [member('bob', { app: { tag: 'v1.7.1', build: 'a1b2c3d4' } })])];
    render(<GroupInfo chatId="c" />);
    expect(screen.getByTestId('info-app').textContent).toBe('App version: v1.7.1 (a1b2c3d4)');
  });
  it('direct chat: tag only; unknown for an older app', () => {
    chats.value = [mk('direct', [member('bob', { app: { tag: 'dev' } })])];
    const v = render(<GroupInfo chatId="c" />);
    expect(screen.getByTestId('info-app').textContent).toBe('App version: dev');
    v.unmount();
    chats.value = [mk('direct', [member('bob')])];
    render(<GroupInfo chatId="c" />);
    expect(screen.getByTestId('info-app').textContent).toBe('App version: unknown (older app)');
  });
  it('a long / markup-looking value is a text node, never HTML', () => {
    const evil = '<img src=x onerror=alert(1)>' + 'A'.repeat(200);
    chats.value = [mk('direct', [member('bob', { app: { tag: evil, build: '<b>x</b>' } })])];
    const { container } = render(<GroupInfo chatId="c" />);
    const p = screen.getByTestId('info-app');
    expect(p.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(p.children.length).toBe(0);
    expect(container.querySelector('img[src="x"]')).toBeNull();
    expect(container.querySelector('.info-app b')).toBeNull();
  });
  it('group: one line per other member, none for me', () => {
    chats.value = [mk('group', [member('bob', { app: { tag: 'v1.7.1', build: 'a1b2c3d4' } }), member('eve')])];
    render(<GroupInfo chatId="c" />);
    expect(screen.queryByTestId('info-app')).toBeNull();
    const lines = screen.getAllByTestId('member-app').map((n) => n.textContent);
    expect(lines).toEqual(['App version: v1.7.1 (a1b2c3d4)', 'App version: unknown (older app)']);
  });
  it('is translated (ru, uk)', () => {
    setDict(ru as never, 'ru');
    expect(appVersionText({ tag: 'v1', build: 'ab' })).toBe('Версия приложения: v1 (ab)');
    expect(appVersionText(undefined)).toContain('неизвестна');
    setDict(uk as never, 'uk');
    expect(appVersionText({ tag: 'v1' })).toBe('Версія застосунку: v1');
    expect(appVersionText(undefined)).toContain('невідома');
    setDict(en, 'en');
  });
});
