import { useEffect, useRef, useState } from 'preact/hooks';
import { engine } from '../../app/state';
import { toast } from '../../app/toast';
import { t } from '../../i18n';
import { Swatches } from './Swatches';
import { PALETTE } from './palette';
import { avatarGlyphs, drawPresetAvatar, renderPresetAvatar } from './presetAvatar';
import { cc } from './strings';
import { initials } from '../../ui/Avatar';
import { ph } from '../profile/strings';
import './colors.css';

const PREVIEW_PX = 128;

/**
 * "Photo from a colour": pick a palette colour, edit the letters (default: the initials of the name), preview, save. Saves through
 * `engine.setGroupPhoto` (group admin; `chatId` given) or `engine.setProfile` (own photo): the same 128x128 JPEG as a cropped picture.
 */
export function PresetAvatarEditor({ name, chatId, close }: { name: string; chatId?: string; close: () => void }) {
  const [id, setId] = useState(() => PALETTE[Math.abs([...name].reduce((a, c) => (a * 31 + c.charCodeAt(0)) | 0, 7)) % PALETTE.length]!.id);
  const [text, setText] = useState(() => initials(name).slice(0, 2));
  const [busy, setBusy] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const c = canvas.current;
    const g = c?.getContext('2d');
    if (c && g) drawPresetAvatar(g, id, text);
  }, [id, text]);

  const save = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      const avatar = await renderPresetAvatar(id, text);
      if (chatId) await engine.setGroupPhoto(chatId, avatar);
      else {
        const p = await engine.getProfile();
        if (!p?.name) throw new Error('no profile');
        await engine.setProfile({ name: p.name, avatar });
      }
      toast(ph(chatId ? 'groupSaved' : 'saved'));
      close();
    } catch {
      toast(ph('failed'));
      setBusy(false);
    }
  };

  return (
    <div class="photo-editor preset-editor" data-testid="preset-avatar-editor">
      <div class="card">
        <h3>{cc('photoColorsTitle')}</h3>
        <div class="photo-crop cc-prev">
          <canvas ref={canvas} width={PREVIEW_PX} height={PREVIEW_PX} role="img" aria-label={cc('preview')} />
        </div>
        <Swatches value={id} label={cc('photoColorsTitle')} onPick={(v) => v && setId(v)} />
        <label class="cc-text">
          <span>{cc('textLabel')}</span>
          <input class="input" type="text" value={text} maxLength={8} data-testid="preset-avatar-text" onInput={(e) => setText(avatarGlyphs((e.target as HTMLInputElement).value))} />
        </label>
        <p class="cc-hint muted">{chatId ? cc('groupHint') : cc('photoColorsHint')}</p>
        <div class="confirm pe-foot">
          <button type="button" class="btn primary" disabled={busy} data-testid="preset-avatar-save" onClick={() => void save()}>
            {t('common.save')}
          </button>
          <button type="button" class="btn text" disabled={busy} onClick={close}>
            {t('common.cancel')}
          </button>
        </div>
      </div>
    </div>
  );
}
