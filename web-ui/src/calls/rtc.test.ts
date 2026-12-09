import { describe, expect, it } from 'vitest';
import { rtcConfig } from './rtc';

describe('rtcConfig', () => {
  const turn = { username: '1:a', password: 'p', ttl: 3600, urls: ['turn:t:3478?transport=udp', 'turns:t:5349?transport=tcp'] };
  it('TURN mode is unchanged: credentials, and the policy comes from the setting', () => {
    expect(rtcConfig(turn, 'relay')).toEqual({
      iceServers: [{ urls: turn.urls, username: '1:a', credential: 'p' }],
      iceTransportPolicy: 'relay',
      bundlePolicy: 'max-bundle',
      rtcpMuxPolicy: 'require',
      iceCandidatePoolSize: 1,
    });
    expect(rtcConfig({ ...turn, direct: false }, 'all').iceTransportPolicy).toBe('all');
  });
  it('direct mode: STUN entries only, no credentials, policy forced to all even when relay is saved', () => {
    const c = rtcConfig({ username: '', password: '', ttl: 3600, urls: ['stun:s:3478', 'stuns:s:5349', 'turn:evil:3478', 'turns:evil:5349', 'https://x', 'STUN:up:1'], direct: true }, 'relay');
    expect(c.iceTransportPolicy).toBe('all');
    expect(c.iceServers).toEqual([{ urls: ['stun:s:3478', 'stuns:s:5349', 'STUN:up:1'] }]);
    expect(JSON.stringify(c.iceServers)).not.toMatch(/username|credential/);
  });
  it('direct mode with no usable entry yields no ice servers (host candidates only)', () => {
    expect(rtcConfig({ username: '', password: '', ttl: 3600, urls: ['turn:x'], direct: true }, 'relay').iceServers).toEqual([]);
  });
});
