import { cleanup, fireEvent, render, screen } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setEngineForTests } from '../../app/state';
import type { Engine, MessageView } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';

const retrySend = vi.fn(async () => undefined);
const findMessage = vi.fn(async () => null);
vi.mock('./instance', () => ({ wallpapers: { pendingCmid: () => 'cm1', getShared: async () => ({ pending: { cmid: 'cm1' } }), setFailed: () => undefined } }));
import { WallpaperNote } from './Note';

const members = [
  { userId: 'me', self: true, name: 'Me' },
  { userId: 'peer', self: false, name: 'Pat' },
  { userId: 'anon', self: false },
];
let kind: 'direct' | 'group';
beforeEach(() => {
  kind = 'direct';
  retrySend.mockClear();
  setEngineForTests({ me: { userId: 'me' }, getChat: () => ({ kind, members }), retrySend, findMessage } as unknown as Engine);
});
afterEach(cleanup);

const row = (over: Partial<MessageView> & { bk?: 'preset' | 'none' | 'photo' } = {}): MessageView =>
  ({
    key: 'c:5',
    chatId: 'c',
    seq: 5,
    clientMsgId: 'cm1',
    senderUserId: 'peer',
    outgoing: false,
    ts: 1,
    kind: 'wallpaper',
    state: 'ok',
    body: { v: 1, t: 'wallpaper', kind: over.bk ?? 'preset', id: over.bk === 'none' || over.bk === 'photo' ? '' : 'sky', blur: 0, dim: 0, pattern: true, at: 1 },
    ...over,
  }) as MessageView;
const text = (m: MessageView) => render(<WallpaperNote msg={m} />).container.textContent;

describe('WallpaperNote', () => {
  const cases: [string, string[]][] = [
    ['en', ['Pat changed the chat background', 'You changed the chat background', 'Pat reset the chat background', 'You reset the chat background', 'Your contact changed the chat background']],
    ['ru', ['Pat изменил(а) фон чата', 'Вы изменили фон чата', 'Pat сбросил(а) фон чата', 'Вы сбросили фон чата', 'Контакт изменил(а) фон чата']],
    ['uk', ['Pat змінив(ла) фон чату', 'Ви змінили фон чату', 'Pat скинув(ла) фон чату', 'Ви скинули фон чату', 'Контакт змінив(ла) фон чату']],
  ];
  for (const [l, [other, me, otherReset, meReset, unknown]] of cases) {
    it(`six variants in ${l} (incl. unknown name), the name inside <bdi>`, () => {
      setDict(en, l as 'en');
      expect(text(row())).toBe(other);
      cleanup();
      expect(text(row({ senderUserId: 'me', outgoing: true }))).toBe(me);
      cleanup();
      expect(text(row({ bk: 'none' }))).toBe(otherReset);
      cleanup();
      expect(text(row({ bk: 'none', senderUserId: 'me', outgoing: true }))).toBe(meReset);
      cleanup();
      expect(text(row({ senderUserId: 'anon' }))).toBe(unknown);
      cleanup();
      const r = render(<WallpaperNote msg={row()} />);
      expect(r.container.querySelector('bdi')!.textContent).toBe('Pat');
      cleanup();
      expect(render(<WallpaperNote msg={row({ senderUserId: 'me' })} />).container.querySelector('bdi')).toBeNull();
    });
  }
  it('renders nothing in a group or for a body that is not a wallpaper change', () => {
    setDict(en, 'en');
    kind = 'group';
    expect(text(row())).toBe('');
    cleanup();
    kind = 'direct';
    expect(text(row({ body: { v: 1, t: 'text', text: 'x' } as never }))).toBe('');
    cleanup();
    expect(text(row({ body: null }))).toBe('');
  });
  it('my queued change is dimmed with "sending…"; no button', () => {
    setDict(en, 'en');
    const r = render(<WallpaperNote msg={row({ senderUserId: 'me', outgoing: true, seq: null, key: 'pending:cm1', status: 'pending' })} />);
    expect(r.container.textContent).toBe('You changed the chat background · sending…');
    expect(r.container.querySelector('.wp-line.sending')).not.toBeNull();
    expect(r.container.querySelector('button')).toBeNull();
  });
  it('a refused change offers "Not sent. Tap to retry" as the only focusable control; the click retries', () => {
    setDict(en, 'en');
    const r = render(<WallpaperNote msg={row({ senderUserId: 'me', outgoing: true, seq: null, key: 'pending:cm1', status: 'failed' })} />);
    const b = screen.getByRole('button', { name: 'Not sent. Tap to retry' });
    expect(r.container.querySelectorAll('button, a, input, [tabindex]')).toHaveLength(1);
    fireEvent.click(b);
    return vi.waitFor(() => expect(retrySend).toHaveBeenCalledWith('cm1'));
  });
  it('is inert: not a message (no .msg / data-cmid / hover target), no handlers, tapping does nothing', () => {
    setDict(en, 'en');
    const r = render(<WallpaperNote msg={row()} />);
    const line = r.container.querySelector<HTMLElement>('.wp-line')!;
    expect(r.container.querySelector('.msg, .bubble, [data-cmid], [tabindex], button')).toBeNull();
    const seen: string[] = [];
    for (const t of ['contextmenu', 'pointerdown', 'click', 'dblclick']) {
      r.container.addEventListener(t, (e) => seen.push(e.defaultPrevented ? `${t}!` : t));
      line.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true }));
    }
    expect(seen.filter((s) => s.endsWith('!'))).toEqual([]);
    expect(line.getAttribute('role')).toBeNull();
  });
});

describe('WallpaperNote for a photo change', () => {
  it('reads like any background change (same wording, my own or the contact\'s)', () => {
    expect(text(row({ bk: 'photo' }))).toBe('Pat changed the chat background');
    cleanup();
    expect(text(row({ bk: 'photo', senderUserId: 'me', outgoing: true }))).toBe('You changed the chat background');
  });
});
