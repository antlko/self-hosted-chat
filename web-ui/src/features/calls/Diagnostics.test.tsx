import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CallLog } from '../../calls/calllog';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { Diagnostics, hintFor } from './Diagnostics';

const FORBIDDEN = ['203.0.113.7', '2001:db8::1', '54321', 'candidate:842163049', 'v=0', 'a=fingerprint', 'alice@example.org', 'call-id-9f3b', 'Alice Example', 'turn.secret-host.example'];

function fakeCall(log: CallLog): void {
  const rec = log.begin({ outgoing: true, video: false, mode: 'relay' });
  rec.urls(['turns:turn.secret-host.example:443?transport=tcp', 'turn:203.0.113.7:3478?transport=udp']);
  rec.candidate('candidate:842163049 1 udp 2122260223 203.0.113.7 54321 typ host generation 0');
  rec.candidate('candidate:1 1 udp 41885439 203.0.113.7 54321 typ relay raddr 2001:db8::1 rport 54321');
  rec.state('ice', 'checking');
  rec.state('conn', 'connected');
  rec.sig('tx', 'offer');
  rec.sig('tx', 'offer');
  rec.sig('rx', 'answer');
  rec.sig('tx', 'v=0 a=fingerprint call-id-9f3b Alice Example'); // free text is reduced to a token
  rec.stats({ bytes: 100, pair: { local: 'relay', remote: 'host', relayProtocol: 'tls' }, rttMs: 42 });
  rec.end('no-relay');
}

beforeEach(() => {
  setDict(en, 'en');
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 Chrome/139.0', clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Diagnostics panel', () => {
  it('empty state is honest and offers no Copy button', () => {
    render(<Diagnostics close={() => undefined} log={new CallLog()} />);
    expect(screen.getByRole('status').textContent).toContain('kept in memory only and never sent');
    expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull();
  });

  it('shows the summary and hint of a call', () => {
    const log = new CallLog();
    fakeCall(log);
    const { container } = render(<Diagnostics close={() => undefined} log={log} />);
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Call diagnostics');
    expect(screen.getByRole('heading', { level: 3 }).textContent).toContain('Outgoing');
    const text = container.textContent ?? '';
    expect(text).toContain('No TURN relay');
    expect(text).toContain('tls');
    expect(text).toContain('42 ms');
    expect(text).toContain('turns:tcp:443');
    expect(text).toContain('offer x2');
  });

  it('never shows addresses, ports, candidates, SDP, names or ids, on screen or in the copied text', async () => {
    const log = new CallLog();
    fakeCall(log);
    const { container } = render(<Diagnostics close={() => undefined} log={log} />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy());
    const copied = (navigator.clipboard.writeText as ReturnType<typeof vi.fn>).mock.calls[0]![0] as string;
    expect(copied).toBe(log.formatDiagnostics());
    for (const bad of FORBIDDEN) {
      expect(container.textContent).not.toContain(bad);
      expect(copied).not.toContain(bad);
    }
  });

  it('has a hint for every known end reason and a fallback', () => {
    for (const r of ['no-relay', 'dtls-stuck', 'ice-failed', 'timeout', 'no-media', 'declined', 'busy', 'hangup', 'noanswer', 'missed', 'failed', 'denied', 'unavailable', 'glare']) {
      expect(hintFor(r)).not.toBe(hintFor('zzz'));
    }
    expect(hintFor('zzz').length).toBeGreaterThan(3);
  });

  it('shows at most the last 5 calls and the back button closes', () => {
    const log = new CallLog();
    for (let i = 0; i < 7; i++) log.begin({ outgoing: false, video: true, mode: 'all' }).end('hangup');
    const close = vi.fn();
    render(<Diagnostics close={close} log={log} />);
    expect(screen.getAllByRole('heading', { level: 3 })).toHaveLength(5);
    fireEvent.click(screen.getByRole('button', { name: en['common.back'] }));
    expect(close).toHaveBeenCalled();
  });
});

describe('Settings entry', () => {
  it('opens the panel as a layer and is registered in the settings slot', async () => {
    const { callsAvailable } = await import('./host');
    const { DiagnosticsRow } = await import('./DiagnosticsRow');
    const { OverlayHost, initOverlays, overlays } = await import('../../ui/overlays');
    const { settingsItems } = await import('../settings/slots');
    await import('./diagnosticsSlot');
    expect(settingsItems.list().some((e) => e.id === 'call-diagnostics')).toBe(true);
    initOverlays();
    callsAvailable.value = true;
    render(
      <div>
        <DiagnosticsRow />
        <OverlayHost />
      </div>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Call diagnostics' }));
    expect(await screen.findByRole('dialog', { name: 'Call diagnostics' })).toBeTruthy();
    overlays.value = [];
  });
});
