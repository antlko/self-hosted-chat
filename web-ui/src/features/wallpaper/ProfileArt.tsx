import { isKnownProfileBg, isSeasonBg } from '../../engine/profilebg';
import { paletteById } from '../colors/palette';
import { SeasonArt } from '../profilebg/SeasonArt';
import { WallpaperArt } from './Layer';
import { presetById } from './model';
import './wallpaper.css';

/**
 * The art of a PROFILE background id (ADR-016): a built-in wallpaper preset (still or animated, drawn exactly like a chat background) or `c-<palette id>`
 * (a gradient of the palette colour) or a `pf-<season>` (the seasonal scene; features/profilebg). The id may come from a contact, so it only ever selects from OUR tables: nothing from the wire reaches CSS or HTML,
 * and an unknown id draws nothing. `still`: one frame (tiles).
 */
export function ProfileArt({ id, still }: { id: string | undefined; still?: boolean }) {
  if (!id || !isKnownProfileBg(id)) return null;
  if (isSeasonBg(id)) return <div class="wp-art" data-k="season" data-bg={id}><SeasonArt id={id} still={still} /></div>;
  if (id.startsWith('c-')) {
    const p = paletteById(id.slice(2));
    if (!p) return null;
    return <div class="wp-art wp-color" data-k="color" style={{ background: `linear-gradient(135deg, ${p.avatar[0]}, ${p.avatar[1]})` }} />;
  }
  const p = presetById(id);
  if (!p) return null;
  return <WallpaperArt wp={{ kind: 'preset', id, blur: 0, dim: 0, pattern: !p.fx }} still={still} />;
}
