import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MessageView } from '../../engine';
import type { VoiceBody } from '../../engine/body';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { mediaCache, purgeMedia } from '../../media/cache';
import { player } from '../../media/player';

vi.mock('./net', () => ({ fetchMediaBlob: async () => new Blob(['v']), limited: <T,>(f: () => Promise<T>) => f() }));

import { VoiceBubble } from './VoiceBubble';

const voice = (mediaId: string): MessageView =>
  ({ key: mediaId, kind: 'voice', body: { t: 'voice', mediaId, mime: 'audio/mp4', duration: 5, waveform: [], size: 1, key: 'k', ct: 'c' } as unknown as VoiceBody }) as unknown as MessageView;

beforeEach(() => {
  setDict(en, 'en');
  let n = 0;
  Object.assign(URL, { createObjectURL: () => `blob:t/${++n}`, revokeObjectURL: () => undefined });
  Object.assign(HTMLMediaElement.prototype, {
    pause(this: HTMLMediaElement) {
      this.dispatchEvent(new Event('pause'));
    },
    play(this: HTMLMediaElement) {
      this.dispatchEvent(new Event('playing'));
      return Promise.resolve();
    },
    load: () => undefined,
    canPlayType: () => 'maybe',
  });
});
afterEach(() => {
  cleanup();
  mediaCache.clear();
  player().reset();
  vi.restoreAllMocks();
});

describe('voice bubble and the media cache', () => {
  it('replaying (A, B, A, B, A) takes one cache reference per mounted bubble and gives it back once', async () => {
    const retain = vi.spyOn(mediaCache, 'retain');
    const release = vi.spyOn(mediaCache, 'release');
    render(
      <>
        <VoiceBubble msg={voice('va')} />
        <VoiceBubble msg={voice('vb')} />
      </>,
    );
    const [a, b] = screen.getAllByRole('button', { name: en['voice.play'] });
    for (const [btn, id] of [[a!, 'va'], [b!, 'vb'], [a!, 'va'], [b!, 'vb'], [a!, 'va']] as const) {
      fireEvent.click(btn);
      await waitFor(() => expect(player().state.value).toMatchObject({ id, playing: true }));
    }
    expect(retain.mock.calls.filter((c) => c[0] === 'va')).toHaveLength(1);
    expect(retain.mock.calls.filter((c) => c[0] === 'vb')).toHaveLength(1);
    cleanup();
    await waitFor(() => expect(release.mock.calls.filter((c) => c[0] === 'va')).toHaveLength(1));
    expect(release.mock.calls.filter((c) => c[0] === 'vb')).toHaveLength(1);
  });

  it('a bubble that never played does not release a reference it never took', async () => {
    await new Promise((r) => setTimeout(r, 30)); // let the previous test's unmount effects finish
    const release = vi.spyOn(mediaCache, 'release');
    render(<VoiceBubble msg={voice('vz')} />);
    cleanup();
    await new Promise((r) => setTimeout(r, 30));
    expect(release).not.toHaveBeenCalled();
  });

  it('deleting the message that is playing stops the player', async () => {
    render(<VoiceBubble msg={voice('vp')} />);
    fireEvent.click(screen.getByRole('button', { name: en['voice.play'] }));
    await waitFor(() => expect(player().state.value.id).toBe('vp'));
    purgeMedia('vp');
    expect(player().state.value.id).toBeNull();
    expect(mediaCache.has('vp')).toBe(false);
  });
});
