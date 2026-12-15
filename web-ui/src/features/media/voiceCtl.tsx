import { signal } from '@preact/signals';
import { useEffect, useRef, useState } from 'preact/hooks';
import { toast } from '../../app/toast';
import { registerBusy } from '../../pwa/busy';
import { t } from '../../i18n';
import { formatDuration } from '../../media/filename';
import { HOLD_MS, MIN_VOICE_SEC, type Gesture, type Phase, type Recording, VoiceRecorder, browserRecorderDeps, idle, step, type GEvent } from '../../media/voice';
import { MAX_VNOTE_SEC, MIN_VNOTE_SEC, VNOTE_MAX_SIZE, VnoteRecorder, type VnoteRecording } from '../../media/vnote';
import { IconChevronLeft, IconPause, IconPlay, IconTrash } from './icons';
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

export interface VoiceState {
  kind: RecKind;
  /** the live camera stream (round video, while recording) */
  stream: MediaStream | null;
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
const fresh = (): VoiceState => ({ kind: 'voice', stream: null, reviewUrl: null, phase: 'idle', cancel: 0, lock: 0, elapsed: 0, bars: new Array(BARS).fill(0.06) });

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
    const rec: Rec = kind === 'vnote' ? new VnoteRecorder(browserRecorderDeps()) : new VoiceRecorder(browserRecorderDeps());
    this.rec = rec;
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
    if (kind === 'vnote') this.state.value = { ...this.state.peek(), stream: rec.liveStream ?? null };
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
    this.state.value = { ...this.state.peek(), stream: null, reviewUrl: this.url };
    this.dispatch({ t: 'ended' });
  }

  private drop(silent = false): void {
    this.clearTimer();
    this.gen++;
    this.rec?.cancel();
    this.rec = undefined;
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
    this.g = idle();
    this.reset();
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

/** The 200 px circle above the composer: live camera while recording (mirrored, like a mirror; the file is not), the recording itself in review. */
function Disc({ s }: { s: VoiceState }) {
  const vid = useRef<HTMLVideoElement>(null);
  const [live, setLive] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [pos, setPos] = useState(0);
  const review = s.phase === 'review' || (s.phase === 'locked' && !s.stream && !!s.reviewUrl);
  const stream = review ? null : s.stream;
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
  const frac = review ? pos : Math.min(1, s.elapsed / MAX_VNOTE_SEC);
  const toggle = () => {
    const v = vid.current;
    if (!v || !review) return;
    if (v.paused) void v.play().catch(() => undefined);
    else v.pause();
  };
  return (
    <div class={`vn-live${review ? ' review' : ''}`} data-testid="vnote-live">
      <div class="vn-disc">
        {review ? (
          <video ref={vid} class="vn-video" src={s.reviewUrl ?? undefined} playsInline preload="auto" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPos(0)} onTimeUpdate={(e) => setPos(e.currentTarget.duration ? e.currentTarget.currentTime / e.currentTarget.duration : 0)} />
        ) : (
          <video ref={vid} class="vn-video mirror" muted playsInline onPlaying={() => setLive(true)} />
        )}
        {!review && !live && <span class="vn-spin" role="status" aria-label={t('vnote.starting')} />}
        {review && (
          <button type="button" class="vn-play" aria-label={playing ? t('vnote.pause') : t('vnote.play')} onClick={toggle}>
            {playing ? <IconPause /> : <IconPlay />}
          </button>
        )}
      </div>
      <svg class="vn-ring" viewBox="0 0 200 200" aria-hidden="true">
        <circle cx="100" cy="100" r={R} class="vn-ring-bg" />
        <circle cx="100" cy="100" r={R} class="vn-ring-fg" stroke-dasharray={CIRC} stroke-dashoffset={CIRC * (1 - frac)} />
      </svg>
    </div>
  );
}

/** The strip that replaces the message field while recording (and, for a round video, the circle above the composer). */
export function RecorderOverlay({ ctl }: { ctl: VoiceController }) {
  const s = ctl.state.value;
  const vn = s.kind === 'vnote';
  const send = useRef<HTMLButtonElement>(null);
  const locked = s.phase === 'locked' || s.phase === 'review';
  useEffect(() => {
    if (locked && ctl.byKeyboard) send.current?.focus({ preventScroll: true }); // keyboard users land on Send, not on a page they cannot see
  }, [locked]);
  if (s.phase === 'idle' || s.phase === 'press' || (s.phase === 'starting' && !vn)) return null;
  return (
    <div class={`rec${locked ? ' locked' : ' hold'}${vn ? ' rec-vn' : ''}`} role="group" aria-label={t(vn ? 'vnote.recording' : 'voice.recording')}>
      {vn && <Disc s={s} />}
      {locked && (
        <button type="button" class="icon-btn rec-trash" aria-label={t('voice.discard')} onClick={() => ctl.dispatch({ t: 'trash' })}>
          <IconTrash />
        </button>
      )}
      <span class={`rec-dot${s.phase === 'review' ? ' off' : ''}`} aria-hidden="true" />
      <span class="rec-time" role="timer" aria-live="off">
        {formatDuration(s.elapsed)}
      </span>
      {vn ? (
        <span class="rec-wave" aria-hidden="true" />
      ) : (
        <span class="rec-wave" aria-hidden="true">
          {s.bars.map((v, i) => (
            <i key={i} style={{ transform: `scaleY(${v.toFixed(2)})` }} />
          ))}
        </span>
      )}
      {!locked && (
        <span class="rec-hint" aria-hidden="true" style={{ transform: `translateX(${(document.dir === 'rtl' ? 1 : -1) * s.cancel * 48}px)`, opacity: 1 - s.cancel * 0.6 }}>
          <IconChevronLeft />
          <IconTrash />
        </span>
      )}
      {locked && (
        <button type="button" ref={send} class="send in rec-send" aria-label={t('chat.send')} onClick={() => ctl.dispatch({ t: 'send' })}>
          <IconSend />
        </button>
      )}
      {!locked && <span class="rec-lock" aria-hidden="true" style={{ opacity: s.lock }}>
          <IconLock />
        </span>}
    </div>
  );
}
