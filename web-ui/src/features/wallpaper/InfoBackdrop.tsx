import { useEffect, useState } from 'preact/hooks';
import { WallpaperArt } from './Layer';
import { ProfileArt } from './ProfileArt';
import type { Loaded } from './store';
import { subscribe } from './sync';
import './wallpaper.css';

/**
 * Banner at the top of an info / member screen (ADR-016). Precedence: the person's PROFILE background (`bg`, an id they chose to share, held in the contact
 * record) first; else, with a `chatId` of a direct chat, the background this chat shows now (the shared one both people see, ADR-007; read from the local
 * store, never requested or sent); else nothing. Animated backgrounds run under the same pausing rules as in the chat (still frame when low-effects mode,
 * reduced motion, hidden page or off screen).
 */
export function InfoBackdrop({ chatId, bg }: { chatId?: string; bg?: string }) {
  const [l, setL] = useState<Loaded | null>(null);
  useEffect(() => (chatId ? subscribe(chatId, setL) : undefined), [chatId]);
  if (bg) {
    return (
      <div class="info-backdrop" data-testid="info-backdrop" data-source="profile" data-bg={bg} aria-hidden="true">
        <ProfileArt id={bg} />
      </div>
    );
  }
  if (!chatId || !l || l.wp.kind === 'none' || (l.wp.kind === 'photo' && !l.url)) return null;
  return (
    <div class="info-backdrop" data-testid="info-backdrop" data-source={l.source} aria-hidden="true">
      <WallpaperArt wp={l.wp} photoUrl={l.url} />
    </div>
  );
}
