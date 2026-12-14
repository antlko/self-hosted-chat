import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatSummary, Engine, MessageView } from '../engine';
import { clearReplyState, cachedQuote, replies, resolveQuote, startReply } from '../features/messages/reply';
import { openMenu, menu } from '../features/messages/actions';
import { jump, output, phase, query } from '../features/search/state';
import '../features/search/global';
import { mediaCache } from '../media/cache';
import { player } from '../media/player';
import { sendViews } from '../media/sendstate';
import { overlays, openOverlay } from '../ui/overlays';
import { toasts, toast } from './toast';
import { chats, mergeChats, setEngineForTests, wire } from './state';

const chat = (over: Partial<ChatSummary> = {}): ChatSummary =>
  ({ chatId: 'c1', kind: 'direct', state: 'active', name: null, title: 'SECRET-TITLE', role: 'member', unread: 0, lastActivityTs: 1, lastMessage: { kind: 'text', preview: 'SECRET-PREVIEW', ts: 1, outgoing: false }, members: [], waitingForJoin: false, blockedBy: [], syncStalled: false, draft: 'SECRET-DRAFT', archived: false, ...over }) as ChatSummary;

const msg = { chatId: 'c1', clientMsgId: 'm1', senderUserId: 'u1', seq: 1, kind: 'text', body: { t: 'text', text: 'SECRET-TEXT' }, state: 'ok', deleted: false } as unknown as MessageView;

type Listener = (type: string, p: unknown) => void;
let listeners: Listener[] = [];
const listener: Listener = (type, p) => listeners.forEach((l) => l(type, p)); // app/state and the quote resolver both subscribe
let revoked: string[] = [];
let made = 0;
let paused = 0;
let loaded = 0;

beforeEach(() => {
  listeners = [];
  revoked = [];
  made = 0;
  paused = 0;
  loaded = 0;
  Object.assign(URL, {
    createObjectURL: () => `blob:test/${++made}`,
    revokeObjectURL: (u: string) => revoked.push(u),
  });
  Object.assign(HTMLMediaElement.prototype, {
    pause: () => paused++,
    play: () => Promise.resolve(),
    load: () => loaded++,
  });
  const stub = {
    subscribe: (fn: Listener) => {
      listeners.push(fn);
      return () => undefined;
    },
    getChat: () => chat(),
    findMessage: async () => msg,
    listChats: () => [chat()],
    getChatFolders: () => ({ pins: [], folders: [] }),
  };
  setEngineForTests(stub as unknown as Engine);
  wire(stub as unknown as Engine);
});
afterEach(() => {
  mediaCache.clear();
  overlays.value = [];
  vi.restoreAllMocks();
});

describe('Lock now leaves nothing decrypted in the UI layer', () => {
  it('the session event "locked" pauses and drops the audio, revokes media URLs and clears every plaintext holder', async () => {
    // a playing voice message
    const url = mediaCache.put('voice-1', new Blob(['x']));
    const pl = player();
    await pl.play('voice-1', url, 5);
    const el = (pl as unknown as { a: HTMLAudioElement }).a;
    expect(el.getAttribute('src')).toContain('blob:');
    mediaCache.put('photo-1', new Blob(['y']));
    // titles, previews, drafts
    const first = chat();
    chats.value = mergeChats([], [first]);
    expect(mergeChats(chats.value, [chat()])[0]).toBe(first); // unchanged chat keeps its object (sigs filled)
    // reply bar, quote cache, action menu, open layers, search state, toast, upload tray
    startReply(msg);
    await resolveQuote('c1', { id: 'm1', from: 'u1', seq: 1 });
    expect(cachedQuote('c1', { id: 'm1', from: 'u1', seq: 1 })?.state).toBe('ok');
    openMenu(msg, { x: 1, y: 1 }, null);
    openOverlay({ id: 'x', label: 'x', render: () => null });
    query.value = 'SECRET-QUERY';
    output.value = { text: 'q', query: {} as never, rows: [{ chatId: 'c1', seq: 1, ts: 1, score: 1 }], total: 1, fuzzy: false };
    phase.value = 'done';
    jump.value = { chatId: 'c1', seq: 1, query: 'q', n: 1 };
    toast('SECRET-NAME joined');
    const cancel = vi.fn();
    sendViews.value = [{ id: 's', chatId: 'c1', kind: 'file', count: 1, progress: 0, state: 'uploading', cancel, retry: () => undefined, name: 'SECRET-FILE' }];

    listener('session', { state: 'locked' });

    expect(paused).toBeGreaterThan(0);
    expect(el.getAttribute('src')).toBe(''); // the element no longer points at the (now revoked) blob
    expect(loaded).toBeGreaterThan(0);
    expect(pl.state.value.id).toBeNull();
    expect(pl.state.value.playing).toBe(false);
    expect(mediaCache.size).toBe(0);
    expect(revoked).toEqual(expect.arrayContaining([url, 'blob:test/2']));
    expect(chats.value).toEqual([]);
    expect(mergeChats([], [chat()])[0]).not.toBe(first);
    expect(replies.value).toEqual({});
    expect(cachedQuote('c1', { id: 'm1', from: 'u1', seq: 1 })).toBeUndefined();
    expect(menu.value).toBeNull();
    expect(overlays.value).toEqual([]);
    expect(query.value).toBe('');
    expect(output.value).toBeNull();
    expect(phase.value).toBe('idle');
    expect(jump.value).toBeNull();
    expect(toasts.value).toEqual([]);
    expect(cancel).toHaveBeenCalled();
    expect(sendViews.value).toEqual([]);
  });

  it('a download that finishes after the lock does not put its blob back', async () => {
    let finish!: (b: Blob) => void;
    const pending = mediaCache.load('late', () => new Promise<Blob>((r) => (finish = r)));
    listener('session', { state: 'locked' });
    finish(new Blob(['z']));
    await expect(pending).rejects.toMatchObject({ code: 'canceled' });
    expect(mediaCache.has('late')).toBe(false);
    expect(made).toBe(0);
  });

  it('a tab that goes passive (another tab took over) cleans up too; becoming active does not', () => {
    mediaCache.put('keep2', new Blob(['x']));
    chats.value = mergeChats([], [chat()]);
    listener('tabState', { state: 'active' });
    expect(mediaCache.has('keep2')).toBe(true);
    listener('tabState', { state: 'passive' });
    expect(mediaCache.size).toBe(0);
    expect(chats.value).toEqual([]);
  });

  it('other session states do not clean up', () => {
    mediaCache.put('keep', new Blob(['x']));
    listener('session', { state: 'ready' });
    expect(mediaCache.has('keep')).toBe(true);
  });

  it('clearReplyState is idempotent', () => {
    clearReplyState();
    clearReplyState();
    expect(replies.value).toEqual({});
  });
});
