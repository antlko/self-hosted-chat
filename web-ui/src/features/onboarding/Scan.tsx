import { useEffect, useRef, useState } from 'preact/hooks';
import type { Entry } from '../../app/state';
import { IconClose } from '../../ui/Icons';
import { parseLinkInput } from './Onboarding';
import { SCAN_EVERY_MS, cameraFailure, loadDecoder, scaled } from './scanCore';
import { sc, type ScanKey } from './scanStrings';
import './scanView.css';

type Phase = 'starting' | 'live' | 'denied' | 'nocam' | 'unavailable' | 'error';

/**
 * Full-screen camera view that reads an invite or setup QR code. Only a code that parses as an invite/setup link (or a bare invite code)
 * is accepted; anything else shows a short hint and scanning goes on. The camera is stopped on success, on close, on unmount and when the page is hidden.
 */
export function Scan({ onEntry, onText, notText, onClose }: { onEntry?: (e: Entry) => void; onText?: (raw: string) => boolean; notText?: string; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  const [phase, setPhase] = useState<Phase>('starting');
  const [notLink, setNotLink] = useState(false);

  useEffect(() => {
    closeBtn.current?.focus();
    let live = true;
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let hintTimer: ReturnType<typeof setTimeout> | undefined;

    const stop = () => {
      live = false;
      if (timer) clearTimeout(timer);
      if (hintTimer) clearTimeout(hintTimer);
      stream?.getTracks().forEach((t) => t.stop());
      stream = null;
      if (video.current) video.current.srcObject = null;
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') onClose();
    };
    const onHide = () => {
      if (document.visibilityState === 'hidden') onClose();
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('visibilitychange', onHide);

    void (async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setPhase('unavailable');
        return;
      }
      try {
        const s = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 640 }, height: { ideal: 480 } } });
        if (!live) {
          s.getTracks().forEach((t) => t.stop());
          return;
        }
        stream = s;
        const v = video.current;
        if (!v) return;
        v.srcObject = s;
        await v.play();
        const decode = await loadDecoder();
        if (!live) return;
        setPhase('live');
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) throw new Error('no 2d context');
        const tick = () => {
          if (!live) return;
          if (v.readyState >= 2 && v.videoWidth > 0) {
            const d = scaled(v.videoWidth, v.videoHeight);
            if (canvas.width !== d.w || canvas.height !== d.h) {
              canvas.width = d.w;
              canvas.height = d.h;
            }
            ctx.drawImage(v, 0, 0, d.w, d.h);
            const text = decode(ctx.getImageData(0, 0, d.w, d.h).data, d.w, d.h);
            if (text) {
              if (onText) {
                // another kind of code (the QR move): the caller decides; true = taken
                if (onText(text)) {
                  stop();
                  return;
                }
              } else {
                const e = parseLinkInput(text);
                if (e) {
                  stop();
                  onEntry?.(e);
                  return;
                }
              }
              setNotLink(true);
              if (hintTimer) clearTimeout(hintTimer);
              hintTimer = setTimeout(() => setNotLink(false), 2500);
            }
          }
          timer = setTimeout(tick, SCAN_EVERY_MS);
        };
        tick();
      } catch (e) {
        if (!live) return;
        stop();
        setPhase(cameraFailure(e));
      }
    })();

    return () => {
      stop();
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('visibilitychange', onHide);
    };
  }, []);

  const msg: ScanKey = notLink ? 'notlink' : phase === 'live' ? 'hint' : phase === 'starting' ? 'starting' : phase;
  return (
    <div class="scan" role="dialog" aria-modal="true" aria-label={sc('title')}>
      <video ref={video} class="scan-video" muted playsInline autoplay />
      {phase === 'live' && <div class="scan-frame" aria-hidden="true" />}
      <p class={`scan-msg${notLink || (phase !== 'live' && phase !== 'starting') ? ' warn' : ''}`} role="status">
        {notLink && notText ? notText : sc(msg)}
      </p>
      <button type="button" class="btn secondary scan-close" ref={closeBtn} onClick={onClose}>
        <IconClose />
        {sc('close')}
      </button>
    </div>
  );
}
