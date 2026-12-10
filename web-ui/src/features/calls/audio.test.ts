import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Node = { connect: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> } & Record<string, unknown>;
const mkNode = (extra: Record<string, unknown> = {}): Node => ({ connect: vi.fn((n: unknown) => n), disconnect: vi.fn(), ...extra }) as Node;

class FakeCtx {
  static last: FakeCtx | null = null;
  static startState: 'running' | 'suspended' = 'running';
  state: 'running' | 'suspended' | 'closed' = FakeCtx.startState;
  destination = mkNode();
  onstatechange: (() => void) | null = null;
  nodes: Node[] = [];
  close = vi.fn(() => ((this.state = 'closed'), Promise.resolve()));
  setSinkId = vi.fn(() => Promise.resolve());
  constructor() {
    FakeCtx.last = this;
  }
  resume(): Promise<void> {
    this.state = 'running';
    this.onstatechange?.();
    return Promise.resolve();
  }
  createMediaStreamSource(): Node {
    const n = mkNode();
    this.nodes.push(n);
    return n;
  }
  createGain(): Node {
    const n = mkNode({ gain: { value: 1 } });
    this.nodes.push(n);
    return n;
  }
  createDynamicsCompressor(): Node {
    const p = () => ({ value: 0 });
    const n = mkNode({ threshold: p(), knee: p(), ratio: p(), attack: p(), release: p() });
    this.nodes.push(n);
    return n;
  }
}

const stream = (ids = ['a1']): MediaStream => ({ getAudioTracks: () => ids.map((id) => ({ id })), getTracks: () => ids.map((id) => ({ id })) }) as unknown as MediaStream;

type Mod = typeof import('./audio');
let A: Mod;
const audioEl = (): HTMLAudioElement | null => document.querySelector('audio[data-call-audio]');

beforeEach(async () => {
  vi.resetModules();
  localStorage.clear();
  FakeCtx.last = null;
  FakeCtx.startState = 'running';
  vi.stubGlobal('AudioContext', FakeCtx);
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve());
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  A = await import('./audio');
});
afterEach(() => {
  A.releaseAudio();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('call audio (runtime-owned, independent of the call screen)', () => {
  it('normal: the hidden element plays the remote stream directly, no AudioContext', () => {
    const s = stream();
    A.attachRemote(s);
    const el = audioEl()!;
    expect(el.srcObject).toBe(s);
    expect(el.muted).toBe(false);
    expect(FakeCtx.last).toBeNull();
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalled();
  });

  it('Loud: stream -> gain 2.5 -> compressor -> destination, element stays playing but muted', () => {
    A.setLoud(true);
    A.attachRemote(stream());
    const c = FakeCtx.last!;
    const [src, gain, comp] = c.nodes;
    expect(src!.connect).toHaveBeenCalledWith(gain);
    expect(gain!.connect).toHaveBeenCalledWith(comp);
    expect(comp!.connect).toHaveBeenCalledWith(c.destination);
    expect((gain!.gain as { value: number }).value).toBe(2.5);
    expect(audioEl()!.muted).toBe(true);
    expect(localStorage.getItem('calls.loud')).toBe('1');
  });

  it('a suspended context never silences the call: the element keeps the sound until the context runs', () => {
    FakeCtx.startState = 'suspended';
    A.setLoud(true);
    // setLoud resumes (a user gesture); simulate a browser that refuses
    FakeCtx.last!.resume = () => Promise.resolve();
    FakeCtx.last!.state = 'suspended';
    A.attachRemote(stream());
    expect(audioEl()!.muted).toBe(false);
    FakeCtx.last!.state = 'running';
    FakeCtx.last!.onstatechange?.();
    expect(audioEl()!.muted).toBe(true);
  });

  it('turning Loud off disconnects the graph and unmutes the element without a gap in playback', () => {
    A.setLoud(true);
    A.attachRemote(stream());
    const el = audioEl()!;
    const nodes = [...FakeCtx.last!.nodes];
    const playCalls = vi.mocked(HTMLMediaElement.prototype.play).mock.calls.length;
    A.setLoud(false);
    for (const n of nodes) expect(n.disconnect).toHaveBeenCalled();
    expect(el.muted).toBe(false);
    expect(audioEl()).toBe(el); // the same element, never recreated or paused
    expect(HTMLMediaElement.prototype.pause).not.toHaveBeenCalled();
    expect(vi.mocked(HTMLMediaElement.prototype.play).mock.calls.length).toBe(playCalls);
    expect(localStorage.getItem('calls.loud')).toBeNull();
  });

  it('a new audio track rebuilds the graph', () => {
    A.setLoud(true);
    const ids = ['a1'];
    const s = { getAudioTracks: () => ids.map((id) => ({ id })) } as unknown as MediaStream;
    A.attachRemote(s);
    const first = FakeCtx.last!.nodes.length;
    ids.push('a2');
    A.attachRemote(s);
    expect(FakeCtx.last!.nodes.length).toBe(first * 2);
  });

  it('release removes the element, disconnects every node and closes the context', () => {
    A.setLoud(true);
    A.attachRemote(stream());
    const c = FakeCtx.last!;
    const nodes = [...c.nodes];
    A.releaseAudio();
    expect(audioEl()).toBeNull();
    for (const n of nodes) expect(n.disconnect).toHaveBeenCalled();
    expect(c.close).toHaveBeenCalled();
    expect(c.onstatechange).toBeNull();
  });

  it('the saved choice is read on start; blocked storage does not throw', async () => {
    localStorage.setItem('calls.loud', '1');
    vi.resetModules();
    const B = await import('./audio');
    expect(B.loud.value).toBe(true);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(() => B.setLoud(false)).not.toThrow();
    expect(B.loud.value).toBe(false);
  });

  it('output device goes to the element and the context; the audio-session hint is feature-detected', () => {
    A.setLoud(true);
    A.attachRemote(stream());
    const el = audioEl() as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
    el.setSinkId = vi.fn(() => Promise.resolve());
    A.setSink('dev2');
    expect(el.setSinkId).toHaveBeenCalledWith('dev2');
    expect(FakeCtx.last!.setSinkId).toHaveBeenCalledWith('dev2');
    expect(() => A.hintAudioSession()).not.toThrow();
    const as = { type: 'auto' };
    Object.defineProperty(navigator, 'audioSession', { value: as, configurable: true });
    A.hintAudioSession();
    expect(as.type).toBe('play-and-record');
    delete (navigator as unknown as Record<string, unknown>).audioSession;
  });

  it('blocked autoplay is reported and cleared after a tap', async () => {
    vi.mocked(HTMLMediaElement.prototype.play).mockImplementationOnce(() => Promise.reject(new Error('NotAllowed')));
    A.attachRemote(stream());
    await vi.waitFor(() => expect(A.audioBlocked.value).toBe(true));
    A.retryAudio();
    await vi.waitFor(() => expect(A.audioBlocked.value).toBe(false));
  });

  it('a track added or removed on the same stream rebuilds the graph and never leaves the element muted without a live track', () => {
    A.setLoud(true);
    const et = new EventTarget();
    const tracks: { id: string; readyState: string }[] = [{ id: 'a1', readyState: 'live' }];
    const s = Object.assign(et, { getAudioTracks: () => tracks }) as unknown as MediaStream;
    A.attachRemote(s);
    const first = FakeCtx.last!.nodes.length;
    expect(audioEl()!.muted).toBe(true);
    tracks.splice(0, 1, { id: 'a2', readyState: 'live' });
    s.dispatchEvent(new Event('addtrack'));
    expect(FakeCtx.last!.nodes.length).toBe(first * 2);
    expect(audioEl()!.muted).toBe(true);
    tracks.splice(0, 1);
    s.dispatchEvent(new Event('removetrack'));
    expect(audioEl()!.muted).toBe(false);
    // an ended track is not audio either
    tracks.push({ id: 'a3', readyState: 'ended' });
    s.dispatchEvent(new Event('addtrack'));
    expect(audioEl()!.muted).toBe(false);
    // listeners are removed on release
    const n = FakeCtx.last!.nodes.length;
    A.releaseAudio();
    tracks.push({ id: 'a4', readyState: 'live' });
    s.dispatchEvent(new Event('addtrack'));
    expect(FakeCtx.last!.nodes.length).toBe(n);
  });

  it('a context made by a tap with Loud on is closed when no call follows, and kept when one does', () => {
    vi.useFakeTimers();
    try {
      A.setLoud(true);
      const c = FakeCtx.last!;
      vi.advanceTimersByTime(25_000);
      expect(c.close).toHaveBeenCalled();
      // a call that is ringing keeps it
      A.setCallActive(true);
      A.prepareAudio();
      const c2 = FakeCtx.last!;
      expect(c2).not.toBe(c);
      vi.advanceTimersByTime(25_000);
      expect(c2.close).not.toHaveBeenCalled();
      A.setCallActive(false);
      // a stream arriving cancels the timer
      A.attachRemote(stream());
      vi.advanceTimersByTime(25_000);
      expect(c2.close).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('own volume (iOS has no element volume and no earpiece switch)', () => {
  it('full volume (the default) keeps the plain element path, no AudioContext', () => {
    A.attachRemote(stream());
    expect(FakeCtx.last).toBeNull();
    expect(A.volume.value).toBe(1);
  });

  it('a lower volume routes the stream through the gain node at that level and mutes the element', () => {
    A.attachRemote(stream());
    A.setVolume(0.3);
    const c = FakeCtx.last!;
    const gain = c.nodes[1] as unknown as { gain: { value: number } };
    expect(gain.gain.value).toBeCloseTo(0.3);
    expect(audioEl()!.muted).toBe(true);
    A.setVolume(0.6);
    expect(gain.gain.value).toBeCloseTo(0.6);
  });

  it('volume and Loud multiply; back to full without Loud returns to the plain element', () => {
    A.attachRemote(stream());
    A.setLoud(true);
    A.setVolume(0.5);
    const gain = FakeCtx.last!.nodes[1] as unknown as { gain: { value: number } };
    expect(gain.gain.value).toBeCloseTo(0.5 * A.LOUD_GAIN);
    A.setLoud(false);
    A.setVolume(1);
    expect(audioEl()!.muted).toBe(false);
  });

  it('is remembered across reloads; a suspended context leaves the sound on the element (never silence)', async () => {
    A.setVolume(0.4);
    expect(localStorage.getItem('calls.volume')).toBe('0.4');
    A.releaseAudio();
    vi.resetModules();
    FakeCtx.startState = 'suspended';
    vi.spyOn(FakeCtx.prototype, 'resume').mockImplementation(() => Promise.resolve());
    A = await import('./audio');
    expect(A.volume.value).toBeCloseTo(0.4);
    A.attachRemote(stream());
    expect(audioEl()!.muted).toBe(false);
  });

  it('resumeAudio (page visible again) restarts a paused element', () => {
    A.attachRemote(stream());
    const el = audioEl()!;
    Object.defineProperty(el, 'paused', { value: true, configurable: true });
    (HTMLMediaElement.prototype.play as unknown as ReturnType<typeof vi.fn>).mockClear();
    A.resumeAudio();
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalled();
  });
});
