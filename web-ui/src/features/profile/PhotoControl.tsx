import { useRef } from 'preact/hooks';
import { avatarSrc, useOwnProfile } from '../../app/profile';
import { engine } from '../../app/state';
import { toast } from '../../app/toast';
import { Avatar } from '../../ui/Avatar';
import { Dialog, DialogAction } from '../../ui/Dialog';
import { IconImage, IconPalette, IconTrash } from '../../ui/Icons';
import { Lazy } from '../../ui/Lazy';
import { openOverlay } from '../../ui/overlays';
import { cc } from '../colors/strings';
import { IconCamera } from './icons';
import { ph } from './strings';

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

/** Opens the "Edit photo" sheet (a bottom sheet on phones, a card on desktop): choose, colour photo, remove (only when there is a photo). */
function openPhotoSheet(has: boolean, name: string, pick: () => void, opener: HTMLElement | null): void {
  let next: (() => void) | null = null;
  openOverlay({
    id: 'photo-sheet',
    kind: 'dialog',
    label: ph('edit'),
    onClose: () => {
      // a following layer must wait for this one's history entry to pop
      const f = next;
      next = null;
      if (f) f();
      else setTimeout(() => opener?.isConnected && opener.focus({ preventScroll: true }), 0);
    },
    render: (close) => (
      <Dialog tone="accent" icon={<IconCamera class="icon" />} title={ph('edit')} focus="first" onCancel={close}>
        <DialogAction
          tone="accent"
          icon={<IconImage />}
          label={ph('choose')}
          sub={ph('chooseSub')}
          testId="photo-choose"
          onClick={() => {
            pick(); // inside the tap: the browser only opens the picker for a user gesture
            close();
          }}
        />
        <DialogAction
          tone="accent"
          icon={<IconPalette />}
          label={cc('photoColors')}
          sub={ph('colourSub')}
          testId="photo-colors"
          onClick={() => {
            next = () => openPresetPhotoEditor(name);
            close();
          }}
        />
        {has && (
          <DialogAction
            tone="danger"
            icon={<IconTrash />}
            label={ph('remove')}
            testId="photo-remove"
            onClick={() => {
              next = () => void removePhoto();
              close();
            }}
          />
        )}
      </Dialog>
    ),
  });
}

/**
 * The own photo as a tappable avatar with a small camera badge. By default a tap opens the system picker (gallery/camera on phones; the side menu).
 * `actions` (Settings): a tap opens the "Edit photo" sheet instead, where choosing, a colour photo and removing live as icon rows.
 */
export function PhotoControl({ size, actions }: { size: number; actions?: boolean }) {
  const p = useOwnProfile();
  const input = useRef<HTMLInputElement>(null);
  const has = !!p?.avatar;
  const pick = (): void => input.current?.click();
  const avatar = (
    <button
      type="button"
      class="photo-btn"
      aria-label={actions ? ph('edit') : ph(has ? 'change' : 'add')}
      aria-haspopup={actions ? 'dialog' : undefined}
      data-testid={actions ? 'photo-edit' : undefined}
      onClick={(e) => (actions ? openPhotoSheet(has, p?.name ?? '', pick, e.currentTarget) : pick())}
    >
      <Avatar id={engine.me.userId} name={p?.name} size={size} src={avatarSrc(engine.me.userId, p?.avatar)} />
      <span class="photo-badge" aria-hidden="true">
        <IconCamera width={14} height={14} />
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
  return (
    <>
      {avatar}
      {file}
    </>
  );
}
