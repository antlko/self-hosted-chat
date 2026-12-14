import { act, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setEngineForTests } from '../../app/state';
import type { Engine, MessageView } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { closeMenu, openMenu } from './actions';
import { MessageMenuHost } from './menuHost';

const msg: MessageView = {
  key: 'c:1', chatId: 'c', seq: 1, clientMsgId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', senderUserId: 'u', outgoing: true, ts: 1_700_000_000_000, kind: 'text', body: { v: 1, t: 'text', text: 'hi' } as never, state: 'ok',
};

beforeEach(() => {
  setDict(en, 'en');
  setEngineForTests({ getChat: () => ({ state: 'active' }) } as unknown as Engine);
});
afterEach(() => closeMenu(false));

describe('message menu motion (ADR-014)', () => {
  it('opens with data-phase=enter and an icon in every action row', async () => {
    render(<MessageMenuHost />);
    act(() => openMenu(msg, { x: 20, y: 20 }, null, false, false));
    const el = (await screen.findByRole('menu')) as HTMLElement;
    expect(el.dataset.phase).toBe('enter');
    expect(el.classList.contains('rm-fade')).toBe(true);
    for (const item of screen.getAllByRole('menuitem')) expect(item.querySelector('svg.icon')).not.toBeNull();
    expect(el.style.transformOrigin).not.toBe('');
  });

  it('on close the role=menu is dropped at once, the card stays for the exit animation, then unmounts', async () => {
    const { container } = render(<MessageMenuHost />);
    act(() => openMenu(msg, { x: 20, y: 20 }, null, false, false));
    await screen.findByRole('menu');
    act(() => closeMenu(false));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.queryByRole('menuitem')).toBeNull();
    const el = container.querySelector<HTMLElement>('.msg-menu')!;
    expect(el).not.toBeNull();
    expect(el.dataset.phase).toBe('exit');
    expect(el.getAttribute('aria-hidden')).toBe('true');
    await waitFor(() => expect(container.querySelector('.msg-menu')).toBeNull(), { timeout: 1000 });
  });

  it('reserves the Pin row while the pin state loads (placeholder, not a late pop-in)', async () => {
    const { container } = render(<MessageMenuHost />);
    act(() => openMenu(msg, { x: 20, y: 20 }, null, false, false));
    // synchronous right after open (before the pin state could be read): the row exists as a non-interactive placeholder
    expect(screen.getByRole('menu')).not.toBeNull();
    expect(container.querySelector('.msg-menu-item-ph')).not.toBeNull();
  });
});
