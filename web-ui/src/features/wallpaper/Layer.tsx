import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { lowFx } from '../../app/lowfx';
import { engine } from '../../app/state';
import { theme, themeKind } from '../../app/prefs';
import type { StoredBatch } from '../../engine';
import { MESH, MeshPlayer, animateOn, cachedMesh, meshPixels, putPixels, tokenMs } from './mesh';
import { PRESET_ID, bleedPx, blurPx, dimOpacity, isFxPreset, presetById, presetLook, type Wallpaper } from './model';
import { wallpapers } from './instance';
import { catchUp } from './sync';
import { wallpaperVersion, type Loaded } from './store';
import './wallpaper.css';

const cssUrl = (u: string): string => `url("${u}")`;

/** Whether the dark art is wanted: the app's theme, or (theme "system") the system's colour scheme, live. */
function useDark(): boolean {
  const t = theme.value;
  const mql = (): MediaQueryList | null => (typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null);
  const [sys, setSys] = useState(() => mql()?.matches ?? false);
  useEffect(() => {
    const m = mql();
    if (!m || t !== 'system') return;
    const on = (): void => setSys(m.matches);
    on();
    m.addEventListener?.('change', on);
    return () => m.removeEventListener?.('change', on);
  }, [t]);
  return themeKind(t) === 'dark' || (t === 'system' && sys);
}

/** Inline style of the art box: the blur and the bleed that hides its blurred edge. */
function frame(wp: Wallpaper, onMeshOnly = false): Record<string, string> {
  const b = blurPx(wp.blur);
  return { filter: b && !onMeshOnly ? `blur(${b}px)` : 'none', inset: `${-bleedPx(wp.blur)}px` };
}

/**
 * A preset: a 64x64 canvas (the mesh, upscaled smoothly by CSS) + the doodle pattern (a background in light, a mask over the near-black base in
 * dark; wallpaper.css). Painted once per colour set from a cache; `pulse` (a counter) moves the colour points one slot over `--dur-xl` when it
 * changes and the local "Animate background" switch is on. Nothing runs while idle.
 */
function PresetArt({ wp, pulse, still }: { wp: Wallpaper; pulse?: number; still?: boolean }) {
  const dark = useDark();
  const look = presetLook(wp.id, dark, wp.pattern);
  const fx = isFxPreset(wp.id);
  const host = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const base = useRef<HTMLCanvasElement>(null); // dark + pattern: the same mesh, dimmed, under the masked one
  const paint = (bytes: Uint8ClampedArray<ArrayBuffer>): void => {
    if (canvas.current) putPixels(canvas.current, bytes);
    if (base.current) putPixels(base.current, bytes);
  };
  const player = useRef<MeshPlayer | null>(null);
  const colors = useRef<readonly string[]>([]);
  const lastPulse = useRef(pulse);
  colors.current = look?.colors ?? [];
  const key = colors.current.join('');
  useEffect(() => {
    const scratch = new Uint8ClampedArray(MESH * MESH * 4);
    const p = new MeshPlayer((phase) => paint(meshPixels(colors.current, phase, MESH, scratch)));
    player.current = p;
    return () => p.stop();
  }, []);
  useLayoutEffect(() => {
    const p = player.current;
    if (key && !p?.moving) paint(cachedMesh(colors.current, p?.target ?? 0));
  }, [key, !!look?.pattern]);
  useEffect(() => {
    if (pulse === lastPulse.current) return;
    lastPulse.current = pulse;
    if (animateOn() && !fx) player.current?.shift(tokenMs('--dur-xl', 450)); // an animated background has its own motion
  }, [pulse]);
  // animated built-in (ADR-016): a lazy chunk draws the effect while the page allows it (fx/loop.ts); thumbnails (`still`) draw one frame only
  useEffect(() => {
    if (!fx || !look) return;
    let live = true;
    let stop: (() => void) | undefined;
    void import('./fx/run')
      .then((m) => {
        const meshes = [canvas.current, base.current].filter((c): c is HTMLCanvasElement => !!c);
        if (!live || !host.current || !overlay.current) return;
        stop = m.mountFx({ host: host.current, meshes, overlay: overlay.current, id: wp.id, colors: colors.current, dark, still })?.stop;
      })
      .catch((e: unknown) => {
        console.warn('animated background failed to load', e);
        if (overlay.current) overlay.current.dataset.fx = 'error';
      });
    return () => {
      live = false;
      stop?.();
    };
  }, [fx, wp.id, dark, still, key]);
  if (!look) return null;
  // an animated preset: only the mesh is blurred (the sharp overlay must never be re-blurred); the art box keeps just the bleed
  const meshStyle = fx && blurPx(wp.blur) && !lowFx() ? { filter: `blur(${blurPx(wp.blur)}px)` } : undefined;
  return (
    <div
      ref={host}
      class="wp-art"
      data-k="preset"
      data-id={wp.id}
      data-dark={dark ? '1' : '0'}
      data-pat={look.pattern ? '1' : '0'}
      style={{ ...frame(wp, fx), ...(look.pattern ? { '--wp-pat': look.pattern } : {}) }}
    >
      <canvas ref={base} class="wp-mesh wp-base" width={MESH} height={MESH} style={meshStyle} />
      <canvas ref={canvas} class="wp-mesh" width={MESH} height={MESH} style={meshStyle} />
      {look.pattern && <div class="wp-pat" />}
      {fx && <canvas ref={overlay} class="wp-fx" width={2} height={2} />}
    </div>
  );
}

/** The picture + dim layer (also used by the picker's preview and tiles). */
export function WallpaperArt({ wp, photoUrl, pulse, still }: { wp: Wallpaper; photoUrl?: string; pulse?: number; still?: boolean }) {
  if (wp.kind === 'none' || (wp.kind === 'photo' && !photoUrl)) return null;
  return (
    <>
      {wp.kind === 'photo' ? <div class="wp-art" data-k="photo" style={{ ...frame(wp), '--wp-i': cssUrl(photoUrl!) }} /> : <PresetArt wp={wp} pulse={pulse} still={still} />}
      {wp.dim > 0 && <div class="wp-dim" style={{ opacity: String(dimOpacity(wp.dim)) }} />}
    </>
  );
}

interface Shown {
  n: number;
  wp: Wallpaper;
  url?: string;
  /** Fading in over the previous art. */
  fresh: boolean;
}
const sig = (wp: Wallpaper, url?: string): string => `${wp.kind}|${wp.id}|${wp.blur}|${wp.dim}|${wp.pattern}|${url ?? ''}`;
/** Something to draw? A preset id this app does not know (a newer client's) shows the default background. */
const drawable = (l: Loaded | null): l is Loaded => !!l && (l.wp.kind === 'photo' ? !!l.url : l.wp.kind === 'preset' && !!presetById(l.wp.id) && PRESET_ID.test(l.wp.id));

/**
 * Behind the message list of one chat. A separate, absolutely positioned layer that never takes pointer events: the blur is rasterised once, and
 * while idle nothing changes. A change keeps the previous art under the new one, which fades in over `--dur-slow`; then the old one is dropped.
 * Each message in this chat moves the colour points one slot (see PresetArt).
 */
export function WallpaperLayer({ chatId }: { chatId: string }) {
  const v = wallpaperVersion.value;
  const [l, setL] = useState<Loaded | null>(null);
  const [shown, setShown] = useState<Shown[]>([]);
  const [pulse, setPulse] = useState(0);
  const counter = useRef(0);
  const lastChat = useRef(chatId);
  // a direct chat: pick up shared wallpaper rows this device has not folded yet (history older than the live `stored` feed)
  useEffect(() => void catchUp(chatId), [chatId]);
  useEffect(() => {
    let live = true;
    void wallpapers.load(chatId).then((x) => live && setL(x));
    return () => {
      live = false;
    };
  }, [chatId, v]);
  useEffect(() => {
    let off: (() => void) | undefined;
    try {
      off = engine.subscribe((type, p) => {
        const b = p as StoredBatch;
        if (type === 'stored' && b.chatId === chatId && b.messages.some((m) => m.kind !== 'wallpaper')) setPulse((n) => n + 1);
      });
    } catch {
      /* no engine (tests): no motion */
    }
    return () => off?.();
  }, [chatId]);
  useEffect(() => {
    const sameChat = lastChat.current === chatId;
    lastChat.current = chatId;
    setShown((prev) => {
      if (!drawable(l)) return prev.length ? [] : prev;
      const top = prev[prev.length - 1];
      if (top && sig(top.wp, top.url) === sig(l.wp, l.url)) return prev;
      const next: Shown = { n: ++counter.current, wp: l.wp, url: l.url, fresh: !!top && sameChat };
      return top && sameChat ? [{ ...top, fresh: false }, next] : [next];
    });
  }, [l, chatId]);
  const two = shown.length > 1;
  const drop = (n: number): void => setShown((prev) => (prev.length > 1 ? prev.filter((s) => s.n === n) : prev));
  useEffect(() => {
    if (!two) return;
    const n = shown[shown.length - 1]!.n;
    const t = setTimeout(() => drop(n), tokenMs('--dur-slow', 320) + 120); // no animationend (display:none, tests)
    return () => clearTimeout(t);
  }, [two, shown[shown.length - 1]?.n]);
  const top = shown[shown.length - 1];
  if (!top) return null;
  return (
    <div class="wp" aria-hidden="true" data-wp={top.wp.kind}>
      {shown.map((s) => (
        <div key={s.n} class={`wp-slot${s.fresh ? ' wp-in rm-fade' : ''}`} onAnimationEnd={(e) => e.target === e.currentTarget && s.fresh && drop(s.n)}>
          <WallpaperArt wp={s.wp} photoUrl={s.url} pulse={s === top ? pulse : undefined} />
        </div>
      ))}
    </div>
  );
}
