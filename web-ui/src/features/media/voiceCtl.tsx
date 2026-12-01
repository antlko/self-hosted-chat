import { signal } from '@preact/signals';
import { toast } from '../../app/toast';
import { registerBusy } from '../../pwa/busy';
import { t } from '../../i18n';
import { formatDuration } from '../../media/filename';
import { MIN_VOICE_SEC, type Gesture, type Phase, type Recording, VoiceRecorder, browserRecorderDeps, idle, step, type GEvent } from '../../media/voice';
import { IconChevronLeft, IconTrash } from './icons';
import { IconLock, IconSend } from '../../ui/Icons';
import { takeReply } from '../messages/reply';
import { sender } from './sender';

export interface VoiceState {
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
const fresh = (): VoiceState => ({ phase: 'idle', cancel: 0, lock: 0, elapsed: 0, bars: new Array(BARS).fill(0.06) });

/** Mic availability: no dead button where recording cannot work (insecure context, no MediaRecorder). */
export const canRecord = (): boolean => typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined';

export class VoiceController {
  readonly state = signal<VoiceState>(fresh());
  private g: Gesture = idle();
  private rec?: VoiceRecorder;
  private kept: Recording | null = null;
  private gen = 0;

  constructor(private readonly chatId: string) {}

  private publish(p: Partial<VoiceState> = {}): void {
    this.state.value = { ...this.state.peek(), phase: this.g.phase, cancel: this.g.cancel, lock: this.g.lock, ...p };
    if (this.g.phase === 'idle') active.delete(this);
    else active.add(this);
  }

  private reset(): void {
    this.state.value = fresh();
    active.delete(this);
  }

  dispatch(e: GEvent): void {
    const r = step(this.g, e, document.dir === 'rtl');
    this.g = r.g;
    this.publish();
    if (r.effect === 'open') void this.open();
    else if (r.effect === 'send') void this.send();
    else if (r.effect === 'cancel') this.drop();
    else if (r.effect === 'discard') this.drop(true);
  }

  private async open(): Promise<void> {
    const gen = ++this.gen;
    const rec = new VoiceRecorder(browserRecorderDeps());
    this.rec = rec;
    this.kept = null;
    rec.onLevel = (level, elapsed) => {
      const bars = [...this.state.peek().bars.slice(1), Math.max(0.06, level)];
      this.state.value = { ...this.state.peek(), elapsed, bars };
    };
    rec.onEnded = () => {
      if (this.gen !== gen) return;
      void rec.finish().then((r) => {
        this.kept = r;
        this.dispatch({ t: 'ended' });
      });
    };
    try {
      await rec.start(); // the user gesture is the pointerdown that led here
    } catch (e) {
      if (this.gen !== gen) return;
      this.rec = undefined;
      this.dispatch({ t: 'failed' });
      toast(t((e as { name?: string }).name === 'NotFoundError' ? 'voice.nomic' : 'voice.denied'));
      return;
    }
    if (this.gen !== gen) {
      rec.cancel();
      return;
    }
    navigator.vibrate?.(8);
    this.dispatch({ t: 'ready', at: performance.now() });
  }

  private drop(silent = false): void {
    this.gen++;
    this.rec?.cancel();
    this.rec = undefined;
    this.kept = null;
    this.g = idle();
    this.reset();
    if (!silent) navigator.vibrate?.(12);
  }

  private async send(): Promise<void> {
    const rec = this.rec;
    this.rec = undefined;
    this.gen++;
    const out = this.kept ?? (rec ? await rec.finish() : null);
    this.kept = null;
    this.g = idle();
    this.reset();
    if (!out || out.duration < MIN_VOICE_SEC) return; // an accidental tap sends nothing
    const { extras, restore } = takeReply(this.chatId);
    try {
      sender().voice(this.chatId, out, extras);
    } catch (e) {
      restore();
      throw e;
    }
  }

  /** Release the microphone no matter what (unmount, chat switch, tab hidden). */
  dispose(): void {
    this.gen++;
    this.rec?.cancel();
    this.rec = undefined;
    this.g = idle();
    this.reset();
  }

  /** Page hidden while recording (call, app switch): stop and keep what exists for review. */
  interrupt(): void {
    const p = this.g.phase;
    if (p === 'hold' || p === 'locked') {
      const rec = this.rec;
      void rec?.finish().then((r) => {
        this.kept = r;
        this.dispatch({ t: 'ended' });
      });
    }
  }
}

/** The strip that replaces the message field while recording. */
export function RecorderOverlay({ ctl }: { ctl: VoiceController }) {
  const s = ctl.state.value;
  if (s.phase === 'idle' || s.phase === 'starting') return null;
  const locked = s.phase === 'locked' || s.phase === 'review';
  return (
    <div class={`rec${locked ? ' locked' : ' hold'}`} role="group" aria-label={t('voice.recording')}>
      {locked && (
        <button type="button" class="icon-btn rec-trash" aria-label={t('voice.discard')} onClick={() => ctl.dispatch({ t: 'trash' })}>
          <IconTrash />
        </button>
      )}
      <span class={`rec-dot${s.phase === 'review' ? ' off' : ''}`} aria-hidden="true" />
      <span class="rec-time" role="timer" aria-live="off">
        {formatDuration(s.elapsed)}
      </span>
      <span class="rec-wave" aria-hidden="true">
        {s.bars.map((v, i) => (
          <i key={i} style={{ transform: `scaleY(${v.toFixed(2)})` }} />
        ))}
      </span>
      {!locked && (
        <span class="rec-hint" aria-hidden="true" style={{ transform: `translateX(${(document.dir === 'rtl' ? 1 : -1) * s.cancel * 48}px)`, opacity: 1 - s.cancel * 0.6 }}>
          <IconChevronLeft />
          <IconTrash />
        </span>
      )}
      {locked && (
        <button type="button" class="send in rec-send" aria-label={t('chat.send')} onClick={() => ctl.dispatch({ t: 'send' })}>
          <IconSend />
        </button>
      )}
      {!locked && <span class="rec-lock" aria-hidden="true" style={{ opacity: s.lock }}>
          <IconLock />
        </span>}
    </div>
  );
}
