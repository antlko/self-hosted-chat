import { beforeEach, describe, expect, it, vi } from 'vitest';

const { lock, fakeState } = vi.hoisted(() => ({ lock: vi.fn(async () => undefined), fakeState: { value: 'starting', peek() { return this.value; } } }));
vi.mock('./state', () => ({
  serviceIfLoaded: () => ({ state: fakeState, lock, flushNow: async () => undefined }),
  getService: () => new Promise(() => undefined),
}));
vi.mock('./ChatSearch', () => ({ ChatSearchButton: () => null }));
vi.mock('./GlobalSearch', () => ({ GlobalSearchField: () => null }));
vi.mock('./wipe', () => ({ installWipe: () => undefined }));
vi.mock('./search.css', () => ({}));
vi.mock('../../search/storage', () => ({ deleteIdbIndex: async () => undefined }));

import { boot, tabState } from '../../app/state';
import './index';

beforeEach(() => {
  lock.mockClear();
  boot.value = 'ready';
  tabState.value = 'active';
});

describe('search index follows the app lock', () => {
  it.each(['ready', 'starting'])('locking while the service is %s locks it (the index key must not stay alive)', (st) => {
    fakeState.value = st;
    boot.value = 'locked';
    expect(lock).toHaveBeenCalledTimes(1);
  });
  it('a service that is off or already locked is left alone', () => {
    fakeState.value = 'locked';
    boot.value = 'locked';
    expect(lock).not.toHaveBeenCalled();
  });
});
