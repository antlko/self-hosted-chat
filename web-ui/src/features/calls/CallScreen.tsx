import { useEffect, useRef, useState } from 'preact/hooks';
import { peerAvatarSrc } from '../../app/profile';
import { chats } from '../../app/state';
import type { EndReason } from '../../calls/types';
import { Avatar } from '../../ui/Avatar';
import { callState, manager } from './core';
import { audioBlocked, canPickSink, loud, prepareAudio, retryAudio, setLoud, setSink, setVolume, volume } from './audio';
import { IconCamOff, IconFlip, IconHangup, IconLoud, IconMic, IconMicOff, IconMoon, IconPhone, IconSpeaker, IconVideo } from './icons';
import { ScreenOffLayer, screenOff } from './screenoff';
import { openCallInfo } from './CallInfo';
import { IconInfo } from './infoIcons';
import { fmtDuration } from './log';
import { type CallStr, ct } from './strings';
import { ctl } from './strings.lazy';
import './calls.css';

export const END_TEXT: Partial<Record<EndReason, CallStr>> = {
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

/** Attaches a MediaStream to a (muted) <video>. Remote SOUND is not played here: the runtime owns the audio element (./audio), so closing this screen never cuts it. */
function useStream(ref: { current: HTMLVideoElement | null }, stream: MediaStream | null): void {
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    if (v.srcObject !== stream) v.srcObject = stream;
    if (!stream) return;
    try {
      void v.play()?.catch(() => undefined);
    } catch {
      /* not playable yet */
    }
  }, [stream, stream?.getTracks().length]);
}

export function CallScreen() {
  const s = callState.value;
  const mgr = manager();
  const now = useTick(s.phase === 'active' || s.phase === 'reconnecting');
  const remote = useRef<HTMLVideoElement>(null);
  const local = useRef<HTMLVideoElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const blocked = audioBlocked.value;
  useStream(remote, s.remoteStream);
  useStream(local, s.localStream);
  const canOff = !s.video && (s.phase === 'active' || s.phase === 'reconnecting');
  const off = screenOff.value && canOff;
  // the black layer only makes sense while an audio call runs; leave it when the call stops being one
  useEffect(() => {
    if (screenOff.value && !canOff) screenOff.value = false;
  }, [canOff]);

  const chat = chats.value.find((c) => c.chatId === s.chatId);
  const name = chat?.members.find((m) => !m.self)?.name ?? chat?.title ?? '';
  const peerId = s.peerUserId ?? s.chatId ?? '';

  const ending = s.phase === 'ended';
  let status = '';
  if (s.phase === 'outgoing') status = s.ringing ? ctl('ringing') : ct('calling');
  else if (s.phase === 'incoming') status = ct(s.video ? 'incomingVideo' : 'incoming');
  else if (s.phase === 'connecting') status = ct('connecting');
  else if (s.phase === 'reconnecting') status = ct('reconnecting');
  else if (s.phase === 'active') status = s.startedAt ? fmtDuration(Math.max(0, Math.floor((now - s.startedAt) / 1000))) : '';
  else if (ending) status = s.endReason === 'denied' ? ct(s.video ? 'cam' : 'mic') : ct(s.endReason === 'failed' && s.directFailed ? 'directFailed' : (END_TEXT[s.endReason ?? 'hangup'] ?? 'ended'));

  // the other side's picture, not just "this is a video call": an audio-only peer in a call we upgraded sends no video
  const showVideo = s.video && !s.remoteCamOff && !!s.remoteStream && s.remoteStream.getVideoTracks().length > 0 && (s.phase === 'active' || s.phase === 'reconnecting');
  const retryPlay = () => {
    if (blocked) retryAudio();
  };

  return (
    <div ref={root} class={`call${showVideo ? ' has-video' : ''}`} data-phase={s.phase} onClick={retryPlay}>
      <video ref={remote} class={showVideo ? 'call-remote' : 'call-remote off'} muted autoplay playsInline />
      {!showVideo && (
        <div class="call-who">
          <Avatar id={peerId} name={name} size={120} src={peerAvatarSrc(chat?.members.find((m) => !m.self)?.userId)} />
        </div>
      )}
      <div class="call-top">
        <div class="call-name">
          <bdi>{name}</bdi>
        </div>
        <div class="call-status" role="status" aria-live="polite" data-reconnecting={s.phase === 'reconnecting' ? '' : undefined}>
          {status}
        </div>
        {s.camNotice && (
          <div class="call-hint" role="status">
            {ct(s.camNotice === 'failed' ? 'camFailed' : 'camNoPeer')}
          </div>
        )}
        {s.tryingDirect && s.phase === 'connecting' ? <div class="call-hint">{ctl('tryingDirect')}</div> : s.slow && s.phase === 'connecting' && <div class="call-hint">{ctl('slow')}</div>}
      </div>
      {s.callId && (s.phase === 'connecting' || s.phase === 'active' || s.phase === 'reconnecting') && (
        <button
          type="button"
          class="call-info-btn"
          aria-label={ct('details')}
          onClick={(e) => (e.stopPropagation(), s.chatId && s.callId && openCallInfo({ chatId: s.chatId, callId: s.callId, video: s.video, outgoing: s.outgoing }))}
        >
          <IconInfo />
        </button>
      )}
      {blocked && <div class="call-tap">{ct('tapSound')}</div>}
      {(s.phase === 'connecting' || s.phase === 'active' || s.phase === 'reconnecting') && <VolumeSlider />}
      {s.video && s.localStream && s.localStream.getVideoTracks().length > 0 && !ending && <LocalPreview video={local} mirrored={s.facing === 'user'} off={s.cameraOff} />}
      {s.phase === 'incoming' ? (
        <div class="call-bar two">
          <RoundButton cls="red" label={ct('decline')} onClick={() => mgr.decline()}>
            <IconHangup />
          </RoundButton>
          <RoundButton cls="green pulse" label={ct('accept')} onClick={() => (prepareAudio(), void mgr.accept())}>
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
          {!s.video && (s.phase === 'active' || s.phase === 'reconnecting') && (
            <RoundButton cls="small" label={ct('camOn')} onClick={() => void mgr.enableCamera()}>
              <IconVideo />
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
          {s.phase !== 'outgoing' && (
            <RoundButton cls={`small${loud.value ? ' on' : ''}`} label={ct('loud')} pressed={loud.value} onClick={() => setLoud(!loud.value)}>
              <IconLoud />
            </RoundButton>
          )}
          <Speaker />
          {canOff && (
            <RoundButton cls="small" label={ct('screenOff')} onClick={() => (screenOff.value = true)}>
              <IconMoon />
            </RoundButton>
          )}
          <RoundButton cls="red" label={ct('hangup')} onClick={() => mgr.hangup()}>
            <IconHangup />
          </RoundButton>
        </div>
      ) : null}
      {off && <ScreenOffLayer onWake={() => (screenOff.value = false)} />}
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

/**
 * Own volume of the other person's voice. iPhones give a web page neither the earpiece nor a volume handle (the loudspeaker is what
 * a browser gets), so the level is applied in the app (a gain node); see ./audio.
 */
function VolumeSlider() {
  const v = Math.round(volume.value * 100);
  return (
    <div class="call-volume" onClick={(e) => e.stopPropagation()}>
      <IconSpeaker />
      <input
        type="range"
        min={0}
        max={100}
        step={5}
        value={v}
        aria-label={ct('volume')}
        aria-valuetext={`${v}%`}
        onInput={(e) => setVolume(Number((e.currentTarget as HTMLInputElement).value) / 100)}
        onPointerDown={() => prepareAudio()}
        onTouchEnd={() => prepareAudio()}
      />
    </div>
  );
}

/** Output device cycling where the browser allows it (Chrome/desktop: setSinkId). Hidden on iOS and wherever there is a single output. */
function Speaker() {
  const [outs, setOuts] = useState<MediaDeviceInfo[]>([]);
  const [i, setI] = useState(0);
  useEffect(() => {
    if (!canPickSink() || !navigator.mediaDevices?.enumerateDevices) return;
    void navigator.mediaDevices.enumerateDevices().then((d) => setOuts(d.filter((x) => x.kind === 'audiooutput')), () => undefined);
  }, []);
  if (outs.length < 2) return null;
  const next = () => {
    const n = (i + 1) % outs.length;
    setI(n);
    setSink(outs[n]!.deviceId);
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
