import { useEffect, useState } from 'preact/hooks';
import { bleedPx, blurPx, dimOpacity, presetLook, type Wallpaper } from './model';
import { wallpapers } from './instance';
import { catchUp } from './sync';
import { wallpaperVersion, type Loaded } from './store';
import './wallpaper.css';

const cssUrl = (u: string): string => `url("${u}")`;

/** Style of the picture layer. `--wp-*` hold the light and dark variants; wallpaper.css picks one by theme. */
export function artStyle(wp: Wallpaper, photoUrl?: string): Record<string, string> | null {
  if (wp.kind === 'none') return null;
  const b = blurPx(wp.blur);
  const bleed = bleedPx(wp.blur);
  const out: Record<string, string> = { filter: b ? `blur(${b}px)` : 'none', inset: `${-bleed}px` };
  if (wp.kind === 'photo') {
    if (!photoUrl) return null;
    out['--wp-i-l'] = out['--wp-i-d'] = cssUrl(photoUrl);
    out['--wp-s-l'] = out['--wp-s-d'] = 'cover';
    return out;
  }
  const l = presetLook(wp.id, false, wp.pattern);
  const d = presetLook(wp.id, true, wp.pattern);
  if (!l || !d) return null;
  out['--wp-i-l'] = l.image;
  out['--wp-s-l'] = l.size;
  out['--wp-i-d'] = d.image;
  out['--wp-s-d'] = d.size;
  return out;
}

/** The picture + dim layer (also used by the picker's preview). */
export function WallpaperArt({ wp, photoUrl }: { wp: Wallpaper; photoUrl?: string }) {
  const style = artStyle(wp, photoUrl);
  if (!style) return null;
  return (
    <>
      <div class="wp-art" style={style} />
      {wp.dim > 0 && <div class="wp-dim" style={{ opacity: String(dimOpacity(wp.dim)) }} />}
    </>
  );
}

/**
 * Behind the message list of one chat. A separate, static, absolutely positioned layer: the blur is rasterised once (nothing here changes while
 * scrolling), it never takes pointer events and the list above it is untouched.
 */
export function WallpaperLayer({ chatId }: { chatId: string }) {
  const v = wallpaperVersion.value;
  const [l, setL] = useState<Loaded | null>(null);
  // a direct chat: pick up shared wallpaper rows this device has not folded yet (history older than the live `stored` feed)
  useEffect(() => void catchUp(chatId), [chatId]);
  useEffect(() => {
    let live = true;
    void wallpapers.load(chatId).then((x) => live && setL(x));
    return () => {
      live = false;
    };
  }, [chatId, v]);
  if (!l || l.wp.kind === 'none') return null;
  return (
    <div class="wp" aria-hidden="true" data-wp={l.wp.kind}>
      <WallpaperArt wp={l.wp} photoUrl={l.url} />
    </div>
  );
}
