// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { MemoryStore } from './memory';
import { storeConformance } from './conformance.test-util';
import { put } from './types';

storeConformance('memory', {
  open: async () => new MemoryStore(),
  reopen: async (prev) => MemoryStore.fromSnapshot((prev as MemoryStore).snapshot()),
});

describe('MemoryStore snapshot', () => {
  it('snapshot/fromSnapshot restores an independent copy', async () => {
    const a = new MemoryStore();
    await a.apply([put('settings', { key: 'x', value: 1 })]);
    const snap = a.snapshot();
    await a.apply([put('settings', { key: 'x', value: 2 })]);
    const b = MemoryStore.fromSnapshot(snap);
    expect(await b.getSetting('x')).toBe(1);
    expect(await a.getSetting('x')).toBe(2);
  });
});
