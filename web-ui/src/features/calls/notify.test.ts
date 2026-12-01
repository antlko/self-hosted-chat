import { afterEach, describe, expect, it, vi } from 'vitest';
import { closeRingNotifications, showRingNotification } from './notify';

function fakeWorker(initial: { tag: string; at?: number }[]) {
  const list: { tag: string; data: { t: string; at?: number | undefined }; closed: boolean }[] = initial.map((n) => ({ tag: n.tag, data: { t: 'c', at: n.at }, closed: false }));
  const reg = {
    showNotification: vi.fn(async (_t: string, o: { tag: string; data: unknown }) => void list.push({ tag: o.tag, data: o.data as { t: string; at?: number }, closed: false })),
    getNotifications: vi.fn(async (f?: { tag?: string }) => list.filter((n) => !n.closed && (!f?.tag || n.tag === f.tag)).map((n) => ({ data: n.data, close: () => void (n.closed = true) }))),
  };
  Object.defineProperty(navigator, 'serviceWorker', { value: { getRegistration: async () => reg }, configurable: true });
  return { list, reg };
}
afterEach(() => void Reflect.deleteProperty(navigator, 'serviceWorker'));

describe('call notification helper', () => {
  it('boot with no ring closes every chat-c notification and leaves message notifications alone', async () => {
    const w = fakeWorker([{ tag: 'chat-c', at: Date.now() }, { tag: 'chat-c' }, { tag: 'chat-m' }]);
    await closeRingNotifications();
    expect(w.reg.getNotifications).toHaveBeenCalledWith({ tag: 'chat-c' });
    expect(w.list.map((n) => n.closed)).toEqual([true, true, false]);
  });

  it('a show right after a boot close is not closed by it (operations run in order)', async () => {
    const w = fakeWorker([]);
    void closeRingNotifications();
    await showRingNotification();
    expect(w.list.filter((n) => !n.closed)).toHaveLength(1);
  });

  it('without a service worker nothing throws', async () => {
    await expect(closeRingNotifications()).resolves.toBeUndefined();
    await expect(showRingNotification()).resolves.toBeUndefined();
  });
});
