import { act, cleanup, render, waitFor } from '@testing-library/preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setEngineForTests } from '../../app/state';
import type { ChatSummary, Engine, MessageView } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { MessageList } from './MessageList';
import { jumpToMessage } from './reply';

const msg = (seq: number, id: string): MessageView =>
  ({ key: `c:${seq}`, chatId: 'c', seq, clientMsgId: id, senderUserId: 'u1', outgoing: false, ts: 1_700_000_000_000 + seq, kind: 'text', body: { v: 1, t: 'text', text: `m${seq}` }, state: 'ok' }) as unknown as MessageView;
const chat = { chatId: 'c', kind: 'direct', state: 'active', title: 'T', members: [], blockedBy: [], unread: 0 } as unknown as ChatSummary;

afterEach(() => cleanup());

describe('jump to the original', () => {
  it('stops when the list unmounts while the original is being looked up', async () => {
    setDict(en, 'en');
    let release!: (m: MessageView) => void;
    const loadBefore = vi.fn(async () => ({ messages: [], hasMore: false }));
    const loadLatest = vi.fn(async () => ({ messages: [msg(10, 'new')], hasMore: false }));
    setEngineForTests({
      loadLatest,
      loadBefore,
      findMessage: () => new Promise((r) => (release = r)),
      subscribe: () => () => undefined,
      reportViewed: vi.fn(),
      getChat: () => chat,
    } as unknown as Engine);
    const { unmount } = render(<MessageList chat={chat} apiRef={{ current: null }} />);
    await waitFor(() => expect(loadLatest).toHaveBeenCalled());
    const p = jumpToMessage('c', 'old');
    await waitFor(() => expect(release).toBeTypeOf('function'));
    await act(async () => unmount()); // act flushes the effect cleanups
    release(msg(2, 'old'));
    expect(await p).toBe(false);
    expect(loadBefore).not.toHaveBeenCalled();
  });
});
