import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setEngineForTests } from '../../app/state';
import type { Engine, MessageView } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { OverlayHost, initOverlays, overlays } from '../../ui/overlays';
import { replies, replyOf, startReply } from '../messages/reply';

const s = { photos: vi.fn(), file: vi.fn(), voice: vi.fn() };
vi.mock('./sender', () => ({ sender: () => s }));

import { openPreview } from './Preview';

const target = { key: 'c:1', chatId: 'c', seq: 1, clientMsgId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', senderUserId: 'ann', outgoing: false, ts: 1, kind: 'text', body: { v: 1, t: 'text', text: 'hi' }, state: 'ok' } as unknown as MessageView;
const ref = { id: target.clientMsgId, from: 'ann', seq: 1 };

beforeEach(() => {
  setDict(en, 'en');
  initOverlays();
  replies.value = {};
  for (const f of Object.values(s)) f.mockReset();
  setEngineForTests({ getChat: () => ({ members: [{ userId: 'ann', name: 'Ann', self: false }] }), subscribe: () => () => undefined } as unknown as Engine);
});
afterEach(() => {
  cleanup();
  overlays.value = [];
});

const file = (n: string) => new File(['x'], n, { type: 'text/plain' });
const submit = async () => {
  render(<OverlayHost />);
  fireEvent.click(await screen.findByRole('button', { name: en['chat.send'] }));
};

describe('the pending reply goes with attachments', () => {
  it('a file sent while a reply is pending carries it, and the bar is cleared', async () => {
    startReply(target);
    openPreview({ chatId: 'c', files: [file('a.txt')], mode: 'file' });
    await submit();
    await waitFor(() => expect(s.file).toHaveBeenCalledTimes(1));
    expect(s.file.mock.calls[0]![3]).toEqual({ reply: ref });
    expect(replyOf('c')).toBeUndefined();
  });

  it('several files: only the first message quotes; no reply means no extras', async () => {
    startReply(target);
    openPreview({ chatId: 'c', files: [file('a.txt'), file('b.txt')], mode: 'file' });
    await submit();
    await waitFor(() => expect(s.file).toHaveBeenCalledTimes(2));
    expect(s.file.mock.calls[0]![3]).toEqual({ reply: ref });
    expect(s.file.mock.calls[1]![3]).toEqual({});
  });

  it('nothing pending: extras are empty', async () => {
    openPreview({ chatId: 'c', files: [file('a.txt')], mode: 'file' });
    await submit();
    await waitFor(() => expect(s.file).toHaveBeenCalled());
    expect(s.file.mock.calls[0]![3]).toEqual({});
  });

  it('when queuing throws, the bar is restored', async () => {
    startReply(target);
    s.file.mockImplementation(() => {
      throw new Error('boom');
    });
    openPreview({ chatId: 'c', files: [file('a.txt')], mode: 'file' });
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const onErr = (e: ErrorEvent) => e.preventDefault();
    addEventListener('error', onErr);
    await submit();
    await waitFor(() => expect(s.file).toHaveBeenCalled());
    expect(replyOf('c')?.ref).toEqual(ref);
    removeEventListener('error', onErr);
    err.mockRestore();
  });
});
