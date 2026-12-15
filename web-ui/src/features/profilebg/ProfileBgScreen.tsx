import { useEffect, useState } from 'preact/hooks';
import { avatarSrc, useOwnProfile } from '../../app/profile';
import { engine } from '../../app/state';
import { toast } from '../../app/toast';
import { t } from '../../i18n';
import { Avatar } from '../../ui/Avatar';
import { Screen } from '../../ui/Screen';
import { PALETTE } from '../colors/palette';
import { cc, type CcKey } from '../colors/strings';
import { SwitchRow } from '../settings/ui';
import { ProfileArt } from '../wallpaper/ProfileArt';
import { FX_PRESETS, STILL_PRESETS } from '../wallpaper/model';
import { wp, type WpKey } from '../wallpaper/strings';
import { pb } from './strings';
import '../settings/settings.css';
import '../wallpaper/wallpaper.css';

/**
 * "My profile background" (ADR-016): one background for MY profile, chosen from the built-in presets, the animated ones and the palette colours.
 * It is kept on this device; with the switch on, only its id is sent to people I share a chat with (engine.setProfileBackground), who then see it on my
 * profile screen. Nothing is applied until Save.
 */
export function ProfileBgScreen() {
  const own = useOwnProfile();
  const [bg, setBg] = useState<string | null>(null); // null = not loaded yet
  const [share, setShare] = useState(false);
  const [saved, setSaved] = useState<{ bg: string; share: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [noName, setNoName] = useState(false); // no profile yet (no display name): the choice has nothing to ride on
  useEffect(() => {
    let live = true;
    engine.getProfile().then(
      (p) => {
        if (!live) return;
        if (!p?.name) return setNoName(true);
        const s = { bg: p.bg ?? '', share: !!p.bgShare };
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
  const tile = (id: string, name: string, art: preact.ComponentChildren) => (
    <button
      key={id}
      type="button"
      role="radio"
      aria-checked={cur === id}
      aria-label={name}
      data-bg={id}
      class={`wp-tile${cur === id ? ' on' : ''}`}
      disabled={!ready}
      onClick={() => setBg(id)}
    >
      {art}
      <span class="wp-tile-name" aria-hidden="true">
        {name}
      </span>
    </button>
  );
  const preset = (p: { id: string }) => tile(p.id, wp(p.id as WpKey), <ProfileArt id={p.id} still />);
  const name = own?.name ?? t('common.you');
  return (
    <Screen title={pb('title')} back="/settings">
      <div class="wp-page pb-page">
        <div class="pb-preview" role="img" aria-label={pb('preview')} data-testid="pb-preview">
          <div class="info-backdrop" data-testid="pb-preview-art" data-bg={cur} aria-hidden="true">
            <ProfileArt id={cur} />
          </div>
          <div class="info-head">
            <Avatar id={engine.me.userId} name={name} size={88} src={avatarSrc(engine.me.userId, own?.avatar)} />
            <h3>
              <bdi>{name}</bdi>
            </h3>
          </div>
        </div>

        {noName && (
          <p class="wp-note" role="status" data-testid="pb-noname">
            {pb('needName')}
          </p>
        )}
        <h4 class="section">{pb('backgrounds')}</h4>
        <div class="wp-grid" role="radiogroup" aria-label={pb('backgrounds')}>
          <button type="button" role="radio" aria-checked={cur === ''} aria-label={pb('none')} data-bg="" class={`wp-tile wp-tile-none${cur === '' ? ' on' : ''}`} disabled={!ready} onClick={() => setBg('')}>
            <span aria-hidden="true">∅</span>
          </button>
          {STILL_PRESETS.map(preset)}
        </div>
        <h4 class="section">{pb('animated')}</h4>
        <div class="wp-grid" role="radiogroup" aria-label={pb('animated')} data-testid="pb-fx-grid">
          {FX_PRESETS.map(preset)}
        </div>
        <h4 class="section">{pb('colors')}</h4>
        <div class="wp-grid" role="radiogroup" aria-label={pb('colors')}>
          {PALETTE.map((p) => tile(`c-${p.id}`, cc(p.id as CcKey), <ProfileArt id={`c-${p.id}`} />))}
        </div>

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
