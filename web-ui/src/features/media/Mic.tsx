import { useEffect, useRef, useState } from 'preact/hooks';
import { t } from '../../i18n';
import { IconMic } from './icons';
import type { VoiceController } from './voiceCtl';

type Mod = typeof import('./voiceCtl');
let modP: Promise<Mod> | undefined;
let mod: Mod | undefined;
const load = () => (modP ??= import('./voiceCtl').then((m) => (mod = m)));

/** composerRight (only while the message field is empty): hold to record, slide left to cancel, tap to lock. */
export function Mic({ chatId }: { chatId: string }) {
  const [m, setM] = useState<Mod | undefined>(mod);
  const ctl = useRef<VoiceController | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const [, force] = useState(0);
  const supported = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined';

  useEffect(() => {
    if (!supported) return;
    const idleLoad = (window as unknown as { requestIdleCallback?: (cb: () => void) => void }).requestIdleCallback ?? ((cb: () => void) => setTimeout(cb, 200));
    idleLoad(() => void load().then(setM));
  }, []);
  const unsub = useRef<(() => void) | null>(null);
  const ensure = (mm: Mod): VoiceController => {
    if (!ctl.current) {
      ctl.current = new mm.VoiceController(chatId);
      unsub.current = ctl.current.state.subscribe(() => force((n) => n + 1));
    }
    return ctl.current;
  };
  useEffect(() => {
    const hidden = () => document.visibilityState === 'hidden' && ctl.current?.interrupt();
    document.addEventListener('visibilitychange', hidden);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      unsub.current?.();
      ctl.current?.dispose(); // never leave the microphone open (chat switched, composer unmounted)
      ctl.current = null;
    };
  }, [chatId]);
  useEffect(() => {
    if (m) ensure(m);
  }, [m]);

  if (!supported) return null;

  const withCtl = async (fn: (c: VoiceController) => void) => {
    const mm = mod ?? (await load());
    setM(mm);
    fn(ensure(mm));
  };
  const phase = ctl.current?.state.value.phase ?? 'idle';
  const active = phase === 'hold' || phase === 'starting';

  return (
    <>
      {m && ctl.current && <m.RecorderOverlay ctl={ctl.current} />}
      <button
        type="button"
        ref={btn}
        class={`icon-btn mic${active ? ' hold' : ''}`}
        aria-label={t('voice.record')}
        aria-pressed={phase !== 'idle' ? 'true' : 'false'}
        onContextMenu={(e) => e.preventDefault()}
        onPointerDown={(e) => {
          if (e.button !== 0 && e.pointerType === 'mouse') return;
          e.preventDefault();
          try {
            btn.current?.setPointerCapture(e.pointerId);
          } catch {
            /* synthetic events */
          }
          const ev = { t: 'down' as const, at: performance.now(), x: e.clientX, y: e.clientY };
          void withCtl((c) => c.dispatch(ev));
        }}
        onPointerMove={(e) => ctl.current?.dispatch({ t: 'move', x: e.clientX, y: e.clientY })}
        onPointerUp={() => ctl.current?.dispatch({ t: 'up', at: performance.now() })}
        onPointerCancel={() => ctl.current?.dispatch({ t: 'pointercancel' })}
        onKeyDown={(e) => {
          // keyboard / switch access: Enter or Space starts a locked recording
          if ((e.key === 'Enter' || e.key === ' ') && !e.repeat && phase === 'idle') {
            e.preventDefault();
            void withCtl((c) => {
              c.dispatch({ t: 'down', at: performance.now(), x: 0, y: 0 });
              c.dispatch({ t: 'up', at: performance.now() });
            });
          }
        }}
      >
        <IconMic />
      </button>
    </>
  );
}
