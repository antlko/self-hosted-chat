/** Ring tones generated with WebAudio (no audio files). Incoming rings even in a background tab; ringback only while visible. */
let ctx: AudioContext | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let kind: 'incoming' | 'outgoing' | null = null;

function audio(): AudioContext | null {
  if (!ctx) {
    const C = globalThis.AudioContext ?? (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!C) return null;
    try {
      ctx = new C();
    } catch {
      return null;
    }
  }
  return ctx;
}

/** Call from a user gesture (iOS keeps the context suspended until then). */
export function unlock(): void {
  const c = audio();
  if (c && c.state === 'suspended') void c.resume().catch(() => undefined);
}

function beep(c: AudioContext, at: number, freq: number, len: number, vol: number): void {
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = 'sine';
  o.frequency.value = freq;
  g.gain.setValueAtTime(0, at);
  g.gain.linearRampToValueAtTime(vol, at + 0.02);
  g.gain.setValueAtTime(vol, at + len - 0.04);
  g.gain.linearRampToValueAtTime(0, at + len);
  o.connect(g).connect(c.destination);
  o.start(at);
  o.stop(at + len + 0.02);
}

function cycle(): void {
  const c = audio();
  if (!c || !kind) return;
  if (c.state === 'suspended') void c.resume().catch(() => undefined);
  if (kind === 'outgoing' && document.visibilityState === 'hidden') return;
  const t = c.currentTime + 0.02;
  if (kind === 'incoming') {
    for (const off of [0, 0.5]) {
      beep(c, t + off, 440, 0.35, 0.12);
      beep(c, t + off, 554, 0.35, 0.12);
    }
    try {
      navigator.vibrate?.([300, 150, 300]);
    } catch {
      /* not allowed */
    }
  } else beep(c, t, 425, 1.0, 0.07);
}

export function startTone(k: 'incoming' | 'outgoing'): void {
  if (kind === k) return;
  stopTone();
  kind = k;
  cycle();
  timer = setInterval(cycle, k === 'incoming' ? 3000 : 4000);
}

export function stopTone(): void {
  if (timer) clearInterval(timer);
  timer = null;
  kind = null;
  try {
    navigator.vibrate?.(0);
  } catch {
    /* ignore */
  }
}
