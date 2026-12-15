import { signal } from '@preact/signals';
import { useEffect, useRef, useState } from 'preact/hooks';
import { toast } from '../../app/toast';
import { registerBusy } from '../../pwa/busy';
import { t } from '../../i18n';
import { formatDuration } from '../../media/filename';
import { HOLD_MS, MIN_VOICE_SEC, type Gesture, type Phase, type Recording, VoiceRecorder, browserRecorderDeps, idle, step, type GEvent } from '../../media/voice';
import { MAX_VNOTE_SEC, MIN_VNOTE_SEC, VNOTE_MAX_SIZE, VnoteRecorder, type Facing, type VnoteRecording, pinchZoom } from '../../media/vnote';
import { IconChevronLeft, IconFlipCam, IconPause, IconPlay, IconStop, IconTrash } from './icons';
import { trackRing } from './ring';
import { IconLock, IconSend } from '../../ui/Icons';
import { takeReply } from '../messages/reply';
import { sender } from './sender';

export type RecKind = 'voice' | 'vnote';
/** What the controller needs from the button: which kind a hold records, and what a tap does (the mode switch). */
export interface CtlHooks {
  kind(): RecKind;
  onTap(): void;
}
/** One recorder, voice or round video: the controller only needs this much of either. */
interface Rec {
  start(): Promise<void>;
  finish(): Promise<Recording | VnoteRecording | null>;
  cancel(): void;
  onLevel?: ((level: number, elapsedSec: number) => void) | undefined;
  onEnded?: ((why: 'user' | 'limit' | 'interrupted') => void) | undefined;
  readonly liveStream?: MediaStream | undefined;
}

/** The round-video camera as the UI needs it (flip button, zoom badge, mirror). */
export interface CamInfo {
  facing: Facing;
  canFlip: boolean;
  busy: boolean;
  zoom: number;
  zoomMin: number;
  zoomMax: number;
  canZoom: boolean;
}
const camInfo = (r: VnoteRecorder): CamInfo => ({ facing: r.facing, canFlip: r.canFlip, busy: r.busy, zoom: r.zoom, zoomMin: r.zoomMin, zoomMax: r.zoomMax, canZoom: r.canZoom });

export interface VoiceState {
  kind: RecKind;
  /** the live camera stream (round video, while recording) */
  stream: MediaStream | null;
  /** the camera (round video, while recording) */
  cam: CamInfo | null;
  /** object URL of the finished recording (round video review) */
  reviewUrl: string | null;
  phase: Phase;
  cancel: number;
  lock: number;
  elapsed: number;
  bars: number[];
}
const BARS = 36;
/** Controllers that hold a recording (in progress or waiting for review): a silent app update must not reload under them. */
const active = new Set<VoiceController>();
registerBusy(() => active.size > 0);
const fresh = (): VoiceState => ({ kind: 'voice', stream: null, cam: null, reviewUrl: null, phase: 'idle', cancel: 0, lock: 0, elapsed: 0, bars: new Array(BARS).fill(0.06) });

/** Mic availability: no dead button where recording cannot work (insecure context, no MediaRecorder). */
export const canRecord = (): boolean => typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined';

function failKey(kind: RecKind, name: string | undefined): string {
  if (kind === 'voice') return name === 'NotFoundError' ? 'voice.nomic' : 'voice.denied';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'vnote.nocam';
  if (name === 'NotReadableError' || name === 'AbortError') return 'vnote.busy';
  return 'vnote.denied';
}

export class VoiceController {
  readonly state = signal<VoiceState>(fresh());
  private g: Gesture = idle();
  private rec?: Rec;
  private vrec?: VnoteRecorder;
  private kept: Recording | VnoteRecording | null = null;
  private gen = 0;
  private kind: RecKind = 'voice';
  private timer: ReturnType<typeof setTimeout> | undefined;
  private url: string | null = null;
  /** the current recording was started with the keyboard (focus goes to the Send button when it locks) */
  byKeyboard = false;

  constructor(
    private readonly chatId: string,
    private readonly hooks: CtlHooks = { kind: () => 'voice', onTap: () => undefined },
  ) {}

  private clearTimer(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
  private revoke(): void {
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = null;
  }

  private publish(p: Partial<VoiceState> = {}): void {
    this.state.value = { ...this.state.peek(), kind: this.kind, phase: this.g.phase, cancel: this.g.cancel, lock: this.g.lock, ...p };
    if (this.g.phase === 'idle') active.delete(this);
    else active.add(this);
  }

  private reset(): void {
    this.clearTimer();
    this.revoke();
    this.state.value = fresh();
    active.delete(this);
  }

  dispatch(e: GEvent): void {
    if (e.t === 'down' && this.g.phase === 'idle') {
      this.kind = this.hooks.kind();
      this.byKeyboard = !!e.kbd;
    }
    const r = step(this.g, e, document.dir === 'rtl');
    this.g = r.g;
    if (this.g.phase !== 'press') this.clearTimer(); // the hold timer only lives while the press is undecided
    this.publish();
    if (r.effect === 'arm') this.timer = setTimeout(() => this.dispatch({ t: 'hold' }), HOLD_MS);
    else if (r.effect === 'tap') this.hooks.onTap();
    else if (r.effect === 'open') void this.open();
    else if (r.effect === 'send') void this.send();
    else if (r.effect === 'cancel') this.drop();
    else if (r.effect === 'discard') this.drop(true);
  }

  private async open(): Promise<void> {
    const gen = ++this.gen;
    const kind = this.kind;
    const vr = kind === 'vnote' ? new VnoteRecorder(browserRecorderDeps()) : undefined;
    const rec: Rec = vr ?? new VoiceRecorder(browserRecorderDeps());
    this.rec = rec;
    this.vrec = vr;
    if (vr) {
      vr.onChange = () => {
        if (this.gen === gen && this.vrec === vr) this.state.value = { ...this.state.peek(), cam: camInfo(vr) };
      };
    }
    this.kept = null;
    rec.onLevel = (level, elapsed) => {
      const bars = [...this.state.peek().bars.slice(1), Math.max(0.06, level)];
      this.state.value = { ...this.state.peek(), elapsed, bars };
    };
    rec.onEnded = () => {
      if (this.gen !== gen) return;
      void rec.finish().then((r) => this.gen === gen && this.keep(r));
    };
    try {
      await rec.start(); // the user gesture is the pointerdown that led here
    } catch (e) {
      if (this.gen !== gen) return;
      this.rec = undefined;
      this.dispatch({ t: 'failed' });
      toast(t(failKey(kind, (e as { name?: string }).name)));
      return;
    }
    if (this.gen !== gen) {
      rec.cancel();
      return;
    }
    navigator.vibrate?.(8);
    if (vr) this.state.value = { ...this.state.peek(), stream: rec.liveStream ?? null, cam: camInfo(vr) };
    this.dispatch({ t: 'ready', at: performance.now() });
  }

  /** A recording that ended (limit, interruption, page hidden) waits for the user in review; a round video gets an object URL to play. */
  private keep(r: Recording | VnoteRecording | null): void {
    if (!r) {
      // never a review without a take (Send would send nothing, silently): say so and start over
      if (this.state.peek().elapsed >= (this.kind === 'vnote' ? MIN_VNOTE_SEC : MIN_VOICE_SEC)) toast(t('rec.failed')); // under the minimum it was an accidental press: discard silently
      this.drop(true);
      return;
    }
    this.kept = r;
    this.revoke();
    if (this.kind === 'vnote') this.url = URL.createObjectURL(r.blob);
    this.vrec = undefined;
    this.state.value = { ...this.state.peek(), stream: null, cam: null, reviewUrl: this.url };
    this.dispatch({ t: 'ended' });
  }

  private drop(silent = false): void {
    this.clearTimer();
    this.gen++;
    this.rec?.cancel();
    this.rec = undefined;
    this.vrec = undefined;
    this.kept = null;
    this.g = idle();
    this.reset();
    if (!silent) navigator.vibrate?.(12);
  }

  private async send(): Promise<void> {
    // take everything this send needs and reset NOW: a new press during the awaits below owns the controller from here on
    const rec = this.rec;
    const kept = this.kept;
    const kind = this.kind;
    this.rec = undefined;
    this.vrec = undefined;
    this.kept = null;
    this.gen++;
    this.reset();
    const out = kept ?? (rec ? await rec.finish() : null);
    if (!out && rec) toast(t('rec.failed')); // the recorder delivered nothing: not an accidental tap
    if (!out || out.duration < (kind === 'vnote' ? MIN_VNOTE_SEC : MIN_VOICE_SEC)) return; // an accidental press sends nothing
    if (kind === 'vnote' && out.blob.size > VNOTE_MAX_SIZE) {
      toast(t('vnote.tooBig')); // the receiver would refuse it; never upload what cannot be sent
      return;
    }
    const { extras, restore } = takeReply(this.chatId);
    try {
      if (kind === 'vnote') sender().vnote(this.chatId, out as VnoteRecording, extras);
      else sender().voice(this.chatId, out as Recording, extras);
    } catch (e) {
      restore();
      throw e;
    }
  }

  /** Release the microphone no matter what (unmount, chat switch, tab hidden). */
  dispose(): void {
    this.clearTimer();
    this.gen++;
    this.rec?.cancel();
    this.rec = undefined;
    this.vrec = undefined;
    this.g = idle();
    this.reset();
  }

  /** Front <-> back camera inside the same recording (round video). */
  flip(): void {
    void this.vrec?.flip();
  }
  /** Zoom of the round-video camera (clamped by the recorder). */
  setZoom(z: number): void {
    this.vrec?.setZoom(z);
  }
  /** The Stop button of a locked round video: finish the take and wait in review (play, send or delete). */
  stop(): void {
    if (this.g.phase !== 'locked') return;
    const gen = this.gen;
    void this.rec?.finish().then((r) => this.gen === gen && this.keep(r));
  }

  /** Page hidden while recording (call, app switch): stop and keep what exists for review. */
  interrupt(): void {
    const p = this.g.phase;
    if (p === 'press' || p === 'starting') this.drop(true); // never leave a device opening behind a hidden page
    else if (p === 'hold' || p === 'locked') {
      const gen = this.gen;
      void this.rec?.finish().then((r) => this.gen === gen && this.keep(r));
    }
  }

  /** Assistive-tech path: a recording without a physical hold (activation of the hands-free button). Starts locked, the same as a held Space. */
  startLocked(): void {
    if (this.g.phase !== 'idle') return;
    this.dispatch({ t: 'down', at: performance.now(), x: 0, y: 0, kbd: true });
    this.dispatch({ t: 'hold' });
  }
}

const R = 98;
const CIRC = 2 * Math.PI * R;

/** The recording circle: live camera while recording (mirrored for the front camera only, like a mirror; the file is never mirrored), the recording itself in review. Two fingers (or ctrl+wheel) zoom. */
function Disc({ s, ctl }: { s: VoiceState; ctl: VoiceController }) {
  const vid = useRef<HTMLVideoElement>(null);
  const ring = useRef<SVGCircleElement>(null);
  const [live, setLive] = useState(false);
  const [playing, setPlaying] = useState(false);
  const review = s.phase === 'review' || (s.phase === 'locked' && !s.stream && !!s.reviewUrl);
  const stream = review ? null : s.stream;
  const cam = s.cam;
  const pts = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ d0: number; z0: number } | null>(null);
  const zoomNow = useRef(1);
  zoomNow.current = cam?.zoom ?? 1;
  useEffect(() => {
    const v = vid.current;
    if (!v) return;
    v.srcObject = stream;
    setLive(false);
    if (stream) void v.play().catch(() => undefined);
    return () => {
      v.pause();
      v.srcObject = null; // the element must not keep the camera stream alive
    };
  }, [stream]);
  // review: the ring follows the playback every frame
  useEffect(() => {
    const v = vid.current;
    const c = ring.current;
    if (!review || !v || !c) return;
    return trackRing(v, c, CIRC);
  }, [review, playing]);
  // recording: one CSS animation for the whole take (compositor-friendly, no state per tick); it starts when the camera is live, offset by the time already recorded
  const runFrom = useRef<number | null>(null);
  const recording = !review && !!stream && live;
  if (recording && runFrom.current === null) runFrom.current = s.elapsed;
  if (!recording && !review) runFrom.current = null;
  const toggle = () => {
    const v = vid.current;
    if (!v || !review) return;
    if (v.paused) void v.play().catch(() => undefined);
    else v.pause();
  };
  const zoomable = !review && !!cam?.canZoom;
  const dist = () => {
    const [a, b] = [...pts.current.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  };
  const down = (e: PointerEvent) => {
    if (!zoomable) return;
    pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      /* synthetic events */
    }
    if (pts.current.size === 2) pinch.current = { d0: dist(), z0: zoomNow.current };
  };
  const move = (e: PointerEvent) => {
    const p = pts.current.get(e.pointerId);
    if (!p) return;
    p.x = e.clientX;
    p.y = e.clientY;
    const g = pinch.current;
    if (g && cam && pts.current.size === 2) ctl.setZoom(pinchZoom(g.z0, g.d0, dist(), cam.zoomMin, cam.zoomMax));
  };
  const up = (e: PointerEvent) => {
    pts.current.delete(e.pointerId);
    if (pts.current.size < 2) pinch.current = null;
  };
  const wheel = (e: WheelEvent) => {
    if (!zoomable || !e.ctrlKey || !cam) return; // a pinch on a trackpad arrives as ctrl+wheel
    e.preventDefault();
    ctl.setZoom(Math.min(cam.zoomMax, Math.max(cam.zoomMin, zoomNow.current * Math.exp(-e.deltaY * 0.01))));
  };
  return (
    <div class={`vn-live${review ? ' review' : ''}`} data-testid="vnote-live">
      <div class={`vn-disc${zoomable ? ' zoomable' : ''}`} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onWheel={wheel}>
        {review ? (
          <video ref={vid} class="vn-video" src={s.reviewUrl ?? undefined} playsInline preload="auto" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)} />
        ) : (
          <video ref={vid} class={`vn-video${cam && cam.facing !== 'user' ? '' : ' mirror'}`} muted playsInline onPlaying={() => setLive(true)} />
        )}
        {!review && !live && <span class="vn-spin" role="status" aria-label={t('vnote.starting')} />}
        {review && (
          <button type="button" class="vn-play" aria-label={playing ? t('vnote.pause') : t('vnote.play')} onClick={toggle}>
            {playing ? <IconPause /> : <IconPlay />}
          </button>
        )}
        {zoomable && cam && cam.zoom > cam.zoomMin + 0.05 && <span class="vn-zoom">{cam.zoom.toFixed(1)}×</span>}
      </div>
      <svg class="vn-ring" viewBox="0 0 200 200" aria-hidden="true">
        <circle cx="100" cy="100" r={R} class="vn-ring-bg" />
        {review ? (
          <circle ref={ring} cx="100" cy="100" r={R} class="vn-ring-fg" stroke-dasharray={CIRC} stroke-dashoffset={CIRC} />
        ) : (
          <circle
            cx="100"
            cy="100"
            r={R}
            class={`vn-ring-fg${recording ? ' run' : ''}`}
            stroke-dasharray={CIRC}
            stroke-dashoffset={CIRC}
            style={recording ? { '--vn-len': `${MAX_VNOTE_SEC}s`, '--vn-from': `-${(runFrom.current ?? 0).toFixed(2)}s` } : undefined}
          />
        )}
      </svg>
    </div>
  );
}

/** The strip that replaces the message field while recording. A round video instead takes the whole screen: blurred backdrop, the circle in the middle, controls below it. */
export function RecorderOverlay({ ctl }: { ctl: VoiceController }) {
  const s = ctl.state.value;
  const vn = s.kind === 'vnote';
  const send = useRef<HTMLButtonElement>(null);
  const locked = s.phase === 'locked' || s.phase === 'review';
  useEffect(() => {
    if (locked && ctl.byKeyboard) send.current?.focus({ preventScroll: true }); // keyboard users land on Send, not on a page they cannot see
  }, [locked]);
  if (s.phase === 'idle' || s.phase === 'press' || (s.phase === 'starting' && !vn)) return null;
  const trash = locked && (
    <button type="button" class="icon-btn rec-trash" aria-label={t('voice.discard')} onClick={() => ctl.dispatch({ t: 'trash' })}>
      <IconTrash />
    </button>
  );
  const sendBtn = locked && (
    <button type="button" ref={send} class="send in rec-send" aria-label={t('chat.send')} onClick={() => ctl.dispatch({ t: 'send' })}>
      <IconSend />
    </button>
  );
  const dot = <span class={`rec-dot${s.phase === 'review' ? ' off' : ''}`} aria-hidden="true" />;
  const time = (
    <span class="rec-time" role="timer" aria-live="off">
      {formatDuration(s.elapsed)}
    </span>
  );
  const hint = !locked && (
    <span class="rec-hint" aria-hidden="true" style={{ transform: `translateX(${(document.dir === 'rtl' ? 1 : -1) * s.cancel * 48}px)`, opacity: 1 - s.cancel * 0.6 }}>
      <IconChevronLeft />
      <IconTrash />
    </span>
  );
  const lock = !locked && (
    <span class="rec-lock" aria-hidden="true" style={{ opacity: s.lock }}>
      <IconLock />
    </span>
  );
  if (vn) {
    const cam = s.cam;
    return (
      <div class={`rec${locked ? ' locked' : ' hold'} rec-vn`} role="group" aria-label={t('vnote.recording')}>
        <Disc s={s} ctl={ctl} />
        <div class="vn-meta">
          {dot}
          {time}
        </div>
        <div class={`vn-ctl${locked ? '' : ' hold'}`}>
          {trash}
          {s.phase === 'locked' && (
            <button type="button" class="icon-btn vn-stop" aria-label={t('vnote.stop')} onClick={() => ctl.stop()}>
              <IconStop />
            </button>
          )}
          {s.phase !== 'review' && cam?.canFlip && (
            <button type="button" class="icon-btn vn-flip" aria-label={t('vnote.flip')} disabled={cam.busy} onClick={() => ctl.flip()}>
              <IconFlipCam />
            </button>
          )}
          {sendBtn}
          {hint}
          {lock}
        </div>
      </div>
    );
  }
  return (
    <div class={`rec${locked ? ' locked' : ' hold'}`} role="group" aria-label={t('voice.recording')}>
      {trash}
      {dot}
      {time}
      <span class="rec-wave" aria-hidden="true">
        {s.bars.map((v, i) => (
          <i key={i} style={{ transform: `scaleY(${v.toFixed(2)})` }} />
        ))}
      </span>
      {hint}
      {sendBtn}
      {lock}
    </div>
  );
}
