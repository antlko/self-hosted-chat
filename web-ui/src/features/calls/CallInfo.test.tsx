import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { act } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StatsAgg, buildSummary, type CallSummary } from '../../calls/callinfo';
import { IDLE, type CallState } from '../../calls/types';

const h = vi.hoisted(() => ({
  state: null as unknown as { value: CallState },
  live: null as CallSummary | null,
  sample: vi.fn(),
  mgr: null as unknown as { sample: () => Promise<void>; liveSummary: () => CallSummary | null },
}));
vi.mock('./core', async () => {
  const { signal: sig } = await import('@preact/signals');
  const { IDLE: idle } = await import('../../calls/types');
  h.state = sig({ ...idle });
  h.mgr = {
    sample: () => (h.sample(), Promise.resolve()),
    liveSummary: () => h.live,
  };
  return { callState: h.state, manager: () => h.mgr };
});
vi.mock('./infoinstance', () => ({ callInfo: { get: vi.fn() } }));

import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { CallInfoCard, SummaryView, type InfoTarget } from './CallInfo';
import { recordOutcome, resetLogCache } from './log';

const T: InfoTarget = { chatId: 'chat1', callId: 'cid', video: false, outgoing: true };
const rep = (rtt: number, lost = 0): { forEach(cb: (v: Record<string, unknown>) => void): void } => ({
  forEach: (cb) =>
    [
      { id: 'T', type: 'transport', selectedCandidatePairId: 'P', dtlsCipher: 'TLS_AES_128_GCM_SHA256', srtpCipher: 'AES_CM_128_HMAC_SHA1_80', tlsVersion: 'FEFD' },
      { id: 'P', type: 'candidate-pair', localCandidateId: 'L', remoteCandidateId: 'R', currentRoundTripTime: rtt },
      { id: 'L', type: 'local-candidate', candidateType: 'relay', relayProtocol: 'tls' },
      { id: 'R', type: 'remote-candidate', candidateType: 'host' },
      { id: 'IA', type: 'inbound-rtp', kind: 'audio', codecId: 'C', bytesReceived: 1, packetsReceived: 100 - lost, packetsLost: lost, jitter: 0.004 },
      { id: 'C', type: 'codec', mimeType: 'audio/opus' },
    ].forEach(cb),
});
const mkSum = (o: Partial<CallSummary> = {}, rtt = 0.042): CallSummary => {
  const a = new StatsAgg();
  a.add(rep(rtt), 0);
  return { ...buildSummary(a, { now: 100_000, video: false, outgoing: true, startedAt: 40_000, end: 'hangup', pinned: true, restarts: 1, connMs: 900, rec: undefined }), ...o };
};
const store = (v: CallSummary | null) => ({ get: vi.fn().mockResolvedValue(v) });

beforeEach(() => {
  setDict(en, 'en');
  localStorage.clear();
  resetLogCache();
  h.state.value = { ...IDLE };
  h.live = null;
  h.sample.mockClear();
});
afterEach(cleanup);

describe('Call details card', () => {
  it('a finished call: friendly summary first (lock line, path, ping + quality word, duration), technical details collapsed', async () => {
    render(<CallInfoCard target={T} close={() => undefined} store={store(mkSum())} />);
    expect(await screen.findByText('Encrypted between your devices')).toBeTruthy();
    expect(screen.getByText('Through a relay server')).toBeTruthy();
    expect(screen.getByText('Ping 42 ms')).toBeTruthy();
    expect(screen.getByText('Excellent')).toBeTruthy();
    expect(screen.getByText('1:00')).toBeTruthy();
    const d = document.querySelector('details.ci-tech') as HTMLDetailsElement;
    expect(d.open).toBe(false);
    expect(screen.getByText('Details are only kept on the device where the call happened.')).toBeTruthy();
  });
  it('technical details: protocol, candidate types, codec, ciphers, pinned yes, signalling sealed and signed; no addresses', async () => {
    render(<CallInfoCard target={T} close={() => undefined} store={store(mkSum({ fb: 'connected' }))} />);
    await screen.findByText('Encrypted between your devices');
    const d = document.querySelector('details.ci-tech') as HTMLDetailsElement;
    d.open = true;
    const text = d.textContent ?? '';
    expect(text).toContain('TLS');
    expect(text).toMatch(/Your side\s*relay/);
    expect(text).toMatch(/Other side\s*host/);
    expect(text).toContain('opus');
    expect(text).toContain('DTLS 1.2 TLS_AES_128_GCM_SHA256');
    expect(text).toContain('AES_CM_128_HMAC_SHA1_80');
    expect(text).toMatch(/Certificate matches the signed signalling\s*yes/);
    expect(text).toMatch(/Signalling\s*sealed and signed/);
    expect(text).toMatch(/Connection restarts\s*1/);
    expect(text).toMatch(/Direct fallback\s*connected/);
    expect(text).toMatch(/Ping min \/ avg \/ max\s*42 \/ 42 \/ 42 ms/);
    expect(text).not.toMatch(/\b\d{1,3}(?:\.\d{1,3}){3}\b/);
    expect(text).not.toMatch(/:\d{2,5}\b/);
  });
  it('says what is checked: the caveat about the other person, and the contact line only when known', () => {
    const a = render(<SummaryView s={mkSum()} live={false} verified={true} />);
    expect(a.container.textContent).toContain('does not check who the other person is');
    expect(a.container.textContent).toContain('Contact verified');
    a.unmount();
    const b = render(<SummaryView s={mkSum()} live={false} verified={false} />);
    expect(b.container.textContent).toContain('Contact not verified');
    b.unmount();
    const c = render(<SummaryView s={mkSum()} live={false} />);
    expect(c.container.textContent).not.toContain('Contact');
  });
  it('poor quality and the honest warning variant', async () => {
    render(<CallInfoCard target={T} close={() => undefined} store={store(mkSum({ enc: 'unconfirmed', pinned: false }, 0.5))} />);
    expect(await screen.findByText('Encryption could not be confirmed')).toBeTruthy();
    expect(screen.getByText('Poor')).toBeTruthy();
    expect(screen.queryByText('Encrypted between your devices')).toBeNull();
  });
  it('a call that never connected: says so, no ping/duration rows', async () => {
    const s = mkSum({ connected: false, enc: 'none', dur: 0, rtt: null, end: 'ice-failed', path: null });
    render(<CallInfoCard target={T} close={() => undefined} store={store(s)} />);
    expect(await screen.findByText('This call did not connect')).toBeTruthy();
    expect(screen.queryByText(/^Ping/)).toBeNull();
    expect(screen.queryByText('Duration')).toBeNull();
  });
  it('no stored summary: a calm note, with the duration from the history when it is known', async () => {
    recordOutcome('cid', { reason: 'hangup', outgoing: true, durationMs: 83_000 });
    render(<CallInfoCard target={T} close={() => undefined} store={store(null)} />);
    expect(await screen.findByText('Details are only kept on the device where the call happened.')).toBeTruthy();
    expect(screen.getByText(/Duration: 1:23/)).toBeTruthy();
    expect(document.querySelector('details')).toBeNull();
  });
  it('a missed call (nothing known): the note and "no details"', async () => {
    render(<CallInfoCard target={T} close={() => undefined} store={store(null)} />);
    expect(await screen.findByText('No details are stored for this call.')).toBeTruthy();
  });
  it('live: samples every second while open, updates, stops when closed', async () => {
    vi.useFakeTimers();
    try {
      h.state.value = { ...IDLE, phase: 'active', callId: 'cid', chatId: 'chat1' };
      h.live = mkSum({ end: null }, 0.03);
      const r = render(<CallInfoCard target={T} close={() => undefined} liveMs={1000} store={store(null)} />);
      await act(async () => {
        await Promise.resolve();
      });
      expect(screen.getByText('Ping 30 ms')).toBeTruthy();
      expect(screen.getByText('Updating while the call is on.')).toBeTruthy();
      const n = h.sample.mock.calls.length;
      h.live = mkSum({ end: null }, 0.09);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(h.sample.mock.calls.length).toBe(n + 1);
      expect(screen.getByText('Ping 90 ms')).toBeTruthy();
      expect(screen.getByText('Good')).toBeTruthy();
      r.unmount();
      await vi.advanceTimersByTimeAsync(5000);
      expect(h.sample.mock.calls.length).toBe(n + 1); // no polling once closed
    } finally {
      vi.useRealTimers();
    }
  });
  it('a different call is running: this card still shows the stored summary, not the live one', async () => {
    h.state.value = { ...IDLE, phase: 'active', callId: 'other', chatId: 'chat1' };
    render(<CallInfoCard target={T} close={() => undefined} store={store(mkSum())} />);
    expect(await screen.findByText('Ping 42 ms')).toBeTruthy();
    expect(h.sample).not.toHaveBeenCalled();
  });
  it('a11y: heading, labelled close button; the disclosure is keyboard operable (native summary)', async () => {
    const close = vi.fn();
    render(<CallInfoCard target={T} close={close} store={store(mkSum())} />);
    await screen.findByText('Encrypted between your devices');
    expect(screen.getByRole('heading', { name: 'Call details' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(close).toHaveBeenCalled();
    const sum = document.querySelector('details.ci-tech > summary') as HTMLElement;
    expect(sum.tagName).toBe('SUMMARY');
    await waitFor(() => expect(sum.textContent).toBe('Technical details'));
  });
  it('rendered text never contains an address, port, candidate or id', async () => {
    const r = render(<CallInfoCard target={T} close={() => undefined} store={store(mkSum())} />);
    await screen.findByText('Encrypted between your devices');
    (document.querySelector('details.ci-tech') as HTMLDetailsElement).open = true;
    const text = r.container.textContent ?? '';
    for (const bad of ['chat1', 'cid', 'candidate', 'a=fingerprint', 'v=0']) expect(text).not.toContain(bad);
    expect(text).not.toMatch(/\b\d{1,3}(?:\.\d{1,3}){3}\b/);
  });
});
