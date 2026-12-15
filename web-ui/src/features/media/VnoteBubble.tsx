import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { MessageView } from '../../engine';
import type { VnoteBody } from '../../engine/body';
import { t } from '../../i18n';
import { mediaCache } from '../../media/cache';
import { MediaError } from '../../media/errors';
import { formatDuration } from '../../media/filename';
import { player } from '../../media/player';
import { saveBlob } from '../../media/save';
import { IconDownload, IconPause, IconPlay } from './icons';
import { fetchMediaBlob, limited } from './net';
import { trackRing } from './ring';

/** Mean luma of a small image (0..255), or -1 when it cannot be read: a black thumb must never make a black disc. */
function thumbLuma(img: HTMLImageElement): number {
  try {
    const c = document.createElement('canvas');
    c.width = c.height = 8;
    const g = c.getContext('2d', { willReadFrequently: true });
    if (!g) return -1;
    g.drawImage(img, 0, 0, 8, 8);
    const d = g.getImageData(0, 0, 8, 8).data;
    let sum = 0;
    for (let i = 0; i < d.length; i += 4) sum += 0.2126 * d[i]! + 0.7152 * d[i + 1]! + 0.0722 * d[i + 2]!;
    return sum / 64;
  } catch {
    return -1;
  }
}
const BLACK = 6;
const DIM = 40;

/** The one round video that is playing: starting another (or a voice message) pauses it. */
let current: HTMLVideoElement | null = null;
const R = 98;
const CIRC = 2 * Math.PI * R;

/** Round video message (ADR-015): a circle (`object-fit: cover`), tap to play WITH sound (never autoplay), progress ring, duration badge, "Save" when the codec is unplayable. */
export function VnoteBubble({ msg }: { msg: MessageView }) {
  const b = msg.body as VnoteBody | null;
  const id = b?.mediaId ?? '';
  const vid = useRef<HTMLVideoElement>(null);
  const held = useRef<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [shown, setShown] = useState(false); // the first frame is there: the video covers the blurred thumb
  const [pos, setPos] = useState(0);
  const ring = useRef<SVGCircleElement>(null);
  const seeking = useRef(false); // poster seek in flight: the t=0 frame (often black) must not cover the thumb
  const started = useRef(false); // the user pressed play at least once: only then the ring / elapsed time follow currentTime (a poster seek must not move them)
  const [luma, setLuma] = useState(-1); // of the received thumb, measured once it is decoded
  const [, setPoster] = useState(false); // a cached video's own frame covers the thumb (cache only, nothing is fetched)
  const unsupported = useMemo(() => !b || typeof document === 'undefined' || document.createElement('video').canPlayType(b.mime) === '', [b?.mime]);
  useEffect(
    () => () => {
      const v = vid.current;
      if (v) {
        v.pause();
        if (current === v) current = null;
        v.removeAttribute('src');
        v.load(); // drop the decoded media of a bubble that left the screen
      }
      if (held.current !== null) mediaCache.release(held.current);
      held.current = null;
    },
    [id],
  );
  // the ring follows currentTime every frame while playing (a rAF loop writing the SVG directly); one last paint on pause / end
  useEffect(() => {
    const v = vid.current;
    const c = ring.current;
    if (!v || !c || !started.current) return;
    return trackRing(v, c, CIRC);
  }, [playing]);
  useEffect(() => {
    const v = vid.current;
    const url = id ? mediaCache.get(id) : undefined;
    if (!v || !url || v.getAttribute('src')) return;
    seeking.current = true;
    v.preload = 'metadata';
    v.src = url;
    const seek = () => {
      v.currentTime = Math.min(0.4, (v.duration || 1) / 3);
    };
    const done = () => {
      seeking.current = false;
      if (!v.getAttribute('src')) return;
      setPoster(true);
      setShown(true);
    };
    v.addEventListener('loadedmetadata', seek, { once: true });
    v.addEventListener('seeked', done, { once: true });
    return () => {
      v.removeEventListener('loadedmetadata', seek);
      v.removeEventListener('seeked', done);
    };
  }, [id]);
  if (!b || b.t !== 'vnote') return <span class="muted-text">{t('msg.unsupported')}</span>;

  const blob = () => limited(() => fetchMediaBlob(b));
  const save = async () => {
    try {
      saveBlob(await blob(), `${t('vnote.file')}.${b.mime.includes('mp4') ? 'mp4' : 'webm'}`);
    } catch {
      setFailed(true);
    }
  };
  const toggle = async () => {
    const v = vid.current;
    if (!v || loading) return;
    if (!v.paused) return void v.pause();
    setFailed(false);
    if (!v.getAttribute('src')) {
      setLoading(true);
      try {
        const url = await mediaCache.load(id, blob);
        if (held.current !== id) {
          mediaCache.retain(id);
          held.current = id;
        }
        v.src = url;
      } catch (e) {
        if (!(e instanceof MediaError && e.code === 'canceled')) setFailed(true);
        return;
      } finally {
        setLoading(false);
      }
    }
    if (held.current !== id && mediaCache.has(id)) {
      mediaCache.retain(id); // the poster path set src from the cache without pinning it
      held.current = id;
    }
    if (current && current !== v) current.pause();
    player().pause(); // a voice message that is playing stops
    current = v;
    try {
      await v.play(); // sound on: the tap is the user's choice to hear it
    } catch {
      /* a browser that wants a fresh tap after the download: the next tap plays from the loaded source */
    }
  };
  const label = failed || unsupported ? t('media.save') : playing ? t('vnote.pause') : t('vnote.play');
  const left = playing || pos > 0 ? (vid.current?.currentTime ?? 0) : b.duration;
  return (
    <div class={`vn${playing ? ' playing' : ''}`} style={{ '--side': '240px' }}>
      <div class="vn-disc">
        {b.thumb && !(luma >= 0 && luma < BLACK) ? (
          <img class={`vn-thumb${luma >= 0 && luma < DIM ? ' dim' : ''}`} src={`data:image/jpeg;base64,${b.thumb}`} alt="" onLoad={(e) => setLuma(thumbLuma(e.currentTarget))} />
        ) : (
          <span class="vn-ph" aria-hidden="true" />
        )}
        <video ref={vid} class={`vn-video${shown ? ' on' : ''}`} playsInline preload="none" onLoadedData={() => seeking.current || setShown(true)} onPlay={() => { started.current = true; setPlaying(true); }} onPause={() => setPlaying(false)} onEnded={() => { setPlaying(false); setPos(0); if (vid.current) vid.current.currentTime = 0; }} onTimeUpdate={(e) => started.current && setPos(e.currentTarget.duration ? e.currentTarget.currentTime / e.currentTarget.duration : 0)} onError={() => vid.current?.getAttribute('src') && setFailed(true)} />
        <button type="button" class="vn-btn" aria-label={label} onClick={() => (failed || unsupported ? void save() : void toggle())}>
          {loading ? <span class="vn-spin" /> : failed || unsupported ? <IconDownload /> : playing ? <IconPause /> : <IconPlay />}
        </button>
      </div>
      <svg class="vn-ring" viewBox="0 0 200 200" aria-hidden="true">
        <circle ref={ring} cx="100" cy="100" r={R} class="vn-ring-fg" stroke-dasharray={CIRC} stroke-dashoffset={CIRC} style={{ opacity: 0 }} /* constant: ring.ts owns both values after mount */ />
      </svg>
      <span class="vn-dur">{failed || unsupported ? t('vnote.cantPlay') : formatDuration(left)}</span>
    </div>
  );
}
