import { act, fireEvent, render, screen, waitFor } from '@testing-library/preact';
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

describe('message menu placement: never over the bubble it belongs to', () => {
  const opener = (r: { left: number; right: number; top: number; bottom: number }): HTMLElement => {
    const el = document.createElement('div');
    el.getBoundingClientRect = () => ({ ...r, x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top, toJSON: () => ({}) });
    return el;
  };
  const place = async (r: { left: number; right: number; top: number; bottom: number }, at: { x: number; y: number }, anchored: boolean) => {
    render(<MessageMenuHost />);
    act(() => openMenu(msg, at, opener(r), false, anchored));
    const el = (await screen.findByRole('menu')) as HTMLElement;
    return { top: parseFloat(el.style.top), left: parseFloat(el.style.left) };
  };
  const vp = (w: number, h: number) => {
    Object.defineProperty(window, 'innerWidth', { value: w, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: h, configurable: true });
  };
  afterEach(() => vp(1024, 768));

  it('right click (pointer inside the bubble) with room below: 8 px under the bubble', async () => {
    vp(1280, 800);
    const b = { left: 400, right: 700, top: 200, bottom: 240 };
    const { top } = await place(b, { x: 450, y: 220 }, false);
    expect(top).toBe(b.bottom + 8);
  });

  it('right click on a bubble near the bottom: the menu goes above it, 8 px clear, even though the pointer is inside the bubble', async () => {
    vp(1280, 800);
    const b = { left: 350, right: 560, top: 657, bottom: 690 };
    const { top } = await place(b, { x: 400, y: 673 }, false);
    const h = b.top - 8 - top; // menu height used by the layout (rows * 40 + padding + reaction row)
    expect(h).toBeGreaterThanOrEqual(224);
    expect(h).toBeLessThanOrEqual(344);
    expect(top + h).toBeLessThanOrEqual(b.top - 8);
  });

  it('at 375 px a bubble at the left edge keeps a 12 px margin; the menu is above the bubble when there is no room below', async () => {
    vp(375, 740);
    const b = { left: 2, right: 215, top: 597, bottom: 633 };
    const { top, left } = await place(b, { x: 20, y: 610 }, true);
    expect(left).toBeGreaterThanOrEqual(12);
    expect(left + 248).toBeLessThanOrEqual(375 - 12);
    expect(top).toBeLessThanOrEqual(b.top - 8 - 224);
  });
});

describe('message menu keyboard and structure', () => {
  it('a hairline separates Delete (the danger row), which is last', async () => {
    const { container } = render(<MessageMenuHost />);
    act(() => openMenu(msg, { x: 20, y: 20 }, null, false, false));
    await screen.findByRole('menu');
    const list = container.querySelector('.msg-menu-list')!;
    const kids = [...list.children];
    expect(kids[kids.length - 2]!.getAttribute('role')).toBe('separator');
    expect(kids[kids.length - 1]!.classList.contains('danger')).toBe(true);
  });

  it('arrow keys: the reactions are one stop, Left / Right move inside them, Up / Down / Home / End cycle the rest', async () => {
    const { container } = render(<MessageMenuHost />);
    act(() => openMenu(msg, { x: 20, y: 20 }, null, true, false));
    const menuEl = await screen.findByRole('menu');
    const key = (k: string) => act(() => void fireEvent.keyDown(document.activeElement ?? menuEl, { key: k }));
    const first = screen.getAllByRole('menuitem')[0]!;
    expect(document.activeElement).toBe(first);
    key('ArrowUp'); // above the first action: the reaction row
    expect(document.activeElement?.classList.contains('rx-pick')).toBe(true);
    const start = document.activeElement;
    key('ArrowRight');
    expect(document.activeElement).not.toBe(start);
    expect(document.activeElement?.classList.contains('rx-pick')).toBe(true);
    key('ArrowDown'); // out of the reactions: first action
    expect(document.activeElement).toBe(first);
    key('End');
    expect(document.activeElement?.textContent).toBe('Delete');
    key('ArrowDown'); // wraps to the reactions
    expect(document.activeElement?.classList.contains('rx-pick')).toBe(true);
    key('Home');
    expect(document.activeElement?.classList.contains('rx-pick')).toBe(true);
    expect(container.querySelectorAll('.msg-menu-list [role="menuitem"]').length).toBeGreaterThan(2);
  });
});
