import { describe, expect, it, vi } from 'vitest';
import { runLockCleanup } from '../../app/lockCleanup';

let finish!: (s: unknown) => void;
vi.mock('./state', async (orig) => ({
  ...(await orig<typeof import('./state')>()),
  serviceIfLoaded: () => ({ snippetOf: () => new Promise((r) => (finish = r)) }),
}));

import { loadSnippet, snippetCacheSize } from './Results';

const q = {} as never;
const snip = { segs: [{ text: 'SECRET-TEXT', hit: false }], leading: false, trailing: false };

describe('search snippets and the app lock', () => {
  it('a snippet read that finishes after the lock is not cached', async () => {
    const p = loadSnippet('k', { chatId: 'c', seq: 1 }, q, false)!;
    runLockCleanup();
    finish(snip);
    expect(await p).toBeNull();
    expect(snippetCacheSize()).toBe(0);
  });
  it('without a lock it is cached', async () => {
    const p = loadSnippet('k2', { chatId: 'c', seq: 2 }, q, false)!;
    finish(snip);
    expect(await p).toBe(snip);
    expect(snippetCacheSize()).toBe(1);
  });
});
