import type { BrowserContext } from '@playwright/test';

/**
 * Replaces navigator.mediaDevices.getUserMedia with a SYNTHETIC stream, for browsers that have no fake capture device
 * (Playwright WebKit, Firefox): audio = a WebAudio oscillator through createMediaStreamDestination(), video = a canvas with a moving
 * pattern through captureStream(). Chromium keeps its own --use-fake-device-for-media-stream and does not need this.
 *
 * The page-side code lives in one self-contained function (Playwright serialises it), so it can also be unit-tried in any page.
 * Tests that exercise the "permission denied" path simply reassign getUserMedia afterwards.
 */
export async function installSyntheticMedia(ctx: BrowserContext): Promise<void> {
  await ctx.addInitScript(synthetic);
}

export function synthetic(): void {
  const md = navigator.mediaDevices as MediaDevices | undefined;
  (window as unknown as { __synthMedia?: string }).__synthMedia = md ? 'installed' : 'no mediaDevices at document start';
  if (!md) return;
  let audioCtx: AudioContext | null = null;
  let audioDest: MediaStreamAudioDestinationNode | null = null;
  let canvas: HTMLCanvasElement | null = null;
  const live: MediaStreamTrack[] = [];

  const audioTrack = (): MediaStreamTrack => {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    audioCtx ??= new AC();
    if (!audioDest) {
      audioDest = audioCtx.createMediaStreamDestination();
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.frequency.value = 440;
      gain.gain.value = 0.2;
      osc.connect(gain).connect(audioDest);
      osc.start();
    }
    void audioCtx.resume().catch(() => undefined); // autoplay policy: the call click is the gesture
    // a clone per request: stopping one consumer's track does not end the shared source
    return audioDest.stream.getAudioTracks()[0]!.clone();
  };

  const videoTrack = (w: number, h: number, fps: number): MediaStreamTrack => {
    if (!canvas) {
      canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const g = canvas.getContext('2d')!;
      let t = 0;
      // setInterval, not requestAnimationFrame: rAF stops in background tabs and the capture would freeze
      setInterval(() => {
        t += 1;
        g.fillStyle = `hsl(${(t * 4) % 360} 70% 40%)`;
        g.fillRect(0, 0, w, h);
        g.fillStyle = '#fff';
        g.fillRect((t * 6) % (w - 40), (t * 3) % (h - 40), 40, 40); // the moving square makes every frame different
        g.fillText(String(t), 8, 16);
      }, 1000 / fps);
    }
    const stream = (canvas as HTMLCanvasElement & { captureStream(f?: number): MediaStream }).captureStream(fps);
    return stream.getVideoTracks()[0]!;
  };

  const getUserMedia = (c?: MediaStreamConstraints): Promise<MediaStream> => {
    const want = (v: unknown): boolean => !!v;
    if (!c || (!want(c.audio) && !want(c.video))) return Promise.reject(new TypeError('At least one of audio and video must be requested'));
    const tracks: MediaStreamTrack[] = [];
    if (want(c.audio)) tracks.push(audioTrack());
    if (want(c.video)) tracks.push(videoTrack(320, 240, 15));
    live.push(...tracks);
    return Promise.resolve(new MediaStream(tracks));
  };
  // prototype AND instance: some engines hand out a different MediaDevices wrapper later
  for (const target of [Object.getPrototypeOf(md) as object, md]) Object.defineProperty(target, 'getUserMedia', { value: getUserMedia, writable: true, configurable: true });
  const devices = (): Promise<MediaDeviceInfo[]> =>
    Promise.resolve([
      { deviceId: 'synthetic-mic', groupId: 'g', kind: 'audioinput', label: 'Synthetic microphone', toJSON: () => ({}) },
      { deviceId: 'synthetic-cam', groupId: 'g', kind: 'videoinput', label: 'Synthetic camera', toJSON: () => ({}) },
    ] as MediaDeviceInfo[]);
  for (const target of [Object.getPrototypeOf(md) as object, md]) Object.defineProperty(target, 'enumerateDevices', { value: devices, writable: true, configurable: true });
}
