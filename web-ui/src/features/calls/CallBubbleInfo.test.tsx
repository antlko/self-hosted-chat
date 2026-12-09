import { cleanup, fireEvent, render, screen } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MessageView } from '../../engine';

const h = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock('./CallInfo', () => ({ openCallInfo: h.open }));

import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { CallBubble } from './CallBubble';
import { recordOutcome, resetLogCache } from './log';

const msg = (o: Partial<MessageView> = {}): MessageView =>
  ({ kind: 'call', chatId: 'chat1', outgoing: true, body: { v: 1, t: 'call', callId: 'cid', callKey: 'k', video: false }, ...o }) as unknown as MessageView;

beforeEach(() => {
  setDict(en, 'en');
  localStorage.clear();
  resetLogCache();
  h.open.mockClear();
});
afterEach(cleanup);

describe('call bubble opens the call details', () => {
  it('is a labelled button; a click opens the card for this chat and call', async () => {
    recordOutcome('cid', { reason: 'hangup', outgoing: true, durationMs: 83_000 });
    render(<CallBubble msg={msg()} />);
    const b = screen.getByRole('button', { name: /Call details/ });
    expect(b.getAttribute('aria-label')).toBe('Voice call · 1:23. Call details');
    expect(b.tabIndex).toBe(0);
    fireEvent.click(b);
    await vi.waitFor(() => expect(h.open).toHaveBeenCalledWith({ chatId: 'chat1', callId: 'cid', video: false, outgoing: true }));
  });
  it('keyboard: Enter and Space open it, other keys do not', async () => {
    render(<CallBubble msg={msg({ body: { v: 1, t: 'call', callId: 'cid', callKey: 'k', video: true } as never })} />);
    const b = screen.getByRole('button');
    fireEvent.keyDown(b, { key: 'a' });
    fireEvent.keyDown(b, { key: 'Enter' });
    fireEvent.keyDown(b, { key: ' ' });
    await vi.waitFor(() => expect(h.open).toHaveBeenCalledTimes(2));
    expect(h.open.mock.calls[0]![0]).toMatchObject({ video: true });
  });
  it('the old look stays: icon, text and the missed-call colour', () => {
    recordOutcome('cid', { reason: 'missed', outgoing: false, durationMs: 0 });
    const r = render(<CallBubble msg={msg({ outgoing: false })} />);
    expect(screen.getByText('Missed call')).toBeTruthy();
    const el = r.container.querySelector('.call-bubble') as HTMLElement;
    expect(el.dataset.outcome).toBe('missed');
    expect(el.style.color).toBe('var(--danger)');
    expect(el.querySelector('svg')).toBeTruthy();
  });
});
