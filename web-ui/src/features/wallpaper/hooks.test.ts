import { describe, expect, it, vi } from 'vitest';
import { boot, setEngineForTests } from '../../app/state';
import type { Engine } from '../../engine';

const forget = vi.fn(async () => undefined);
const dropAll = vi.fn(async () => undefined);
vi.mock('./instance', () => ({ wallpapers: { forget, dropAll } }));

describe('wallpaper cleanup hooks (initial-bundle entry)', () => {
  it('chatDeleted forgets that chat only; the wipe hook drops the database', async () => {
    let listener: ((t: string, p: unknown) => void) | undefined;
    let wipe: (() => unknown) | undefined;
    setEngineForTests({
      subscribe: (l: typeof listener) => ((listener = l), () => undefined),
      onWipe: (h: () => unknown) => ((wipe = h), () => undefined),
    } as unknown as Engine);
    await import('./index');
    boot.value = 'ready';
    expect(listener && wipe).toBeTruthy();
    listener!('chats', {});
    listener!('chatDeleted', { chatId: 'c1', mediaIds: [] });
    await vi.waitFor(() => expect(forget).toHaveBeenCalledTimes(1));
    expect(forget).toHaveBeenCalledWith('c1');
    await wipe!();
    expect(dropAll).toHaveBeenCalledTimes(1);
  });
});
