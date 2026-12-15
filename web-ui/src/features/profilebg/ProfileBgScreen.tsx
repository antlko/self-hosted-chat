import { useEffect, useState } from 'preact/hooks';
import { avatarSrc, useOwnProfile } from '../../app/profile';
import { engine } from '../../app/state';
import { toast } from '../../app/toast';
import { t } from '../../i18n';
import { Avatar } from '../../ui/Avatar';
import { Screen } from '../../ui/Screen';
import { SEASONS, SEASON_VARIANTS, canonSeasonBg, isKnownProfileBg, isSeasonBg, seasonOf } from '../../engine/profilebg';
import { SwitchRow } from '../settings/ui';
import { ProfileArt } from '../wallpaper/ProfileArt';
import { ProfileHero } from './ProfileHero';
import { pb } from './strings';
import '../settings/settings.css';
import '../wallpaper/wallpaper.css';

/**
 * "My profile background" (ADR-016): one background for MY profile: none or one of the four seasons, each in three variations (`pf-<season>-<n>`; the
 * bare `pf-<season>` saved by v1.12.0 is variation 1; a background saved earlier from the older
 * list keeps rendering and is offered as the "Current" tile while it is the saved one). The thumbnails are drawn in the theme kind (light / dark) on screen. It is kept on this device; with the switch on, only its id is sent to people I share a chat with (engine.setProfileBackground), who then see it on my
 * profile screen. Nothing is applied until Save.
 */
export function ProfileBgScreen() {
  const own = useOwnProfile();
  const [bg, setBg] = useState<string | null>(null); // null = not loaded yet
  const [share, setShare] = useState(true);
  const [saved, setSaved] = useState<{ bg: string; share: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [noName, setNoName] = useState(false); // no profile yet (no display name): the choice has nothing to ride on
  useEffect(() => {
    let live = true;
    engine.getProfile().then(
      (p) => {
        if (!live) return;
        if (!p?.name) return setNoName(true);
        // sharing is ON until the person has saved a background and turned it off
        const s = { bg: p.bg ?? '', share: p.bg ? !!p.bgShare : true };
        setNoName(false);
        setSaved(s);
        setBg(s.bg);
        setShare(s.share);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [own?.name]);
  const ready = bg !== null && saved !== null;
  const dirty = ready && (bg !== saved.bg || share !== saved.share);
  const save = async (): Promise<void> => {
    if (!ready || busy) return;
    setBusy(true);
    try {
      await engine.setProfileBackground(bg, share);
      setSaved({ bg, share });
      toast(pb('saved'));
    } catch {
      toast(pb('failed'));
    } finally {
      setBusy(false);
    }
  };
  const cur = bg ?? '';
  const tile = (id: string, name: string, art: preact.ComponentChildren, on = cur === id) => (
    <button
      key={id}
      type="button"
      role="radio"
      aria-checked={on}
      aria-label={name}
      data-bg={id}
      class={`wp-tile${on ? ' on' : ''}`}
      disabled={!ready}
      onClick={() => pick(id)}
    >
      {art}
      <span class="wp-tile-name" aria-hidden="true">
        {name}
      </span>
    </button>
  );
  const legacy = saved && saved.bg && isKnownProfileBg(saved.bg) && !isSeasonBg(saved.bg) ? saved.bg : '';
  const cs = seasonOf(cur);
  // picking the look the saved (bare, v1.12.0) id already stands for keeps the saved value, so nothing counts as changed
  const pick = (id: string): void => setBg(saved && canonSeasonBg(saved.bg) === id ? saved.bg : id);
  const name = own?.name ?? t('common.you');
  return (
    <Screen title={pb('title')} back="/settings">
      <div class="wp-page pb-page">
        <div class="pb-preview" role="img" aria-label={pb('preview')} data-testid="pb-preview">
          <ProfileHero bg={cur} variant="info">
            <div class="info-head" data-testid="pb-preview-art" data-bg={cur}>
              <Avatar id={engine.me.userId} name={name} size={88} src={avatarSrc(engine.me.userId, own?.avatar)} />
              <h3>
                <bdi>{name}</bdi>
              </h3>
            </div>
          </ProfileHero>
        </div>

        {noName && (
          <p class="wp-note" role="status" data-testid="pb-noname">
            {pb('needName')}
          </p>
        )}
        <h4 class="section">{pb('seasons')}</h4>
        <div class="wp-grid" role="radiogroup" aria-label={pb('seasons')}>
          <button type="button" role="radio" aria-checked={cur === ''} aria-label={pb('none')} data-bg="" class={`wp-tile wp-tile-none${cur === '' ? ' on' : ''}`} disabled={!ready} onClick={() => setBg('')}>
            <span aria-hidden="true">∅</span>
          </button>
          {legacy && tile(legacy, pb('current'), <ProfileArt id={legacy} still />)}
          {SEASONS.map((s) => tile(`pf-${s}-${cs?.n ?? 1}`, pb(s), <ProfileArt id={`pf-${s}-1`} still />, cs?.season === s))}
        </div>
        {cs && (
          <>
            <h4 class="section">{pb('variations')}</h4>
            <div class="wp-grid pb-vars" role="radiogroup" aria-label={pb('variations')} data-testid="pb-variations">
              {Array.from({ length: SEASON_VARIANTS }, (_, i) => {
                const id = `pf-${cs.season}-${i + 1}`;
                return tile(id, `${pb('variation')} ${i + 1}`, <ProfileArt id={id} still />, canonSeasonBg(cur) === id);
              })}
            </div>
          </>
        )}

        <div class="sg-card pb-share">
          <SwitchRow label={pb('share')} on={share} disabled={!ready || busy} onToggle={() => setShare(!share)} />
        </div>
        <p class="wp-note muted" data-testid="pb-hint">
          {share ? pb('shareOn') : pb('shareOff')}
          {share && ` ${pb('older')}`}
        </p>
        <div class="wp-apply">
          <button type="button" class="btn primary wide" data-testid="pb-save" disabled={!dirty || busy} onClick={() => void save()}>
            {pb('save')}
          </button>
        </div>
      </div>
    </Screen>
  );
}
