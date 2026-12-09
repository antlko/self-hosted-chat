import { cleanup, fireEvent, render, screen } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDLE, type CallState } from '../../calls/types';

const h = vi.hoisted(() => ({ state: null as unknown as { value: CallState }, open: vi.fn() }));
vi.mock('./core', async () => {
  const { signal: sig } = await import('@preact/signals');
  const { IDLE: idle } = await import('../../calls/types');
  h.state = sig({ ...idle });
  return { callState: h.state, manager: () => ({ hangup: vi.fn(), setMuted: vi.fn(), setCameraOff: vi.fn(), flipCamera: vi.fn() }) };
});
vi.mock('./CallInfo', () => ({ openCallInfo: h.open }));

import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { CallScreen } from './CallScreen';

const st = (p: Partial<CallState>): void => {
  h.state.value = { ...IDLE, callId: 'cid', chatId: 'chat1', ...p };
};
beforeEach(() => {
  setDict(en, 'en');
  h.open.mockClear();
});
afterEach(cleanup);

describe('info button on the call screen', () => {
  it('shown while connecting / active / reconnecting, labelled, opens the card for the running call', () => {
    for (const phase of ['connecting', 'active', 'reconnecting'] as const) {
      st({ phase, video: true, outgoing: false });
      const r = render(<CallScreen />);
      const b = screen.getByRole('button', { name: 'Call details' });
      fireEvent.click(b);
      expect(h.open).toHaveBeenLastCalledWith({ chatId: 'chat1', callId: 'cid', video: true, outgoing: false });
      r.unmount();
    }
  });
  it('not shown while ringing, incoming or ended (nothing to show yet)', () => {
    for (const phase of ['outgoing', 'incoming', 'ended'] as const) {
      st({ phase });
      const r = render(<CallScreen />);
      expect(screen.queryByRole('button', { name: 'Call details' })).toBeNull();
      r.unmount();
    }
  });
});
