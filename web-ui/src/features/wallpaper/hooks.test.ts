import { describe, expect, it, vi } from 'vitest';
import { boot, setEngineForTests } from '../../app/state';
import type { Engine } from '../../engine';

const forget = vi.fn(async () => undefined);
const dropAll = vi.fn(async () => undefined);
const applyBatch = vi.fn(async () => undefined);
vi.mock('./instance', () => ({ wallpapers: { forget, dropAll } }));
vi.mock('./sync', () => ({ applyBatch }));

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
    // only `stored` batches that contain a wallpaper row reach the lazy sync module
    listener!('stored', { chatId: 'c1', messages: [{ kind: 'text' }, { kind: 'photo' }] });
    await new Promise((r) => setTimeout(r, 10));
    expect(applyBatch).not.toHaveBeenCalled();
    const msgs = [{ kind: 'text' }, { kind: 'wallpaper', seq: 3 }];
    listener!('stored', { chatId: 'c1', messages: msgs });
    await vi.waitFor(() => expect(applyBatch).toHaveBeenCalledWith('c1', msgs));
    expect(applyBatch).toHaveBeenCalledTimes(1);
    await wipe!();
    expect(dropAll).toHaveBeenCalledTimes(1);
  });
});
