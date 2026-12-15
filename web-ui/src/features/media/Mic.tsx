import { useEffect, useRef, useState } from 'preact/hooks';
import { toast } from '../../app/toast';
import { t } from '../../i18n';
import { IconCam, IconMic } from './icons';
import { effectiveMode, takeHint, toggleMode, watchCameras } from './recMode';
import type { VoiceController } from './voiceCtl';

type Mod = typeof import('./voiceCtl');
let modP: Promise<Mod> | undefined;
let mod: Mod | undefined;
const load = () => (modP ??= import('./voiceCtl').then((m) => (mod = m)));

/**
 * composerRight (only while the message field is empty). A tap switches voice <-> round video (ADR-015); a hold of 250 ms or more records (the device
 * is opened then, never on the press): slide left to cancel, slide up to lock, release to send. Keyboard: Enter switches, hold Space to record locked.
 */
export function Mic({ chatId }: { chatId: string }) {
  const [m, setM] = useState<Mod | undefined>(mod);
  const ctl = useRef<VoiceController | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const [, force] = useState(0);
  const [said, setSaid] = useState('');
  /** The press that is on RIGHT NOW (pointer id, -1 = keyboard). Set synchronously, so a release that comes while the lazy chunk is still loading is never lost. */
  const press = useRef<{ id: number } | null>(null);
  const alive = useRef(true);
  const chatNow = useRef(chatId);
  chatNow.current = chatId; // the button persists across chats: a late chunk must not act for another one
  const supported = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined';
  const mode = supported ? effectiveMode() : 'mic'; // reading the signals subscribes this button to mode and camera changes

  useEffect(() => {
    if (!supported) return;
    const stop = watchCameras();
    const idleLoad = (window as unknown as { requestIdleCallback?: (cb: () => void) => void }).requestIdleCallback ?? ((cb: () => void) => setTimeout(cb, 200));
    idleLoad(() => void load().then(setM));
    return stop;
  }, []);
  const unsub = useRef<(() => void) | null>(null);
  const onTap = () => {
    const next = toggleMode();
    setSaid(t(next === 'cam' ? 'vnote.modeVideo' : 'vnote.modeVoice'));
    if (next === 'cam' && takeHint()) toast(t('vnote.hint'));
    navigator.vibrate?.(6);
  };
  const ensure = (mm: Mod): VoiceController => {
    if (!ctl.current) {
      ctl.current = new mm.VoiceController(chatId, { kind: () => (effectiveMode() === 'cam' ? 'vnote' : 'voice'), onTap });
      unsub.current = ctl.current.state.subscribe(() => force((n) => n + 1));
    }
    return ctl.current;
  };
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false; // a chunk that arrives after unmount must not create a controller
      press.current = null;
    };
  }, []);
  useEffect(() => {
    const hidden = () => document.visibilityState === 'hidden' && ctl.current?.interrupt();
    document.addEventListener('visibilitychange', hidden);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      press.current = null; // a press of the previous chat is over
      unsub.current?.();
      ctl.current?.dispose(); // never leave the microphone or camera open (chat switched, composer unmounted)
      ctl.current = null;
    };
  }, [chatId]);
  useEffect(() => {
    if (m) ensure(m);
  }, [m]);

  if (!supported) return null;

  /** Runs `fn` on the controller once the chunk is there, but only if `still()` holds then (the press is still on, the button still mounted). */
  const withCtl = async (fn: (c: VoiceController) => void, still: () => boolean = () => true) => {
    const mm = mod ?? (await load());
    if (!alive.current || !still()) return;
    setM(mm);
    fn(ensure(mm));
  };
  /** A pointer event of the pressing pointer only (a second finger or another button is ignored). */
  const mine = (e: PointerEvent) => press.current?.id === e.pointerId;
  const release = (ev: Parameters<VoiceController['dispatch']>[0]) => {
    press.current = null;
    ctl.current?.dispatch(ev);
  };
  const phase = ctl.current?.state.value.phase ?? 'idle';
  const active = phase === 'hold' || phase === 'starting';
  const cam = mode === 'cam';

  return (
    <>
      {m && ctl.current && <m.RecorderOverlay ctl={ctl.current} />}
      <button
        type="button"
        ref={btn}
        class={`icon-btn mic${active ? ' hold' : ''}`}
        data-mode={mode}
        aria-label={t(cam ? 'vnote.record' : 'voice.record')}
        aria-pressed={phase !== 'idle' && phase !== 'press' ? 'true' : 'false'}
        onContextMenu={(e) => e.preventDefault()}
        onPointerDown={(e) => {
          if (e.button !== 0 && e.pointerType === 'mouse') return;
          e.preventDefault();
          if (press.current) return; // a second finger / button while a press is on
          try {
            btn.current?.setPointerCapture(e.pointerId);
          } catch {
            /* synthetic events */
          }
          const p = { id: e.pointerId };
          press.current = p;
          const ev = { t: 'down' as const, at: performance.now(), x: e.clientX, y: e.clientY };
          void withCtl((c) => c.dispatch(ev), () => press.current === p);
        }}
        onPointerMove={(e) => mine(e) && ctl.current?.dispatch({ t: 'move', x: e.clientX, y: e.clientY })}
        onPointerUp={(e) => mine(e) && release({ t: 'up', at: performance.now() })}
        onPointerCancel={(e) => mine(e) && release({ t: 'pointercancel' })}
        onLostPointerCapture={(e) => mine(e) && release({ t: 'pointercancel' })}
        onKeyDown={(e) => {
          if (e.repeat) return void (e.key === ' ' && e.preventDefault());
          if (e.key === 'Enter') {
            e.preventDefault();
            if (phase === 'idle') onTap();
          } else if (e.key === ' ' && phase === 'idle') {
            // a quick Space press switches (on release); held >= 250 ms it starts a LOCKED recording
            e.preventDefault();
            const p = { id: -1 };
            press.current = p;
            void withCtl((c) => c.dispatch({ t: 'down', at: performance.now(), x: 0, y: 0, kbd: true }), () => press.current === p);
          }
        }}
        onKeyUp={(e) => {
          if (e.key !== ' ') return;
          e.preventDefault();
          if (press.current?.id === -1) release({ t: 'up', at: performance.now() });
        }}
        onBlur={() => {
          const kbd = press.current?.id === -1;
          if (kbd) press.current = null; // focus moved (to Send on lock): the key release will not come here
          if (kbd && ctl.current?.state.peek().phase === 'press') ctl.current.dispatch({ t: 'pointercancel' });
        }}
      >
        <span class={`mic-ico${cam ? '' : ' on'}`}>
          <IconMic />
        </span>
        <span class={`mic-ico${cam ? ' on' : ''}`}>
          <IconCam />
        </span>
        <span class="sr-only" role="status">
          {said}
        </span>
      </button>
      {/* No physical hold needed (screen reader / switch / touch AT): a plain activation starts a LOCKED recording. Visible to assistive tech and Tab only. */}
      <button
        type="button"
        class="sr-only mic-hf"
        disabled={phase !== 'idle'}
        aria-label={t(cam ? 'vnote.handsFree' : 'voice.handsFree')}
        onClick={() => {
          const at = chatId;
          void withCtl((c) => c.startLocked(), () => chatNow.current === at);
        }}
      />
    </>
  );
}
