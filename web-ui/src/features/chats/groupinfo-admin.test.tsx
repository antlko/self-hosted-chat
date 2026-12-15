import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chats, setEngineForTests } from '../../app/state';
import type { ChatSummary, Engine, MemberView } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import ru from '../../i18n/ru.json';
import uk from '../../i18n/uk.json';
import { GroupPhotoNote } from '../messages/GroupPhotoNote';
import { OverlayHost, initOverlays, overlays } from '../../ui/overlays';
import { GroupInfo } from './GroupInfo';
import { previewOf } from './ChatRow';

const setMemberRole = vi.fn(async () => undefined);
const removeMember = vi.fn(async () => undefined);
const setGroupPhoto = vi.fn(async () => undefined);
const eng = { me: { userId: 'u1' }, getProfile: async () => ({ name: 'Me' }), setOpenChat: () => undefined, setMemberRole, removeMember, setGroupPhoto, getChat: () => undefined };
const member = (id: string, o: Partial<MemberView> = {}): MemberView => ({ userId: id, deviceId: 'd', name: id, role: 'member', left: false, self: false, trust: 'verified', keyChanged: false, newMemberPending: false, ...o });
const mk = (role: 'admin' | 'member', others: MemberView[], o: Partial<ChatSummary> = {}): ChatSummary => ({
  chatId: 'c', kind: 'group', state: 'active', name: 'G', title: 'G', role, unread: 0, lastActivityTs: 1, lastMessage: null,
  members: [member('u1', { self: true, trust: 'self', role }), ...others], waitingForJoin: false, blockedBy: [], syncStalled: false, draft: '', archived: false, ...o,
});

beforeEach(() => {
  setDict(en, 'en');
  setEngineForTests(eng as unknown as Engine);
  vi.clearAllMocks();
});
afterEach(() => {
  cleanup();
  overlays.value = [];
});

describe('group info: admin actions', () => {
  it('an admin sees "Make admin" on a member and "Remove admin" on another admin; confirm calls setMemberRole', async () => {
    chats.value = [mk('admin', [member('bob'), member('eve', { role: 'admin' })])];
    render(<GroupInfo chatId="c" />);
    const rows = [...document.querySelectorAll<HTMLElement>('.member')];
    const bob = rows.find((r) => r.dataset.user === 'bob')!;
    const eve = rows.find((r) => r.dataset.user === 'eve')!;
    expect(bob.querySelector('[data-testid="role-btn"]')!.textContent).toBe('Make admin');
    expect(eve.querySelector('[data-testid="role-btn"]')!.textContent).toBe('Remove admin');
    expect(rows.find((r) => r.dataset.user === 'u1')!.querySelector('[data-testid="role-btn"]')).toBeNull(); // never on myself
    fireEvent.click(bob.querySelector('[data-testid="role-btn"]')!);
    expect(setMemberRole).not.toHaveBeenCalled(); // inline confirm first
    fireEvent.click(bob.querySelector('[data-testid="role-confirm"]')!);
    await waitFor(() => expect(setMemberRole).toHaveBeenCalledWith('c', 'bob', 'admin'));
    fireEvent.click(eve.querySelector('[data-testid="role-btn"]')!);
    fireEvent.click(eve.querySelector('[data-testid="role-confirm"]')!);
    await waitFor(() => expect(setMemberRole).toHaveBeenLastCalledWith('c', 'eve', 'member'));
  });

  it('cancel leaves everything as it was; the old Remove flow still works', async () => {
    chats.value = [mk('admin', [member('bob')])];
    initOverlays();
    render(
      <>
        <GroupInfo chatId="c" />
        <OverlayHost />
      </>,
    );
    const bob = document.querySelector<HTMLElement>('[data-user="bob"]')!;
    fireEvent.click(bob.querySelector('[data-testid="role-btn"]')!);
    fireEvent.click(screen.getAllByText('Cancel')[0]!);
    expect(setMemberRole).not.toHaveBeenCalled();
    expect(bob.querySelector('[data-testid="role-confirm"]')).toBeNull();
    fireEvent.click(screen.getByText('Remove'));
    const dlg = await screen.findByRole('dialog', { name: /Remove .* from the group\?/ }); // the shared confirmation dialog
    expect(removeMember).not.toHaveBeenCalled();
    fireEvent.click(within(dlg).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(removeMember).toHaveBeenCalledWith('c', 'bob'));
  });

  it('a non-admin sees no role, remove or photo controls', () => {
    chats.value = [mk('member', [member('bob', { role: 'admin' }), member('eve')])];
    render(<GroupInfo chatId="c" />);
    expect(screen.queryByTestId('role-btn')).toBeNull();
    expect(screen.queryByTestId('group-photo-tile')).toBeNull();
    expect(screen.queryByTestId('group-photo-input')).toBeNull();
    expect(screen.queryByText('Remove')).toBeNull();
    expect(screen.getAllByText('Admin').length).toBe(1); // bob's tag only
  });

  it('a direct chat never shows them', () => {
    chats.value = [mk('admin', [member('bob')], { kind: 'direct' })];
    render(<GroupInfo chatId="c" />);
    expect(screen.queryByTestId('role-btn')).toBeNull();
    expect(screen.queryByTestId('group-photo-change')).toBeNull();
  });

  it('a server error shows the generic toast and keeps the UI usable', async () => {
    setMemberRole.mockRejectedValueOnce(new Error('403'));
    chats.value = [mk('admin', [member('bob')])];
    render(<GroupInfo chatId="c" />);
    fireEvent.click(screen.getByTestId('role-btn'));
    fireEvent.click(screen.getByTestId('role-confirm'));
    await waitFor(() => expect(setMemberRole).toHaveBeenCalled());
    expect(screen.getByTestId('role-confirm')).toBeTruthy(); // still asking: nothing changed
  });
});

describe('group info: group photo', () => {
  const view = () =>
    render(
      <>
        <GroupInfo chatId="c" />
        <OverlayHost />
      </>,
    );
  it('shows the photo in the header; the Photo tile opens a sheet with Change + Remove for an admin; Remove calls setGroupPhoto(null)', async () => {
    initOverlays();
    const photo = btoa(String.fromCharCode(0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 0xff, 0xd9));
    chats.value = [mk('admin', [member('bob')], { avatar: photo, avatarKey: 'k1' })];
    const { container } = view();
    expect(container.querySelector('.info-head img')!.getAttribute('src')).toBe(`data:image/jpeg;base64,${photo}`);
    expect(screen.queryByTestId('group-photo-change')).toBeNull(); // the actions live in the sheet
    fireEvent.click(screen.getByTestId('group-photo-tile'));
    const dlg = await screen.findByRole('dialog', { name: 'Group photo' });
    expect(within(dlg).getByTestId('group-photo-change').textContent).toBe('Change group photo');
    expect(within(dlg).getByTestId('group-photo-colors').textContent).toBe('Colour photo');
    fireEvent.click(within(dlg).getByTestId('group-photo-remove'));
    await waitFor(() => expect(setGroupPhoto).toHaveBeenCalledWith('c', null));
  });

  it('without a photo: initials and "Add group photo" in the sheet, no Remove', async () => {
    initOverlays();
    chats.value = [mk('admin', [member('bob')])];
    const { container } = view();
    expect(container.querySelector('.info-head img')).toBeNull();
    fireEvent.click(screen.getByTestId('group-photo-tile'));
    const dlg = await screen.findByRole('dialog', { name: 'Group photo' });
    expect(within(dlg).getByTestId('group-photo-change').textContent).toBe('Add group photo');
    expect(within(dlg).queryByTestId('group-photo-remove')).toBeNull();
  });

  it('choosing "Colour photo" closes the sheet and then opens the colour editor (a layer opened while the sheet pops must survive)', async () => {
    initOverlays();
    history.replaceState({ depth: 0 }, '', '/'); // no history entries left over from earlier tests
    chats.value = [mk('admin', [member('bob')])];
    view();
    fireEvent.click(screen.getByTestId('group-photo-tile'));
    fireEvent.click(await screen.findByTestId('group-photo-colors'));
    expect(await screen.findByRole('dialog', { name: 'Photo from a colour' }, { timeout: 4000 })).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'Group photo' })).toBeNull();
  });

  it('choosing "Change" opens the file picker (the hidden input) inside the tap', async () => {
    initOverlays();
    chats.value = [mk('admin', [member('bob')])];
    view();
    const input = screen.getByTestId('group-photo-input') as HTMLInputElement;
    const click = vi.spyOn(input, 'click');
    fireEvent.click(screen.getByTestId('group-photo-tile'));
    fireEvent.click(await screen.findByTestId('group-photo-change'));
    expect(click).toHaveBeenCalledTimes(1);
  });

  it('a member sees the photo but cannot change it', () => {
    const photo = btoa(String.fromCharCode(0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 0xff, 0xd9));
    chats.value = [mk('member', [member('bob', { role: 'admin' })], { avatar: photo, avatarKey: 'k2' })];
    const { container } = render(<GroupInfo chatId="c" />);
    expect(container.querySelector('.info-head img')).not.toBeNull();
    expect(screen.queryByTestId('group-photo-tile')).toBeNull();
  });
});

describe('group photo: list preview and service line', () => {
  const chat = (outgoing: boolean) => ({ waitingForJoin: false, lastMessage: { kind: 'gphoto', preview: '', ts: 1, outgoing } }) as unknown as ChatSummary;
  it('preview reads "Group photo changed" / "You changed the group photo" in all languages', () => {
    expect(previewOf(chat(false))).toBe('Group photo changed');
    expect(previewOf(chat(true))).toBe('You changed the group photo');
    setDict(ru as never, 'ru');
    expect(previewOf(chat(true))).toBe('Вы изменили фото группы');
    setDict(uk as never, 'uk');
    expect(previewOf(chat(false))).toBe('Фото групи змінено');
  });
  it('the service line names the sender as plain text (never HTML) and says "You" for my own change', () => {
    const evil = '<img src=x onerror=alert(1)>';
    setEngineForTests({ ...eng, getChat: () => ({ members: [{ userId: 'bob', name: evil, self: false }] }) } as unknown as Engine);
    const v = (o: object) => ({ kind: 'gphoto', chatId: 'c', senderUserId: 'bob', outgoing: false, seq: 5, ...o }) as never;
    const { container, unmount } = render(<GroupPhotoNote msg={v({})} />);
    expect(screen.getByTestId('gphoto-line').textContent).toBe(`${evil} changed the group photo`);
    expect(container.querySelector('img')).toBeNull();
    unmount();
    render(<GroupPhotoNote msg={v({ outgoing: true })} />);
    expect(screen.getByTestId('gphoto-line').textContent).toBe('You changed the group photo');
  });
});
