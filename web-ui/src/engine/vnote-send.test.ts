import { describe, expect, it, vi } from 'vitest';
import type { VnoteBody } from './body';
import { sendVnote } from './cards';
import type { Engine } from './engine';

const ID = '00000000-0000-4000-8000-000000000001';
const base: VnoteBody = { v: 1, t: 'vnote', mediaId: ID, key: 'A'.repeat(43), noncePrefix: 'B'.repeat(11), ctSha256: 'C'.repeat(43), mime: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', size: 5_000_000, duration: 12.3, side: 480, thumb: 'AAAA' };
const fake = () => {
  const enqueueBody = vi.fn(async () => 'cm1');
  return { e: { enqueueBody } as unknown as Engine, enqueueBody };
};

describe('sendVnote validates with the receiver decoder before queueing', () => {
  it('queues a valid body (with reply / fwd extras) unchanged', async () => {
    const { e, enqueueBody } = fake();
    const reply = { id: ID, from: 'u' + 'a'.repeat(20), seq: 3 };
    await expect(sendVnote(e, 'c1', { ...base, reply, fwd: { name: 'Bob' } })).resolves.toBe('cm1');
    expect(enqueueBody).toHaveBeenCalledWith('c1', expect.objectContaining({ t: 'vnote', duration: 12.3, side: 480, reply: expect.anything(), fwd: { name: 'Bob' } }));
  });
  it.each([
    ['too big', { size: 24 * 1024 * 1024 + 1 }],
    ['too long', { duration: 151 }],
    ['negative duration', { duration: -1 }],
    ['side too small', { side: 95 }],
    ['side too large', { side: 721 }],
    ['non-integer side', { side: 480.5 }],
    ['not a video mime', { mime: 'audio/mp4' }],
    ['unsafe codecs', { mime: 'video/mp4;codecs=<x>' }],
    ['bad key', { key: 'short' }],
    ['bad media id', { mediaId: 'nope' }],
    ['bad reply', { reply: { id: 'x' } }],
  ])('rejects %s and queues nothing', async (_n, patch) => {
    const { e, enqueueBody } = fake();
    await expect(sendVnote(e, 'c1', { ...base, ...patch } as never)).rejects.toMatchObject({ code: 'BAD_ARGUMENT' });
    expect(enqueueBody).not.toHaveBeenCalled();
  });
  it('rejects a body of another kind', async () => {
    const { e, enqueueBody } = fake();
    await expect(sendVnote(e, 'c1', { ...base, t: 'voice' } as never)).rejects.toBeTruthy();
    expect(enqueueBody).not.toHaveBeenCalled();
  });
});
