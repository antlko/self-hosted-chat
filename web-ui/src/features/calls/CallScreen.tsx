import { useEffect, useRef, useState } from 'preact/hooks';
import { chats } from '../../app/state';
import type { EndReason } from '../../calls/types';
import { Avatar } from '../../ui/Avatar';
import { callState, manager } from './core';
import { IconCamOff, IconFlip, IconHangup, IconMic, IconMicOff, IconPhone, IconSpeaker, IconVideo } from './icons';
import { fmtDuration } from './log';
import { type CallStr, ct } from './strings';
import './calls.css';

const END_TEXT: Partial<Record<EndReason, CallStr>> = {
  declined: 'declined',
  busy: 'busy',
  noanswer: 'noanswer',
  failed: 'failed',
  unavailable: 'unavailable',
  hangup: 'ended',
  missed: 'ended',
};

function useTick(on: boolean): number {
  const [, set] = useState(0);
  useEffect(() => {
    if (!on) return;
    const id = setInterval(() => set((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [on]);
  return Date.now();
}

/** Attaches a MediaStream to a <video>; plays it, and reports when the browser wants a tap (autoplay policy). */
function useStream(ref: { current: HTMLVideoElement | null }, stream: MediaStream | null, onBlocked?: (b: boolean) => void): void {
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    if (v.srcObject !== stream) v.srcObject = stream;
    if (!stream) return;
    v.play().then(
      () => onBlocked?.(false),
      () => onBlocked?.(true),
    );
  }, [stream, stream?.getTracks().length]);
}

export function CallScreen() {
  const s = callState.value;
  const mgr = manager();
  const now = useTick(s.phase === 'active' || s.phase === 'reconnecting');
  const remote = useRef<HTMLVideoElement>(null);
  const local = useRef<HTMLVideoElement>(null);
  const [blocked, setBlocked] = useState(false);
  useStream(remote, s.remoteStream, setBlocked);
  useStream(local, s.localStream);

  const chat = chats.value.find((c) => c.chatId === s.chatId);
  const name = chat?.members.find((m) => !m.self)?.name ?? chat?.title ?? '';
  const peerId = s.peerUserId ?? s.chatId ?? '';

  const ending = s.phase === 'ended';
  let status = '';
  if (s.phase === 'outgoing') status = ct('calling');
  else if (s.phase === 'incoming') status = ct(s.video ? 'incomingVideo' : 'incoming');
  else if (s.phase === 'connecting') status = ct('connecting');
  else if (s.phase === 'reconnecting') status = ct('reconnecting');
  else if (s.phase === 'active') status = s.startedAt ? fmtDuration(Math.max(0, Math.floor((now - s.startedAt) / 1000))) : '';
  else if (ending) status = s.endReason === 'denied' ? ct(s.video ? 'cam' : 'mic') : ct(s.endReason === 'failed' && s.directFailed ? 'directFailed' : (END_TEXT[s.endReason ?? 'hangup'] ?? 'ended'));

  const showVideo = s.video && !!s.remoteStream && (s.phase === 'active' || s.phase === 'reconnecting');
  const retryPlay = () => {
    if (blocked) void remote.current?.play().then(() => setBlocked(false), () => undefined);
  };

  return (
    <div class={`call${showVideo ? ' has-video' : ''}`} data-phase={s.phase} onClick={retryPlay}>
      <video ref={remote} class={showVideo ? 'call-remote' : 'call-remote off'} autoplay playsInline />
      {!showVideo && (
        <div class="call-who">
          <Avatar id={peerId} name={name} size={120} />
        </div>
      )}
      <div class="call-top">
        <div class="call-name">
          <bdi>{name}</bdi>
        </div>
        <div class="call-status" role="status" aria-live="polite" data-reconnecting={s.phase === 'reconnecting' ? '' : undefined}>
          {status}
        </div>
      </div>
      {blocked && <div class="call-tap">{ct('tapSound')}</div>}
      {s.video && s.localStream && !ending && <LocalPreview video={local} mirrored={s.facing === 'user'} off={s.cameraOff} />}
      {s.phase === 'incoming' ? (
        <div class="call-bar two">
          <RoundButton cls="red" label={ct('decline')} onClick={() => mgr.decline()}>
            <IconHangup />
          </RoundButton>
          <RoundButton cls="green pulse" label={ct('accept')} onClick={() => void mgr.accept()}>
            {s.video ? <IconVideo /> : <IconPhone />}
          </RoundButton>
        </div>
      ) : !ending ? (
        <div class="call-bar">
          {s.phase !== 'outgoing' && (
            <RoundButton cls={`small${s.muted ? ' on' : ''}`} label={ct(s.muted ? 'unmute' : 'mute')} pressed={s.muted} onClick={() => mgr.setMuted(!s.muted)}>
              {s.muted ? <IconMicOff /> : <IconMic />}
            </RoundButton>
          )}
          {s.video && s.phase !== 'outgoing' && (
            <RoundButton cls={`small${s.cameraOff ? ' on' : ''}`} label={ct(s.cameraOff ? 'camOn' : 'camOff')} pressed={s.cameraOff} onClick={() => mgr.setCameraOff(!s.cameraOff)}>
              <IconCamOff />
            </RoundButton>
          )}
          {s.video && s.phase !== 'outgoing' && canFlip() && (
            <RoundButton cls="small" label={ct('flip')} onClick={() => void mgr.flipCamera()}>
              <IconFlip />
            </RoundButton>
          )}
          <Speaker remote={remote} />
          <RoundButton cls="red" label={ct('hangup')} onClick={() => mgr.hangup()}>
            <IconHangup />
          </RoundButton>
        </div>
      ) : null}
    </div>
  );
}

function canFlip(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
}

function RoundButton(p: { cls: string; label: string; onClick: () => void; pressed?: boolean; children: preact.ComponentChildren }) {
  return (
    <button type="button" class={`call-btn ${p.cls}`} aria-label={p.label} aria-pressed={p.pressed} onClick={(e) => (e.stopPropagation(), p.onClick())}>
      {p.children}
    </button>
  );
}

/** Output device cycling where the browser allows it (Chrome/desktop: setSinkId). Hidden on iOS and wherever there is a single output. */
function Speaker({ remote }: { remote: { current: HTMLVideoElement | null } }) {
  const [outs, setOuts] = useState<MediaDeviceInfo[]>([]);
  const [i, setI] = useState(0);
  useEffect(() => {
    const el = remote.current as (HTMLVideoElement & { setSinkId?: (id: string) => Promise<void> }) | null;
    if (!el || typeof el.setSinkId !== 'function' || !navigator.mediaDevices?.enumerateDevices) return;
    void navigator.mediaDevices.enumerateDevices().then((d) => setOuts(d.filter((x) => x.kind === 'audiooutput')), () => undefined);
  }, []);
  if (outs.length < 2) return null;
  const next = () => {
    const n = (i + 1) % outs.length;
    setI(n);
    void (remote.current as unknown as { setSinkId(id: string): Promise<void> }).setSinkId(outs[n]!.deviceId).catch(() => undefined);
  };
  return (
    <RoundButton cls="small" label={ct('speaker')} onClick={next}>
      <IconSpeaker />
    </RoundButton>
  );
}

/** Small self view; drag it anywhere (pointer capture; clamped to the screen). */
function LocalPreview({ video, mirrored, off }: { video: { current: HTMLVideoElement | null }; mirrored: boolean; off: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const down = (e: PointerEvent) => {
    const r = box.current!.getBoundingClientRect();
    drag.current = { x: e.clientX, y: e.clientY, ox: r.left, oy: r.top };
    box.current!.setPointerCapture(e.pointerId);
  };
  const move = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const r = box.current!.getBoundingClientRect();
    const x = Math.min(Math.max(0, d.ox + e.clientX - d.x), innerWidth - r.width);
    const y = Math.min(Math.max(0, d.oy + e.clientY - d.y), innerHeight - r.height);
    setPos({ x, y });
  };
  return (
    <div
      ref={box}
      class={`call-local${off ? ' off' : ''}`}
      style={pos ? { left: `${pos.x}px`, top: `${pos.y}px`, insetInlineEnd: 'auto', insetBlockStart: 'auto' } : undefined}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={() => (drag.current = null)}
      onPointerCancel={() => (drag.current = null)}
    >
      <video ref={video} muted autoplay playsInline style={mirrored ? { transform: 'scaleX(-1)' } : undefined} />
    </div>
  );
}
