// @vitest-environment node
/** The per-chat outbox index must answer exactly what the old whole-outbox scans answered (same rows, same ordinal order, same per-chat gating). */
import { describe, expect, it } from 'vitest';
import type { OutboxRecord } from '../store/types';
import { OutboxMap, mergeByOrdinal } from './outbox-index';

function rec(id: string, chatId: string, ordinal: number, o: Partial<OutboxRecord> = {}): OutboxRecord {
  return { clientMsgId: id, chatId, ordinal, envelope: new Uint8Array(0), body: { v: 1, t: 'text', text: id }, createdAt: 0, state: 'pending', attempts: 0, ...o };
}

/** Deterministic PRNG (mulberry32). */
function rng(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('OutboxMap', () => {
  it('matches a naive scan after any sequence of set / replace / delete / clear', async () => {
    const r = rng(7);
    const m = new OutboxMap();
    const model = new Map<string, OutboxRecord>();
    const chats = ['a', 'b', 'c', 'd'];
    let ordinal = 0;
    const check = async (): Promise<void> => {
      for (const chat of chats) {
        const mine = [...model.values()].filter((o) => o.chatId === chat).sort((x, y) => x.ordinal - y.ordinal);
        expect(m.chatItems(chat).map((o) => o.clientMsgId)).toEqual(mine.map((o) => o.clientMsgId));
        expect(m.hasUnsealed(chat)).toBe(mine.some((o) => o.unsealed));
      }
      const want = [...model.values()].filter((o) => o.state === 'pending' && !o.unsealed).sort((x, y) => x.ordinal - y.ordinal).map((o) => o.clientMsgId);
      const got: string[] = [];
      await mergeByOrdinal(m.sendableByChat(), (o) => (got.push(o.clientMsgId), true));
      expect(got).toEqual(want); // global ordinal order, every sendable row exactly once
      expect(m.size).toBe(model.size);
    };
    for (let step = 0; step < 600; step++) {
      const x = r();
      if (x < 0.5) {
        const id = 'm' + Math.floor(r() * 40);
        // a re-set of an existing id may move it to another state / unsealed flag (records are replaced, never mutated)
        const prev = model.get(id);
        const next = rec(id, prev?.chatId ?? chats[Math.floor(r() * chats.length)]!, prev?.ordinal ?? ++ordinal, { state: r() < 0.3 ? 'failed' : 'pending', unsealed: r() < 0.3 ? true : undefined });
        m.set(id, next);
        model.set(id, next);
      } else if (x < 0.95) {
        const id = 'm' + Math.floor(r() * 40);
        expect(m.delete(id)).toBe(model.delete(id));
      } else {
        m.clear();
        model.clear();
      }
      await check();
    }
  });

  it('the cached lists are snapshots: a change replaces them, an iteration in progress is not disturbed', () => {
    const m = new OutboxMap();
    m.set('1', rec('1', 'a', 1));
    m.set('2', rec('2', 'a', 2));
    const before = m.chatItems('a');
    m.set('3', rec('3', 'a', 3));
    expect(before.map((o) => o.clientMsgId)).toEqual(['1', '2']);
    expect(m.chatItems('a').map((o) => o.clientMsgId)).toEqual(['1', '2', '3']);
    expect(m.chatItems('a')).toBe(m.chatItems('a')); // cached until the chat changes
    m.set('9', rec('9', 'b', 9));
    expect(m.chatItems('a')).toBe(m.chatItems('a'));
  });
});

describe('mergeByOrdinal', () => {
  const lists = (): OutboxRecord[][] => [
    [rec('a1', 'a', 1), rec('a4', 'a', 4), rec('a6', 'a', 6)],
    [rec('b2', 'b', 2), rec('b3', 'b', 3), rec('b7', 'b', 7)],
    [rec('c5', 'c', 5)],
  ];
  it('walks several chats in global ordinal order', async () => {
    const got: string[] = [];
    await mergeByOrdinal(lists(), (o) => (got.push(o.clientMsgId), true));
    expect(got).toEqual(['a1', 'b2', 'b3', 'a4', 'c5', 'a6', 'b7']);
  });
  it('false drops the REST of that chat only (a chat that is backed off or closed); other chats continue', async () => {
    const got: string[] = [];
    await mergeByOrdinal(lists(), (o) => {
      got.push(o.clientMsgId);
      return o.clientMsgId !== 'b2';
    });
    expect(got).toEqual(['a1', 'b2', 'a4', 'c5', 'a6']);
  });
  it('"stop" ends the walk (the send window is full)', async () => {
    const got: string[] = [];
    await mergeByOrdinal(lists(), (o) => (got.push(o.clientMsgId), got.length === 3 ? 'stop' : true));
    expect(got).toEqual(['a1', 'b2', 'b3']);
  });
  it('an empty input is fine', async () => {
    await mergeByOrdinal([], () => {
      throw new Error('never');
    });
  });
});
