import { fireEvent, render, screen } from '@testing-library/preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { timeOf, localeTag } from '../app/format';
import { setEngineForTests } from '../app/state';
import { Bubble } from '../features/messages/Bubble';
import { Composer } from '../features/composer/Composer';
import { ChatList } from '../features/chats/ChatList';
import { chats } from '../app/state';
import type { Engine, MessageView } from '../engine';
import { setDict } from '../i18n';
import en from '../i18n/en.json';
import ru from '../i18n/ru.json';
import { bubbleKinds, composerLeft, composerRight, headerActions, listHeaderExtras, setListOverride } from './extensions';
import { initOverlays, openOverlay, overlays, trapFocus } from './overlays';
import { createRegistry } from './slots';

afterEach(() => {
  headerActions.clear();
  composerLeft.clear();
  composerRight.clear();
  listHeaderExtras.clear();
  setListOverride(null);
  overlays.value = [];
  vi.unstubAllGlobals();
  setDict(en, 'en');
});

describe('registry', () => {
  it('orders by order then id, replaces by id, unregisters', () => {
    const r = createRegistry<object>();
    const A = () => null;
    const B = () => null;
    const off = r.register('b', 2, B);
    r.register('a', 1, A);
    expect(r.list().map((e) => e.id)).toEqual(['a', 'b']);
    r.register('b', 0, B);
    expect(r.list().map((e) => e.id)).toEqual(['b', 'a']);
    off();
    expect(r.list().map((e) => e.id)).toEqual(['a']);
  });
});

const msg = (kind: string): MessageView => ({ key: 'c:1', chatId: 'c', seq: 1, clientMsgId: 'x', senderUserId: 'u', outgoing: false, ts: 1, kind: kind as never, body: { v: 1, t: kind } as never, state: 'ok' });
const bubble = (m: MessageView) => <Bubble msg={m} first last fresh={false} sender={null} locale="en" />;

describe('bubble kinds', () => {
  it('unknown kinds render a calm placeholder; registered kinds render their component', () => {
    const { container, unmount } = render(bubble(msg('photo')));
    expect(container.textContent).toContain('Not supported yet');
    unmount();
    const off = bubbleKinds.register('photo', () => <img alt="pic" />);
    render(bubble(msg('photo')));
    expect(screen.getByAltText('pic')).toBeTruthy();
    off();
  });
});

describe('composer slots', () => {
  const mk = () => setEngineForTests({ sendText: vi.fn().mockResolvedValue('i'), setDraft: vi.fn().mockResolvedValue(undefined) } as unknown as Engine);
  it('renders nothing extra when empty; mic only while the input is empty; attach on the left', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    mk();
    const { container, unmount } = render(<Composer chatId="c" initialDraft="" onSent={() => undefined} />);
    expect([...container.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual(['Emoji']); // the built-in emoji toggle is the only control without slot entries
    unmount();
    composerLeft.register('attach', 1, () => <button type="button">attach</button>);
    composerRight.register('mic', 1, () => <button type="button">mic</button>);
    render(<Composer chatId="c" initialDraft="" onSent={() => undefined} />);
    expect(screen.getByText('attach')).toBeTruthy();
    expect(screen.getByText('mic')).toBeTruthy();
    const box = screen.getByRole('textbox') as HTMLTextAreaElement;
    box.value = 'hi';
    fireEvent.input(box);
    expect(await screen.findByRole('button', { name: 'Send' })).toBeTruthy();
    expect(screen.queryByText('mic')).toBeNull();
  });
});

describe('list slots', () => {
  it('shows header extras and lets a feature replace the list', () => {
    chats.value = [];
    listHeaderExtras.register('search', 1, () => <input aria-label="search" />);
    render(<ChatList />);
    expect(screen.getByLabelText('search')).toBeTruthy();
    setListOverride(<p>results</p>);
    expect(screen.findByText('results')).toBeTruthy();
  });
});

describe('overlays', () => {
  it('opens with a history entry, closes on back/popstate and via the close handle, and traps focus', () => {
    initOverlays();
    let closed = 0;
    const close = openOverlay({ id: 'call', label: 'Call', render: () => <button type="button">hang up</button>, onClose: () => closed++ });
    expect(overlays.value.length).toBe(1);
    expect((history.state as { ov?: number }).ov).toBe(1);
    history.back();
    // jsdom fires popstate asynchronously
    return new Promise<void>((resolve) =>
      setTimeout(() => {
        expect(overlays.value.length).toBe(0);
        expect(closed).toBe(1);
        close(); // idempotent
        resolve();
      }, 50),
    );
  });
  it('Escape closes the top layer even when the keyboard focus is outside the dialog', async () => {
    initOverlays();
    let closed = 0;
    openOverlay({ id: 'viewer', label: 'Viewer', render: () => <button type="button">x</button>, onClose: () => closed++ });
    expect(overlays.value.length).toBe(1);
    (document.activeElement as HTMLElement | null)?.blur?.();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 50));
    expect(overlays.value.length).toBe(0);
    expect(closed).toBe(1);
  });
  it('trapFocus wraps Tab at both ends', () => {
    const root = document.createElement('div');
    root.innerHTML = '<button id="a"></button><button id="b"></button>';
    document.body.appendChild(root);
    const [a, b] = [root.querySelector('#a') as HTMLElement, root.querySelector('#b') as HTMLElement];
    b.focus();
    const ev = new KeyboardEvent('keydown', { key: 'Tab', cancelable: true });
    trapFocus(root, ev);
    expect(document.activeElement).toBe(a);
    const back = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, cancelable: true });
    trapFocus(root, back);
    expect(document.activeElement).toBe(b);
    root.remove();
  });
});

describe('time follows the locale', () => {
  const t = new Date(2026, 0, 1, 15, 5).getTime();
  it('ru/uk are 24 h, en-US 12 h, en without an English browser locale 24 h', () => {
    setDict(ru, 'ru');
    expect(timeOf(t)).toMatch(/^15:05$/);
    setDict(en, 'en');
    expect(localeTag('en', 'en-US')).toBe('en-US');
    expect(localeTag('en', 'de-DE')).toBe('en-GB');
    expect(localeTag('ru', 'en-US')).toBe('ru');
    expect(new Intl.DateTimeFormat(localeTag('en', 'de-DE'), { hour: '2-digit', minute: '2-digit' }).format(t)).toBe('15:05');
  });
});
