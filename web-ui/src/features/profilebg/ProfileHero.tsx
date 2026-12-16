import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { isKnownProfileBg, isSeasonBg } from '../../engine/profilebg';
import { SeasonArt } from './SeasonArt';
import './profilebg.css';

type Art = typeof import('../wallpaper/ProfileArt').ProfileArt;

/**
 * A header block with a profile background behind ALL of it (ADR-016). `bg` is a PROFILE_BG_IDS id; none or unknown => no wrapper effect at all
 * (`display: contents`, the layout is exactly what the children alone give). With a background: the art, a bottom scrim, white text with a soft shadow
 * and a white ring on the avatar so everything stays legible on any art. `variant` only sets padding / height / radius. A seasonal art (`data-season`) follows the
 * layout contract of profilebg.css: the content rows end above a ground strip (`--ph-ground`) where all the scenery stands, so no row ever lies on a silhouette. A seasonal art with `overhang` (the list and the drawer always; a card on request) lets its falling things go on a few px (<= 24, `--ph-over`) BELOW the header, fading out before the first row's title; they are drawn beneath the text of the next rows.
 */
export function ProfileHero({ bg, variant, overhang, children }: { bg?: string; variant: 'info' | 'list' | 'drawer'; overhang?: boolean; children: ComponentChildren }) {
  const has = !!bg && isKnownProfileBg(bg);
  const season = has && isSeasonBg(bg);
  const [Legacy, setLegacy] = useState<{ C: Art } | null>(null);
  useEffect(() => {
    if (!has || season) return;
    let dead = false;
    void import('../wallpaper/ProfileArt').then((m) => !dead && setLegacy({ C: m.ProfileArt }));
    return () => {
      dead = true;
    };
  }, [has, season]);
  const over = season && (variant !== 'info' || !!overhang);
  const root = useRef<HTMLDivElement>(null);
  // the chat list header reaches up to the system bar: tint the browser / PWA status bar with the top of the sky, so there is no foreign strip above the art
  useEffect(() => (season && variant === 'list' && root.current ? tintStatusBar(root.current) : undefined), [season, variant, bg]);
  return (
    <div ref={root} class={`ph ph-${variant}`} data-has-bg={has ? '1' : '0'} data-bg={has ? bg : ''} data-over={over ? '1' : undefined} data-season={season ? '1' : undefined}>
      {has && (
        <div class="ph-art" aria-hidden="true">
          {season ? <SeasonArt id={bg ?? ''} over={over} /> : Legacy && <Legacy.C id={bg} />}
        </div>
      )}
      <div class="ph-content">{children}</div>
    </div>
  );
}

/** First colour stop of the sky gradient (`.ph-sky`, painted by CSS) as #rrggbb, or null (jsdom, no gradient). */
function skyTopColor(host: HTMLElement): string | null {
  const sky = host.querySelector('.ph-sky');
  if (!sky) return null;
  const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(getComputedStyle(sky).backgroundImage);
  return m ? `#${[m[1], m[2], m[3]].map((v) => Number(v).toString(16).padStart(2, '0')).join('')}` : null;
}

/** Sets every theme-color meta to the sky's top colour while the header is mounted; puts the previous values back after. */
function tintStatusBar(host: HTMLElement): () => void {
  const metas = Array.from(document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'));
  const old = metas.map((m) => m.getAttribute('content'));
  const c = skyTopColor(host);
  if (c) metas.forEach((m) => m.setAttribute('content', c));
  return () => metas.forEach((m, i) => (old[i] === null ? m.removeAttribute('content') : m.setAttribute('content', old[i]!)));
}
