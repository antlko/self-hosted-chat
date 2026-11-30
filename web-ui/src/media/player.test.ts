import { describe, expect, it } from 'vitest';
import { Player, type AudioLike, canPlayMime, nextRate, playedBars, scrubFraction } from './player';

class FakeAudio implements AudioLike {
  src = '';
  currentTime = 0;
  duration = NaN;
  playbackRate = 1;
  paused = true;
  playCalls = 0;
  private h = new Map<string, (() => void)[]>();
  addEventListener(t: string, cb: () => void) { this.h.set(t, [...(this.h.get(t) ?? []), cb]); }
  emit(t: string) { (this.h.get(t) ?? []).forEach((f) => f()); }
  async play() { this.playCalls++; this.paused = false; this.emit('playing'); }
  pause() { this.paused = true; this.emit('pause'); }
  canPlayType(t: string) { return t.startsWith('audio/mp4') ? 'maybe' : ''; }
}
const raf = { request: () => 1, cancel: () => undefined };
const mk = () => { const a = new FakeAudio(); return { a, p: new Player(() => a, raf) }; };

describe('Player.reset (app lock / purged media)', () => {
  it('pauses, empties the element source, forgets the track and ignores the element\'s late error', async () => {
    const { a, p } = mk();
    await p.play('A', 'blob:a', 10);
    p.reset();
    expect(a.paused).toBe(true);
    expect(a.src).toBe('');
    expect(p.state.value).toMatchObject({ id: null, playing: false, pos: 0, error: null });
    a.emit('error'); // an empty src makes real browsers report an error asynchronously
    expect(p.state.value.error).toBeNull();
    // playback works again afterwards
    await p.play('B', 'blob:b', 5);
    expect(p.state.value).toMatchObject({ id: 'B', playing: true });
  });
});

describe('voice playback logic', () => {
  it('only one plays at a time: starting B pauses A and resets A', async () => {
    const { a, p } = mk();
    await p.play('A', 'blob:a', 10);
    expect(p.state.value).toMatchObject({ id: 'A', playing: true });
    await p.play('B', 'blob:b', 20);
    expect(a.src).toBe('blob:b');
    expect(p.state.value).toMatchObject({ id: 'B', playing: true, dur: 20 });
    expect(p.isCurrent('A')).toBe(false);
  });
  it('toggle pauses the current one and resumes it where it stopped', async () => {
    const { a, p } = mk();
    await p.toggle('A', 'blob:a', 10);
    a.currentTime = 4;
    await p.toggle('A', 'blob:a', 10);
    expect(p.state.value.playing).toBe(false);
    await p.toggle('A', 'blob:a', 10);
    expect(a.currentTime).toBe(4);
    expect(p.state.value.playing).toBe(true);
  });
  it('speed cycles 1x -> 1.5x -> 2x -> 1x and sticks across messages', async () => {
    const { a, p } = mk();
    await p.play('A', 'blob:a', 10);
    const seen = [p.state.value.rate];
    for (let i = 0; i < 3; i++) { p.cycleRate(); seen.push(p.state.value.rate); }
    expect(seen).toEqual([1, 1.5, 2, 1]);
    p.cycleRate();
    await p.play('B', 'blob:b', 5);
    expect(a.playbackRate).toBe(1.5);
    expect(nextRate(2)).toBe(1);
  });
  it('seek only affects the current message; ended resets to the start', async () => {
    const { a, p } = mk();
    await p.play('A', 'blob:a', 10);
    p.seek('B', 0.5, 10);
    expect(a.currentTime).toBe(0);
    p.seek('A', 0.5, 10);
    expect(a.currentTime).toBe(5);
    a.emit('ended');
    expect(p.state.value).toMatchObject({ playing: false, pos: 0 });
  });
  it('a decode error is surfaced (UI offers the download), a refused play() too', async () => {
    const { a, p } = mk();
    await p.play('A', 'blob:a', 10);
    a.emit('error');
    expect(p.state.value.error).toBe('decode');
    a.play = async () => { throw new DOMException('x', 'NotAllowedError'); };
    await p.play('B', 'blob:b', 10);
    expect(p.state.value.error).toBe('play');
  });
  it('iOS unlock plays a silent clip synchronously inside the gesture', () => {
    const a = new FakeAudio();
    const p = new Player(() => a, raf, () => 'blob:silent');
    p.unlock();
    expect(a.src).toBe('blob:silent');
    expect(a.playCalls).toBe(1);
  });
  it('canPlayType check with calm fallback', () => {
    const a = new FakeAudio();
    expect(canPlayMime(a, 'audio/mp4;codecs=mp4a.40.2')).toBe(true);
    expect(canPlayMime(a, 'audio/webm;codecs=opus')).toBe(false);
  });
  it('scrub maths incl. RTL and clamping; bars', () => {
    expect(scrubFraction(150, 100, 200)).toBe(0.25);
    expect(scrubFraction(150, 100, 200, true)).toBe(0.75);
    expect(scrubFraction(0, 100, 200)).toBe(0);
    expect(scrubFraction(900, 100, 200)).toBe(1);
    expect(scrubFraction(5, 0, 0)).toBe(0);
    expect(playedBars(5, 10, 64)).toBe(32);
    expect(playedBars(0, 0, 64)).toBe(0);
    expect(playedBars(11, 10, 64)).toBe(64);
  });
});
