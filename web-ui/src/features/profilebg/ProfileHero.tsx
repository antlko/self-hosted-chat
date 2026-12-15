import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { isKnownProfileBg, isSeasonBg } from '../../engine/profilebg';
import { SeasonArt } from './SeasonArt';
import './profilebg.css';

type Art = typeof import('../wallpaper/ProfileArt').ProfileArt;

/**
 * A header block with a profile background behind ALL of it (ADR-016). `bg` is a PROFILE_BG_IDS id; none or unknown => no wrapper effect at all
 * (`display: contents`, the layout is exactly what the children alone give). With a background: the art, a bottom scrim, white text with a soft shadow
 * and a white ring on the avatar so everything stays legible on any art. `variant` only sets padding / height / radius.
 */
export function ProfileHero({ bg, variant, children }: { bg?: string; variant: 'info' | 'list' | 'drawer'; children: ComponentChildren }) {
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
  return (
    <div class={`ph ph-${variant}`} data-has-bg={has ? '1' : '0'} data-bg={has ? bg : ''}>
      {has && (
        <div class="ph-art" aria-hidden="true">
          {season ? <SeasonArt id={bg ?? ''} /> : Legacy && <Legacy.C id={bg} />}
        </div>
      )}
      <div class="ph-content">{children}</div>
    </div>
  );
}
