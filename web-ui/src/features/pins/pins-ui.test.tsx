import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MessageView } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { buildItems } from '../messages/grouping';
import { pinStrings, ps } from './strings';

const jump = vi.fn(async () => true);
vi.mock('../messages/reply', async (orig) => ({ ...(await orig<typeof import('../messages/reply')>()), jumpToMessage: (...a: unknown[]) => (jump as (...x: unknown[]) => Promise<boolean>)(...a) }));
let cb: ((l: unknown) => void) | null = null;
const retry = vi.fn(async () => undefined);
const pinFn = vi.fn(async () => ({ ok: true }));
const catchUp = vi.fn(async () => undefined);
let tgt: { seq: number; view?: MessageView } | null = { seq: 3 };
vi.mock('./sync', () => ({
  subscribe: (_c: string, f: (l: unknown) => void) => {
    cb = f;
    return () => undefined;
  },
  catchUp: (...a: unknown[]) => (catchUp as (...x: unknown[]) => Promise<void>)(...a),
  retry: (...a: unknown[]) => (retry as (...x: unknown[]) => Promise<void>)(...a),
  pin: (...a: unknown[]) => (pinFn as (...x: unknown[]) => Promise<unknown>)(...a),
  target: async () => tgt,
  senderLabel: (_c: string, u: string) => (u === 'me' ? null : u === 'anon' ? '' : 'Pat'),
}));
import { PinBar } from './PinBar';
import { PinNote } from './PinNote';

const view = (seq: number, text: string): MessageView => ({ key: `c:${seq}`, chatId: 'c', seq, clientMsgId: `id${seq}`, senderUserId: 'peer', outgoing: false, ts: seq, kind: 'text', body: { v: 1, t: 'text', text }, state: 'ok' }) as MessageView;
const item = (seq: number, text: string) => ({ id: `id${seq}`, seq, by: 'peer', view: view(seq, text), pending: false });
const push = (l: { items: unknown[]; failed?: boolean }) => act(() => cb?.({ ids: new Set(), failed: false, ...l }));

beforeEach(() => {
  jump.mockClear();
  retry.mockClear();
  pinFn.mockClear();
  catchUp.mockClear();
  cb = null;
  setDict(en, 'en');
});
afterEach(cleanup);

describe('PinBar', () => {
  it('renders nothing without pins; calls catchUp once on open', async () => {
    render(<PinBar chatId="c" />);
    expect(catchUp).toHaveBeenCalledTimes(1);
    await push({ items: [] });
    expect(screen.queryByTestId('pin-bar')).toBeNull();
  });
  it('shows the newest pin, "#k" with several, tap jumps then advances to the next older one and wraps', async () => {
    render(<PinBar chatId="c" />);
    await push({ items: [item(9, 'newest'), item(5, 'middle'), item(2, 'oldest')] });
    expect(screen.getByText('Pinned message #1')).toBeTruthy();
    expect(screen.getByText('newest')).toBeTruthy();
    const main = screen.getByRole('button', { name: /Pinned message #1/ });
    await act(() => { fireEvent.click(main); });
    expect(jump).toHaveBeenLastCalledWith('c', 'id9');
    expect(screen.getByText('middle')).toBeTruthy();
    await act(() => { fireEvent.click(screen.getByRole('button', { name: /Pinned message #2/ })); });
    await act(() => { fireEvent.click(screen.getByRole('button', { name: /Pinned message #3/ })); });
    expect(jump.mock.calls.map((c) => (c as unknown[])[1])).toEqual(['id9', 'id5', 'id2']);
    expect(screen.getByText('newest')).toBeTruthy(); // wrapped
  });
  it('a single pin has no number; the unpin button sends pin(..., false)', async () => {
    render(<PinBar chatId="c" />);
    await push({ items: [item(4, 'only')] });
    expect(screen.getByText('Pinned message')).toBeTruthy();
    await act(() => { fireEvent.click(screen.getByRole('button', { name: 'Unpin' })); });
    expect(pinFn).toHaveBeenCalledWith('c', { clientMsgId: 'id4', seq: 4, senderUserId: 'peer', kind: 'text' }, false);
  });
  it('a refused pin of mine shows "Not sent, tap to retry" and tapping retries instead of jumping', async () => {
    render(<PinBar chatId="c" />);
    await push({ items: [], failed: true });
    await act(() => { fireEvent.click(screen.getByRole('button', { name: 'Not sent, tap to retry' })); });
    expect(retry).toHaveBeenCalledWith('c');
    expect(jump).not.toHaveBeenCalled();
  });
  it('leaves after the last pin is gone', async () => {
    render(<PinBar chatId="c" />);
    await push({ items: [item(4, 'only')] });
    expect(screen.getByTestId('pin-bar')).toBeTruthy();
    await push({ items: [] });
    await waitFor(() => expect(screen.queryByTestId('pin-bar')).toBeNull());
  });
});

const pinRow = (over: Partial<MessageView> = {}, on = true): MessageView =>
  ({ ...view(8, ''), kind: 'pin', senderUserId: 'peer', body: { v: 1, t: 'pin', id: 'id3', from: 'peer', seq: 3, on, at: 1 }, ...over }) as MessageView;

describe('PinNote', () => {
  it('"{name} pinned a message" / "You pinned a message", tap jumps when the target resolves', async () => {
    tgt = { seq: 3 };
    const { container, rerender } = render(<PinNote msg={pinRow()} />);
    await waitFor(() => expect(container.querySelector('button')).toBeTruthy());
    expect(container.textContent).toBe('Pat pinned a message');
    fireEvent.click(container.querySelector('button')!);
    expect(jump).toHaveBeenCalledWith('c', 'id3');
    rerender(<PinNote msg={pinRow({ senderUserId: 'me' })} />);
    expect(container.textContent).toBe('You pinned a message');
  });
  it('not tappable when the target is gone; an unpin row draws nothing', async () => {
    tgt = null;
    const a = render(<PinNote msg={pinRow()} />);
    await Promise.resolve();
    expect(a.container.querySelector('button')).toBeNull();
    expect(a.container.textContent).toBe('Pat pinned a message');
    cleanup();
    expect(render(<PinNote msg={pinRow({}, false)} />).container.textContent).toBe('');
  });
});

describe('PinNote with the pinned content', () => {
  const withView = (kind: string, body: unknown, who = 'peer') => {
    tgt = { seq: 3, view: { ...view(3, ''), kind, body } as MessageView };
    return render(<PinNote msg={pinRow({ senderUserId: who })} />);
  };
  const cases: Array<[string, string, unknown, string, string]> = [
    ['en', 'text', { text: 'my own top up' }, 'Pat pinned "my own top up"', 'You pinned "my own top up"'],
    ['en', 'photo', { caption: 'x' }, 'Pat pinned a photo', 'You pinned a photo'],
    ['en', 'file', { name: 'secret.pdf' }, 'Pat pinned a file', 'You pinned a file'],
    ['en', 'voice', {}, 'Pat pinned a voice message', 'You pinned a voice message'],
    ['ru', 'text', { text: 'пополнение' }, 'Pat закрепил(а) «пополнение»', 'Вы закрепили «пополнение»'],
    ['ru', 'photo', {}, 'Pat закрепил(а) фото', 'Вы закрепили фото'],
    ['ru', 'file', {}, 'Pat закрепил(а) файл', 'Вы закрепили файл'],
    ['ru', 'voice', {}, 'Pat закрепил(а) голосовое сообщение', 'Вы закрепили голосовое сообщение'],
    ['uk', 'text', { text: 'поповнення' }, 'Pat закріпив(ла) «поповнення»', 'Ви закріпили «поповнення»'],
    ['uk', 'photo', {}, 'Pat закріпив(ла) фото', 'Ви закріпили фото'],
    ['uk', 'file', {}, 'Pat закріпив(ла) файл', 'Ви закріпили файл'],
    ['uk', 'voice', {}, 'Pat закріпив(ла) голосове повідомлення', 'Ви закріпили голосове повідомлення'],
  ];
  for (const [lng, kind, body, by, me] of cases) {
    it(`${lng} ${kind}`, async () => {
      setDict(en, 'en');
      const { lang } = await import('../../i18n');
      lang.value = lng as 'en';
      try {
        const a = withView(kind, { v: 1, t: kind, ...(body as object) });
        await waitFor(() => expect(a.container.textContent).toBe(by));
        cleanup();
        const b = withView(kind, { v: 1, t: kind, ...(body as object) }, 'me');
        await waitFor(() => expect(b.container.textContent).toBe(me));
      } finally {
        lang.value = 'en';
      }
    });
  }
  it('long text is cut inside the quotes; markup stays text; a deleted / missing target falls back to "a message"', async () => {
    const a = withView('text', { v: 1, t: 'text', text: `<b>x</b>${'y'.repeat(60)}` });
    await waitFor(() => expect(a.container.textContent).toBe(`Pat pinned "<b>x</b>${'y'.repeat(32 - 8)}…"`));
    expect(a.container.querySelector('b')).toBeNull();
    cleanup();
    tgt = { seq: 3, view: { ...view(3, 'gone'), deleted: true } as MessageView };
    const b = render(<PinNote msg={pinRow()} />);
    await waitFor(() => expect(b.container.querySelector('button')).toBeTruthy());
    expect(b.container.textContent).toBe('Pat pinned a message');
  });
});

describe('grouping', () => {
  it('draws stored pin rows as service lines and skips unpin rows and unsent ones', () => {
    const items = buildItems([view(1, 'a'), pinRow({ seq: 2, clientMsgId: 'p2' }), pinRow({ seq: 3, clientMsgId: 'p3' }, false), pinRow({ seq: null, clientMsgId: 'p4' }), view(5, 'b')]).filter((i) => i.t === 'msg');
    expect(items.map((i) => (i.t === 'msg' ? i.msg.clientMsgId : ''))).toEqual(['id1', 'p2', 'id5']);
  });
});

describe('strings', () => {
  it('en / ru / uk have the same keys and exact service-line wording', () => {
    expect(Object.keys(pinStrings.ru).sort()).toEqual(Object.keys(pinStrings.en).sort());
    expect(Object.keys(pinStrings.uk).sort()).toEqual(Object.keys(pinStrings.en).sort());
    expect(pinStrings.ru.noteBy).toBe('{name} закрепил(а) сообщение');
    expect(pinStrings.ru.noteMe).toBe('Вы закрепили сообщение');
    expect(pinStrings.uk.noteBy).toBe('{name} закріпив(ла) повідомлення');
    expect(pinStrings.uk.noteMe).toBe('Ви закріпили повідомлення');
    expect(ps('titleN', { n: 2 })).toBe('Pinned message #2');
  });
});
