// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { ClientFrame } from '../api/types';
import type { Ctx } from './ctx';
import { seedEngine } from './seed.test-util';
import { TYPING_SEND_GAP_MS, TYPING_TTL_MS, TypingService } from './typing';

vi.setConfig({ testTimeout: 60_000 });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (what: string, fn: () => unknown, ms = 5000) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('timeout: ' + what);
    await sleep(10);
  }
};

/** A TypingService on a hand-made Ctx with a manual clock: expiry and the send throttle without real waiting. */
function unit(over: { kind?: 'direct' | 'group'; show?: boolean; online?: boolean; active?: boolean } = {}) {
  let now = 0;
  const timers: { at: number; fn: () => void; id: number }[] = [];
  let nextId = 1;
  const sent: ClientFrame[] = [];
  const events: string[] = [];
  const c = {
    chats: new Map([['c', { chatId: 'c', kind: over.kind ?? 'direct', state: 'active' }]]),
    session: { userId: 'me' },
    activeMembers: () => [{ userId: 'me', deviceId: 'd-me' }, { userId: 'peer', deviceId: 'd-peer' }],
    now: () => now,
    online: () => over.online ?? true,
    isActive: () => over.active ?? true,
    send: (f: ClientFrame) => (sent.push(f), true),
    events: { emit: (t: string, p: { chatId: string }) => events.push(`${t}:${p.chatId}`) },
    timers: {
      setTimeout: (fn: () => void, ms: number) => {
        const id = nextId++;
        timers.push({ at: now + ms, fn, id });
        return id;
      },
      clearTimeout: (id: unknown) => {
        const i = timers.findIndex((t) => t.id === id);
        if (i >= 0) timers.splice(i, 1);
      },
    },
  } as unknown as Ctx;
  const svc = new TypingService(c, { showPresence: over.show ?? true } as never);
  const advance = (ms: number) => {
    now += ms;
    for (const t of timers.filter((x) => x.at <= now)) {
      timers.splice(timers.indexOf(t), 1);
      t.fn();
    }
  };
  return { svc, sent, events, advance };
}

describe('TypingService', () => {
  it('shows the peer as typing until the expiry, a refresh extends it, and the end is announced', () => {
    const { svc, events, advance } = unit();
    expect(svc.isTyping('c')).toBe(false);
    svc.onFrame({ chatId: 'c', userId: 'peer' });
    expect(svc.isTyping('c')).toBe(true);
    advance(TYPING_TTL_MS - 1);
    svc.onFrame({ chatId: 'c', userId: 'peer' }); // refreshed
    advance(TYPING_TTL_MS - 1);
    expect(svc.isTyping('c')).toBe(true);
    advance(2);
    expect(svc.isTyping('c')).toBe(false);
    expect(events.at(-1)).toBe('typing:c');
  });

  it('a message from the peer ends typing, an echo of our own message does not', () => {
    const { svc } = unit();
    svc.onFrame({ chatId: 'c', userId: 'peer' });
    svc.onMessage('c', 'd-me');
    expect(svc.isTyping('c')).toBe(true);
    svc.onMessage('c', 'd-peer');
    expect(svc.isTyping('c')).toBe(false);
  });

  it('ignores frames from ourselves, from a non-member, in groups and while our own presence is off', () => {
    const a = unit();
    a.svc.onFrame({ chatId: 'c', userId: 'me' });
    a.svc.onFrame({ chatId: 'c', userId: 'stranger' });
    a.svc.onFrame({ chatId: 'nope', userId: 'peer' });
    expect(a.svc.isTyping('c')).toBe(false);
    const g = unit({ kind: 'group' });
    g.svc.onFrame({ chatId: 'c', userId: 'peer' });
    expect(g.svc.isTyping('c')).toBe(false);
    const h = unit({ show: false });
    h.svc.onFrame({ chatId: 'c', userId: 'peer' });
    expect(h.svc.isTyping('c')).toBe(false);
  });

  it('is never shown while disconnected; clear() drops it', () => {
    let online = true;
    const { svc } = unit();
    (svc as unknown as { c: { online: () => boolean } }).c.online = () => online;
    svc.onFrame({ chatId: 'c', userId: 'peer' });
    online = false;
    expect(svc.isTyping('c')).toBe(false);
    online = true;
    expect(svc.isTyping('c')).toBe(true);
    svc.clear();
    expect(svc.isTyping('c')).toBe(false);
  });

  it('sends at most one frame per gap per chat, and nothing in groups, offline, passive or with presence off', () => {
    const { svc, sent, advance } = unit();
    svc.notify('c');
    svc.notify('c');
    advance(TYPING_SEND_GAP_MS - 1);
    svc.notify('c');
    expect(sent).toEqual([{ t: 'typing', chatId: 'c' }]);
    advance(1);
    svc.notify('c');
    expect(sent).toHaveLength(2);
    for (const o of [{ kind: 'group' as const }, { online: false }, { active: false }, { show: false }]) {
      const x = unit(o);
      x.svc.notify('c');
      expect(x.sent).toEqual([]);
    }
  });
});

describe('typing in the engine', () => {
  it('a typing frame shows the peer as typing, a message from them ends it, and the user typing sends a frame', async () => {
    const sd = await seedEngine(1, { start: true });
    const { chatId, peer } = sd.chats[0]!;
    const seen: string[] = [];
    sd.e.events.on('typing', (p) => seen.push(p.chatId));
    expect(sd.e.isTyping(chatId)).toBe(false);
    sd.be.inject({ t: 'typing', chatId, userId: peer.userId });
    await waitFor('typing', () => sd.e.isTyping(chatId));
    expect(seen).toContain(chatId);
    sd.be.inject({ t: 'msg', chatId, seq: 1, from: peer.deviceId, clientMsgId: 'x', envelope: '', ts: 1 } as never);
    await waitFor('cleared by a message', () => !sd.e.isTyping(chatId));

    sd.be.inject({ t: 'typing', chatId, userId: peer.userId });
    await waitFor('typing again', () => sd.e.isTyping(chatId));
    sd.be.dropAll();
    await waitFor('cleared on disconnect', () => !sd.e.isTyping(chatId));

    await waitFor('reconnected', () => sd.e.connectionState === 'connected');
    sd.e.notifyTyping(chatId);
    await waitFor('frame sent', () => sd.be.frames.some((f) => f.t === 'typing' && f.chatId === chatId));
    await sd.e.stop();
  });
});
