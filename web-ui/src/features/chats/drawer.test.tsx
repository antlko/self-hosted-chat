import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { drawerOpen, settingsTarget } from '../../app/drawer';
import { applyTheme, theme } from '../../app/prefs';
import { initRouter, path } from '../../app/router';
import { chats, setEngineForTests } from '../../app/state';
import type { Engine } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { listHeaderExtras } from '../../ui/extensions';
import { ChatList } from './ChatList';

let routerWired = false;
const state = () => history.state as { depth?: number; dr?: number } | null;

beforeEach(() => {
  setDict(en, 'en');
  if (!routerWired) {
    initRouter();
    routerWired = true;
  }
  history.replaceState({ depth: 0 }, '', '/');
  path.value = '/';
  drawerOpen.value = false;
  settingsTarget.value = null;
  chats.value = [];
  applyTheme('system');
  document.body.style.overflow = '';
  setEngineForTests({ me: { userId: 'u1', deviceId: 'd', role: 'user', fingerprint: 'ab'.repeat(16) }, getProfile: async () => ({ name: 'Ann Lee' }) } as unknown as Engine);
});
afterEach(() => {
  drawerOpen.value = false;
});

const burger = () => screen.getByRole('button', { name: 'Open menu' });
// the dialog is a lazy chunk: it appears a moment after the click
const openIt = async () => {
  fireEvent.click(burger());
  return screen.findByRole('dialog', { name: 'Menu' });
};

describe('side menu (drawer)', () => {
  it('replaces the settings icon with a hamburger at the START of the header; header extensions still render', () => {
    const off = listHeaderExtras.register('probe', 1, () => <div data-testid="extra" />);
    render(<ChatList />);
    const header = document.querySelector('header.bar')!;
    expect(header.firstElementChild).toBe(burger());
    expect(screen.queryByRole('button', { name: 'Settings' })).toBeNull();
    expect(screen.getByTestId('extra')).toBeTruthy();
    expect(burger().getAttribute('aria-expanded')).toBe('false');
    off();
  });

  it('opens as a labelled dialog with profile card and the three items; focus moves in; body does not scroll', async () => {
    render(<ChatList />);
    const d = await openIt();
    expect(d.getAttribute('aria-modal')).toBe('true');
    expect(document.activeElement).toBe(d);
    expect(burger().getAttribute('aria-expanded')).toBe('true');
    expect(document.body.style.overflow).toBe('hidden');
    await screen.findByText('Ann Lee');
    expect(screen.getByRole('button', { name: /Ann Lee/ })).toBeTruthy();
    expect(within(d).getByRole('button', { name: 'New chat' })).toBeTruthy();
    expect(within(d).getByRole('button', { name: 'Settings' })).toBeTruthy();
    expect(within(d).getByRole('switch', { name: 'Night mode' })).toBeTruthy();
    expect(state()?.dr).toBe(1); // exactly one history entry
  });

  it('Escape closes it, returns focus to the hamburger and leaves no history entry', async () => {
    render(<ChatList />);
    const d = await openIt();
    fireEvent.keyDown(d, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(burger());
    expect(state()?.dr).toBeUndefined();
    expect(state()?.depth).toBe(0);
    expect(document.body.style.overflow).toBe('');
  });

  it('closing keeps it through the exit animation (inert, hidden, scroll lock and focus already released) and unmounts on the panel animationend', async () => {
    render(<ChatList />);
    const d = await openIt();
    expect(d.getAttribute('data-phase')).toBe('enter');
    fireEvent.keyDown(d, { key: 'Escape' });
    await waitFor(() => expect(d.getAttribute('data-phase')).toBe('exit'));
    expect(d.isConnected).toBe(true); // still sliding out
    expect(d.getAttribute('aria-hidden')).toBe('true');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.body.style.overflow).toBe('');
    expect(document.activeElement).toBe(burger());
    fireEvent.animationEnd(d.querySelector('.drawer-scrim')!); // not the panel: no effect
    expect(d.isConnected).toBe(true);
    fireEvent.animationEnd(d.querySelector('.drawer-panel')!);
    await waitFor(() => expect(d.isConnected).toBe(false));
  });

  it('opening again during the exit brings the same menu back (scroll lock re-taken)', async () => {
    render(<ChatList />);
    const d = await openIt();
    fireEvent.keyDown(d, { key: 'Escape' });
    await waitFor(() => expect(d.getAttribute('data-phase')).toBe('exit'));
    fireEvent.click(burger());
    await waitFor(() => expect(d.getAttribute('data-phase')).toBe('enter'));
    expect(d.isConnected).toBe(true);
    expect(d.getAttribute('aria-hidden')).toBeNull();
    expect(document.body.style.overflow).toBe('hidden');
  });

  it('Escape closes it even when the focus is outside the dialog (wide screens: the main pane)', async () => {
    render(<ChatList />);
    await openIt();
    (document.body as HTMLElement).focus();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(state()?.dr).toBeUndefined();
  });

  it('Escape that another handler already used, or that comes from another dialog or menu, does not close it', async () => {
    render(<ChatList />);
    await openIt();
    const used = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    used.preventDefault();
    document.body.dispatchEvent(used);
    const menu = document.createElement('div');
    menu.setAttribute('role', 'menu');
    const item = document.createElement('button');
    menu.append(item);
    document.body.append(menu);
    fireEvent.keyDown(item, { key: 'Escape' });
    await new Promise((r) => setTimeout(r, 60)); // history.back() settles asynchronously: give a wrong close time to show
    expect(drawerOpen.value).toBe(true);
    expect(screen.queryByRole('dialog', { name: 'Menu' })).toBeTruthy();
    menu.remove();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('scrim click closes it the same way', async () => {
    render(<ChatList />);
    await openIt();
    fireEvent.click(document.querySelector('.drawer-scrim')!);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(burger());
    expect(state()?.dr).toBeUndefined();
  });

  it('the browser/device Back button closes it (and does not navigate anywhere else)', async () => {
    render(<ChatList />);
    await openIt();
    history.back();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(path.value).toBe('/');
    expect(document.activeElement).toBe(burger());
  });

  it('Tab stays inside the menu (focus trap)', async () => {
    render(<ChatList />);
    const d = await openIt();
    const items = [...d.querySelectorAll<HTMLElement>('button')];
    items[items.length - 1]!.focus();
    fireEvent.keyDown(d, { key: 'Tab' });
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(d, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(items[items.length - 1]);
  });

  it('Settings: closes, goes to /settings, and the drawer entry is REPLACED (Back returns to the list, no stale entry)', async () => {
    render(<ChatList />);
    await openIt();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(path.value).toBe('/settings');
    expect(location.pathname).toBe('/settings');
    expect(state()).toEqual({ depth: 1 });
    history.back();
    await waitFor(() => expect(path.value).toBe('/'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(state()).toEqual({ depth: 0 });
  });

  it('"Edit background" (a round icon button in the profile block, also with no background set) opens the profile background screen; it replaces the drawer entry like the other items', async () => {
    render(<ChatList />);
    const d = await openIt();
    const btn = within(d).getByRole('button', { name: 'Edit background' });
    expect(btn.tagName).toBe('BUTTON');
    expect(btn.closest('.drawer-profile')).not.toBeNull(); // in the profile block, next to the avatar button and the name, not inside either
    expect(btn.closest('.photo-btn')).toBeNull();
    expect(btn.closest('.drawer-name')).toBeNull();
    fireEvent.click(btn);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(path.value).toBe('/settings/profile-background');
    expect(state()).toEqual({ depth: 1 });
  });

  it('New chat goes to /new; the profile card opens Settings at the name field', async () => {
    render(<ChatList />);
    const d = await openIt();
    fireEvent.click(within(d).getByRole('button', { name: 'New chat' }));
    await waitFor(() => expect(path.value).toBe('/new'));
    expect(drawerOpen.value).toBe(false);
    history.replaceState({ depth: 0 }, '', '/');
    path.value = '/';
    await openIt();
    await screen.findByText('Ann Lee');
    fireEvent.click(screen.getByRole('button', { name: /Ann Lee/ }));
    expect(path.value).toBe('/settings');
    expect(settingsTarget.value).toBe('name');
  });

  it('Night mode uses the existing theme setting and toggles dark <-> light', async () => {
    render(<ChatList />);
    await openIt();
    const sw = screen.getByRole('switch', { name: 'Night mode' });
    expect(sw.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(sw);
    expect(theme.value).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(screen.getByRole('switch', { name: 'Night mode' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('switch', { name: 'Night mode' }));
    expect(theme.value).toBe('light');
    expect(drawerOpen.value).toBe(true); // stays open like Telegram
  });

  it('other navigation while open (e.g. a notification click) closes it without extra history work', async () => {
    render(<ChatList />);
    await openIt();
    act(() => {
      history.pushState({ depth: 5 }, '', '/c/xyz');
      path.value = '/c/xyz';
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});
