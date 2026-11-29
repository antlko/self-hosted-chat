import { beforeEach, describe, expect, it, vi } from 'vitest';
import { boot, setEngineForTests } from '../../app/state';
import type { Engine, EngineEvents } from '../../engine';
import { Emitter } from '../../engine/util';

const purged: string[] = [];
vi.mock('../../media/cache', () => ({ purgeMedia: (id: string) => purged.push(id) }));

describe('decrypted media of deleted messages and deleted chats is purged', () => {
  beforeEach(() => {
    purged.length = 0;
  });
  it('purges on `deleted` and on `chatDeleted`', async () => {
    const ev = new Emitter<EngineEvents>();
    setEngineForTests({ subscribe: (l: (t: string, p: unknown) => void) => ev.onAny(l as never) } as unknown as Engine);
    await import('./purge');
    boot.value = 'ready';
    ev.emit('deleted', { chatId: 'c', mode: 'me', seqs: [1], clientMsgIds: ['x'], mediaIds: ['m1'] });
    ev.emit('chatDeleted', { chatId: 'c', mediaIds: ['m2', 'm3'] });
    ev.emit('chats', { chatIds: ['c'] });
    expect(purged).toEqual(['m1', 'm2', 'm3']);
  });
});
