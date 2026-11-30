import { useComputed } from '@preact/signals';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { lockGeneration, onLock } from '../../app/lockCleanup';
import type { MessageView } from '../../engine';
import type { VoiceBody } from '../../engine/body';
import { t } from '../../i18n';
import { mediaCache, purgeHooks } from '../../media/cache';
import { formatDuration } from '../../media/filename';
import { MediaError } from '../../media/errors';
import { canPlayMime, playedBars, player, scrubFraction } from '../../media/player';
import { canFallback, type Pcm } from '../../media/opusFallback';
import { saveBlob } from '../../media/save';
import { IconAlert, IconDownload, IconPause, IconPlay, Ring } from './icons';
import { fetchMediaBlob, limited } from './net';

/** Decoded PCM of recent fallback voices (webm/opus on browsers that cannot play it), newest last. */
const pcmCache = new Map<string, Pcm>();
purgeHooks.add((id) => pcmCache.delete(id));
onLock(() => pcmCache.clear()); // decoded audio of the locked session
let sharedCtx: AudioContext | undefined;
const audioCtx = (): AudioContext => (sharedCtx ??= new (window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)());

const extOf = (mime: string) => (mime.includes('mp4') || mime.includes('aac') ? 'm4a' : mime.includes('ogg') ? 'ogg' : 'webm');

interface ViewProps {
  b: VoiceBody;
  playing: boolean;
  pos: number;
  rate: number;
  current: boolean;
  loading: boolean;
  unsupported: boolean;
  failed: boolean;
  onPlay(from?: number): void;
  onSeek(f: number): void;
  onRate(): void;
  onDownload(): void;
}

function View(p: ViewProps) {
  const { b } = p;
  const bars = b.waveform.length ? b.waveform : new Array(64).fill(40);
  const played = p.current ? playedBars(p.pos, b.duration, bars.length) : 0;
  const el = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const frac = (e: PointerEvent) => {
    const r = el.current!.getBoundingClientRect();
    return scrubFraction(e.clientX, r.left, r.width, document.dir === 'rtl');
  };
  const shown = p.current && p.pos > 0 ? p.pos : b.duration;
  return (
    <div class={`vb${p.current ? ' cur' : ''}`}>
      <button
        type="button"
        class="vb-btn"
        aria-label={p.unsupported || p.failed ? t('media.save') : p.playing ? t('voice.pause') : t('voice.play')}
        onClick={() => (p.unsupported || p.failed ? p.onDownload() : p.onPlay())}
      >
        {p.loading && <Ring value={0.3} size={44} spin />}
        {p.unsupported || p.failed ? <IconDownload /> : p.playing ? <IconPause /> : <IconPlay />}
      </button>
      <div class="vb-main">
        <div
          class="vb-wave"
          ref={el}
          role="slider"
          tabIndex={0}
          aria-label={t('voice.position')}
          aria-valuemin={0}
          aria-valuemax={Math.round(b.duration)}
          aria-valuenow={Math.round(p.current ? p.pos : 0)}
          aria-valuetext={formatDuration(p.current ? p.pos : 0)}
          onPointerDown={(e) => {
            if (p.unsupported || p.failed) return;
            dragging.current = true;
            (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
            if (p.current) p.onSeek(frac(e));
            else p.onPlay(frac(e));
          }}
          onPointerMove={(e) => dragging.current && p.current && p.onSeek(frac(e))}
          onPointerUp={() => (dragging.current = false)}
          onPointerCancel={() => (dragging.current = false)}
          onKeyDown={(e) => {
            if (!p.current) return;
            const step = (e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0) * (document.dir === 'rtl' ? -1 : 1);
            if (step) {
              e.preventDefault();
              p.onSeek(Math.max(0, Math.min(1, (p.pos + step * 5) / Math.max(1, b.duration))));
            }
          }}
        >
          {bars.map((v, i) => (
            <i key={i} class={i < played ? 'on' : undefined} style={{ transform: `scaleY(${Math.max(0.12, v / 255).toFixed(2)})` }} />
          ))}
        </div>
        <div class="vb-row">
          <span class="vb-time">{p.unsupported ? <IconAlert /> : formatDuration(shown)}</span>
          {p.unsupported && <span class="vb-note">{t('voice.cantPlay')}</span>}
          {p.current && !p.unsupported && (
            <button type="button" class="vb-rate" onClick={p.onRate} aria-label={t('voice.speed')}>
              {p.rate}×
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export function VoiceBubble({ msg }: { msg: MessageView }) {
  const b = msg.body as VoiceBody | null;
  const id = b?.mediaId ?? '';
  const pl = player();
  const isCur = useComputed(() => pl.state.value.id === id);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const native = useMemo(() => !b || typeof Audio === 'undefined' || canPlayMime(document.createElement('audio'), b.mime), [b?.mime]);
  const viaWasm = !native && !!b && canFallback(b.mime);
  const unsupported = !native && !viaWasm; // neither <audio> nor the WASM fallback can play it: offer the file
  // one cache reference per mounted bubble, however often it is replayed (retain per play + one release leaked entries past the budget)
  const held = useRef<string | null>(null);
  useEffect(
    () => () => {
      if (held.current !== null) mediaCache.release(held.current);
      held.current = null;
    },
    [id],
  );
  if (!b || b.t !== 'voice') return <span class="muted-text">{t('msg.unsupported')}</span>;

  const blobUrl = async (): Promise<string> => mediaCache.load(id, () => limited(() => fetchMediaBlob(b)));

  const playWasm = async (from: number) => {
    if (pl.isCurrent(id) && pl.isAlt() && pl.state.peek().error === null && pcmCache.has(id)) {
      if (from > 0) pl.seek(id, from, b.duration);
      return void pl.toggle(id, '', b.duration);
    }
    const ctx = audioCtx();
    void ctx.resume().catch(() => undefined); // inside the tap
    setLoading(true);
    setFailed(false);
    const gen = lockGeneration();
    const stale = () => mediaCache.isPurged(id) || gen !== lockGeneration(); // deleted for everyone / app locked while it was downloading or decoding
    try {
      let pcm = pcmCache.get(id);
      if (!pcm) {
        const blob = await limited(() => fetchMediaBlob(b));
        pcm = await (await import('../../media/opusFallback')).decodeWebmOpus(blob);
        if (stale()) throw new MediaError('canceled');
        pcmCache.set(id, pcm);
        if (pcmCache.size > 4) pcmCache.delete(pcmCache.keys().next().value!);
      }
      const { PcmAudio } = await import('../../media/pcmaudio');
      if (stale()) throw new MediaError('canceled');
      await pl.playAlt(id, new PcmAudio(ctx as never, pcm), b.duration, from);
    } catch (e) {
      if (!(e instanceof MediaError && e.code === 'canceled')) setFailed(true);
    } finally {
      setLoading(false);
    }
  };

  const play = async (from = 0) => {
    if (viaWasm) return playWasm(from);
    if (pl.isCurrent(id) && pl.state.peek().error === null && mediaCache.has(id)) {
      if (from > 0) pl.seek(id, from, b.duration);
      return void pl.toggle(id, mediaCache.get(id)!, b.duration);
    }
    pl.unlock(); // synchronous, inside the tap: iOS needs it before the download
    setLoading(true);
    setFailed(false);
    try {
      const url = await blobUrl();
      if (held.current !== id) {
        mediaCache.retain(id);
        held.current = id;
      }
      await pl.play(id, url, b.duration, from);
    } catch (e) {
      if (!(e instanceof MediaError && e.code === 'canceled')) setFailed(true);
    } finally {
      setLoading(false);
    }
  };
  const download = async () => {
    try {
      saveBlob(await fetchMediaBlob(b), `${t('voice.file')}.${extOf(b.mime)}`);
    } catch {
      setFailed(true);
    }
  };
  const common = { b, unsupported, loading, onPlay: (f?: number) => void play(f), onSeek: (f: number) => pl.seek(id, f, b.duration), onRate: () => pl.cycleRate(), onDownload: () => void download() };
  return isCur.value ? <Live {...common} failed={failed} /> : <View {...common} failed={failed} playing={false} pos={0} rate={pl.state.peek().rate} current={false} />;
}

function Live(p: Omit<ViewProps, 'playing' | 'pos' | 'rate' | 'current'>) {
  const s = player().state.value; // subscribes only the playing bubble to position updates
  return <View {...p} failed={p.failed || s.error === 'decode'} playing={s.playing} pos={s.pos} rate={s.rate} current />;
}
