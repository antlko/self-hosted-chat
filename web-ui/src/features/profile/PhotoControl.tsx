import { useRef } from 'preact/hooks';
import { avatarSrc, useOwnProfile } from '../../app/profile';
import { engine } from '../../app/state';
import { toast } from '../../app/toast';
import { Avatar } from '../../ui/Avatar';
import { Lazy } from '../../ui/Lazy';
import { openOverlay } from '../../ui/overlays';
import { cc } from '../colors/strings';
import { ph } from './strings';

const IconCamera = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
    <path d="M4 8h3l2-3h6l2 3h3v11H4z" />
    <circle cx="12" cy="13" r="3.5" />
  </svg>
);

/** Opens the (lazy) crop editor for a picked file in an overlay. The editor decodes, validates and reports problems itself. */
export function openPhotoEditor(file: Blob, chatId?: string): void {
  openOverlay({
    id: 'avatar-editor',
    kind: 'dialog',
    label: ph(chatId ? 'groupTitle' : 'title'),
    render: (close) => <Lazy load={() => import('./AvatarEditor')} pick={(m) => m.AvatarEditor} file={file} chatId={chatId} close={close} />,
  });
}

/** Opens the (lazy) "photo from a colour" editor: a palette colour with the initials, saved through the same photo path. */
export function openPresetPhotoEditor(name: string, chatId?: string): void {
  openOverlay({
    id: 'avatar-editor',
    kind: 'dialog',
    label: cc('photoColorsTitle'),
    render: (close) => <Lazy load={loadPresetEditor} pick={(m) => m.PresetAvatarEditor} name={name} chatId={chatId} close={close} />,
  });
}
const loadPresetEditor = () => import('../colors/PresetAvatarEditor');

export async function removePhoto(): Promise<void> {
  try {
    const p = await engine.getProfile();
    if (!p?.name) return;
    await engine.setProfile({ name: p.name, avatar: '' });
    toast(ph('removed'));
  } catch {
    toast(ph('failed'));
  }
}

/**
 * The own photo as a tappable avatar (opens the system picker: gallery/camera on phones) with a small camera badge.
 * `actions`: also show the text buttons "Change photo" / "Remove photo" (Settings).
 */
export function PhotoControl({ size, actions }: { size: number; actions?: boolean }) {
  const p = useOwnProfile();
  const input = useRef<HTMLInputElement>(null);
  const has = !!p?.avatar;
  const pick = (): void => input.current?.click();
  const avatar = (
    <button type="button" class="photo-btn" aria-label={ph(has ? 'change' : 'add')} onClick={pick}>
      <Avatar id={engine.me.userId} name={p?.name} size={size} src={avatarSrc(engine.me.userId, p?.avatar)} />
      <span class="photo-badge" aria-hidden="true">
        <IconCamera />
      </span>
    </button>
  );
  const file = (
    <input
      ref={input}
      class="photo-input"
      type="file"
      accept="image/*"
      tabIndex={-1}
      aria-hidden="true"
      data-testid="photo-input"
      onChange={(e) => {
        const el = e.target as HTMLInputElement;
        const f = el.files?.[0];
        el.value = ''; // the same file can be picked again
        if (f) openPhotoEditor(f);
      }}
    />
  );
  if (!actions) {
    return (
      <>
        {avatar}
        {file}
      </>
    );
  }
  return (
    <div class="photo-row">
      {avatar}
      {file}
      <div class="stack">
        <button type="button" class="btn secondary small" onClick={pick}>
          {ph(has ? 'change' : 'add')}
        </button>
        <button type="button" class="btn secondary small" data-testid="photo-colors" onClick={() => openPresetPhotoEditor(p?.name ?? '')}>
          {cc('photoColors')}
        </button>
        {has && (
          <button type="button" class="btn secondary small" onClick={() => void removePhoto()}>
            {ph('remove')}
          </button>
        )}
        <p class="set-hint">{ph('visible')}</p>
      </div>
    </div>
  );
}
