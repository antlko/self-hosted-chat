/**
 * Remote call audio, owned by the calls runtime (not by the call screen), so minimizing the screen never interrupts the sound.
 *
 * Normal: a hidden <audio> element plays the remote stream directly (most robust path).
 * Loud: the same stream goes through WebAudio (source -> gain 2.5 -> compressor/limiter -> destination). HTMLMediaElement.volume is
 * capped at 1.0, a GainNode is the only way to boost. Chromium gives a WebRTC stream's Web Audio source silence unless the stream is
 * ALSO attached to a playing media element, so the element keeps playing but is muted while the graph is the audible path. The element
 * is muted only while the AudioContext is really running; a suspended context (no user gesture yet) falls back to the element.
 */
import { signal } from '@preact/signals';

const LOUD_KEY = 'calls.loud';
export const LOUD_GAIN = 2.5;

function readLoud(): boolean {
  try {
    return localStorage.getItem(LOUD_KEY) === '1';
  } catch {
    return false;
  }
}
/** The saved choice (persisted); default normal. */
export const loud = signal(readLoud());
/** The browser refused to start playback without a tap (autoplay policy). */
export const audioBlocked = signal(false);

type SinkEl = { setSinkId?: (id: string) => Promise<void> };
let el: HTMLAudioElement | null = null;
let stream: MediaStream | null = null;
let ctx: AudioContext | null = null;
let src: MediaStreamAudioSourceNode | null = null;
let gain: GainNode | null = null;
let comp: DynamicsCompressorNode | null = null;
let builtFor = '';
let sinkId = '';

/** Live audio tracks only: an ended track carries silence, so it must never decide that the element can be muted. */
const audioTracks = (s: MediaStream | null): MediaStreamTrack[] =>
  s && typeof s.getAudioTracks === 'function' ? s.getAudioTracks().filter((t) => t.readyState !== 'ended') : [];
const trackKey = (s: MediaStream | null): string => audioTracks(s).map((t) => t.id).join(',');
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let callActive = false;
/** How long a context made by a tap may wait for a call before it is closed. */
const IDLE_CTX_MS = 20_000;
const onTracks = (): void => apply();
let watched: MediaStream | null = null;

function unwatch(): void {
  if (!watched) return;
  watched.removeEventListener?.('addtrack', onTracks);
  watched.removeEventListener?.('removetrack', onTracks);
  watched = null;
}
function watch(s: MediaStream): void {
  if (watched === s) return;
  unwatch();
  watched = s;
  s.addEventListener?.('addtrack', onTracks);
  s.addEventListener?.('removetrack', onTracks);
}
function clearIdle(): void {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
}
/** The runtime tells whether a call is in progress; a context made by a tap without a call is closed after a short wait. */
export function setCallActive(on: boolean): void {
  callActive = on;
}
function closeCtx(): void {
  if (!ctx) return;
  ctx.onstatechange = null;
  void ctx.close().catch(() => undefined);
  ctx = null;
}

/** iOS/Safari 17+: a hint that the page records AND plays (keeps call audio out of the "ambient" category). Feature-detected; never throws. */
export function hintAudioSession(): void {
  try {
    const a = (navigator as { audioSession?: { type: string } }).audioSession;
    if (a) a.type = 'play-and-record';
  } catch {
    /* hint only */
  }
}

function dropGraph(): void {
  for (const n of [src, gain, comp]) {
    try {
      n?.disconnect();
    } catch {
      /* already disconnected */
    }
  }
  src = gain = comp = null;
  builtFor = '';
}

function buildGraph(): boolean {
  if (!ctx || !stream) return false;
  const key = trackKey(stream);
  if (src && builtFor === key) return true;
  dropGraph();
  try {
    src = ctx.createMediaStreamSource(stream);
    gain = ctx.createGain();
    gain.gain.value = LOUD_GAIN;
    comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.knee.value = 6;
    comp.ratio.value = 12;
    comp.attack.value = 0.003;
    comp.release.value = 0.2;
    src.connect(gain);
    gain.connect(comp);
    comp.connect(ctx.destination);
    builtFor = key;
    return true;
  } catch {
    dropGraph();
    return false;
  }
}

/** Decides the audible path; safe to call at any time. */
function apply(): void {
  if (!el) return;
  const want = loud.peek() && audioTracks(stream).length > 0;
  if (want && ctx && ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
  if (want && ctx && ctx.state === 'running' && buildGraph()) el.muted = true;
  else {
    dropGraph();
    el.muted = false;
  }
}

function play(): void {
  if (!el) return;
  let p: Promise<void> | undefined;
  try {
    p = el.play() as Promise<void> | undefined;
  } catch {
    p = undefined;
  }
  p?.then(
    () => (audioBlocked.value = false),
    () => (audioBlocked.value = true),
  );
}

function setCtxSink(): void {
  if (!ctx || !sinkId) return;
  try {
    void (ctx as unknown as { setSinkId?: (id: string) => Promise<void> }).setSinkId?.(sinkId)?.catch(() => undefined);
  } catch {
    /* unsupported */
  }
}

/** Call from a user gesture (place/accept tap, the Loud button, the first tap): creates and resumes the AudioContext when Loud is on. */
export function prepareAudio(): void {
  if (!loud.peek()) return;
  if (!ctx) {
    const C = globalThis.AudioContext ?? (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!C) return;
    try {
      ctx = new C();
    } catch {
      ctx = null;
      return;
    }
    ctx.onstatechange = () => apply();
    setCtxSink();
  }
  if (!stream && !callActive && !idleTimer) {
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (!stream && !callActive) {
        dropGraph();
        closeCtx();
      }
    }, IDLE_CTX_MS);
  }
  if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
  apply();
}

export function setLoud(on: boolean): void {
  loud.value = on;
  try {
    if (on) localStorage.setItem(LOUD_KEY, '1');
    else localStorage.removeItem(LOUD_KEY);
  } catch {
    /* storage blocked: the choice lasts until reload */
  }
  prepareAudio();
  apply();
}

/** Hands the remote stream to the runtime-owned element (created on first use, kept until `releaseAudio`). */
export function attachRemote(s: MediaStream | null): void {
  if (!s) return releaseAudio();
  stream = s;
  clearIdle();
  watch(s);
  if (!el) {
    el = document.createElement('audio');
    el.hidden = true;
    el.autoplay = true;
    el.setAttribute('data-call-audio', '');
    document.body.append(el);
    el.addEventListener('playing', () => (audioBlocked.value = false));
    if (sinkId) void (el as SinkEl & HTMLAudioElement).setSinkId?.(sinkId)?.catch(() => undefined);
  }
  if (el.srcObject !== s) el.srcObject = s;
  apply();
  play();
}

/** A tap after a blocked autoplay. */
export function retryAudio(): void {
  if (ctx?.state === 'suspended') void ctx.resume().catch(() => undefined);
  play();
}

/** True when the browser can pick the output device (Chromium desktop). */
export function canPickSink(): boolean {
  return typeof HTMLMediaElement !== 'undefined' && typeof (HTMLMediaElement.prototype as SinkEl).setSinkId === 'function';
}
export function setSink(id: string): void {
  sinkId = id;
  try {
    void (el as (HTMLAudioElement & SinkEl) | null)?.setSinkId?.(id)?.catch(() => undefined);
  } catch {
    /* unsupported */
  }
  setCtxSink();
}

/** The call is over: stop and remove the element, disconnect the nodes, close the context. */
export function releaseAudio(): void {
  stream = null;
  unwatch();
  clearIdle();
  dropGraph();
  if (el) {
    el.pause();
    el.srcObject = null;
    el.remove();
    el = null;
  }
  closeCtx();
  sinkId = '';
  audioBlocked.value = false;
}
